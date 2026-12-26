/* 第五轮专项回归：完整独立覆盖 A、C、D、E、F、G、I、J（含所有子项与相邻反例，零外部依赖）。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function loadEnv() {
  const memory = new Map();
  const c = vm.createContext({
    console, setTimeout, clearTimeout,
    localStorage: {
      getItem: k => memory.get(k) || null,
      setItem: (k, v) => memory.set(k, v),
      removeItem: k => memory.delete(k)
    }
  });
  c.window = c;
  c.UI = {
    $: () => null, $$: () => [], esc: s => String(s || ''),
    money: n => c.Engine ? c.Engine.money(n) : String(n),
    pct: v => `${Math.round((v || 0) * 100)}%`,
    Setup: { showAll: true },
    toast: () => {}, openModal: () => {}, closeModal: () => {}
  };
  for (const f of ['data-careers', 'data-board', 'data-cards-101', 'data-cards-202', 'engine', 'engine-actions', 'save-state', 'ui-summary']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8'), c);
  }
  return c;
}

function cleanGame(c, opts = {}) {
  const E = c.Engine;
  const g = E.newGame({
    rule: opts.rule || '202',
    mode: opts.mode || 'age',
    count: opts.count != null ? opts.count : 2,
    names: opts.names || ['甲', '乙', '丙', '丁', '戊', '己'].slice(0, opts.count != null ? opts.count : 2),
    seed: opts.seed != null ? opts.seed : 42
  });
  for (const p of g.players) {
    p.cash = opts.cash != null ? opts.cash : 1000000;
    p.energy = 100;
    for (const k of Object.keys(p.assets)) p.assets[k] = [];
    for (const k of E.LOAN_KEYS) p.liabs[k] = 0;
    E.ensureLoans(p);
  }
  return g;
}

const snap = g => JSON.stringify(g);
const save = (S, g, rolled = true) => S.encode(g, { rolled, pendingDice: null }, false);
const restore = (S, raw) => S.prepare(raw).g;
const roundTrip = (S, g, rolled = true) => restore(S, save(S, g, rolled));
const roundTripTwice = (S, g, rolled = true) => roundTrip(S, roundTrip(S, g, rolled), rolled);

function rejectUnchanged(g, fn, label) {
  const before = snap(g);
  const r = fn();
  assert.equal(r.ok, false, `${label || '旧请求'}必须被拒绝`);
  assert.equal(snap(g), before, `${label || '拒绝'}不得修改任何业务状态`);
  return r;
}

let passed = 0;
function runGroup(tag, title, fn) {
  fn();
  passed++;
  console.log(`✅ [${tag}] ${title}`);
}

/* ==================== R5-E · 旧版税务事件迁移补号、去重、续局同额防重放 ==================== */
runGroup('R5-E', 'E1–E4 旧档缺号/重复号/嵌套待办迁移补齐，续局同名同额拒旧三种，新凭据合法一次', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;

  // E1: 构造无 pendingId 的旧版（模拟 03cd492）202 单人自由圈税务待办，恢复后补齐编号并成功付款一次
  {
    const g = cleanGame(c, { rule: '202', mode: 'solo', count: 1, cash: 20000 });
    const p = g.players[0];
    p.inFT = true;
    E.resolveSpace(g, p, { space: { t: 'taxaudit' }, deficit: 0 });
    assert.equal(g.pending.type, 'ftEvent');
    assert.equal(g.pending.amount, 10000);
    // 剥离 pendingId 模拟 03cd492 历史编码存档
    const legacyObj = JSON.parse(save(S, g, true));
    delete legacyObj.g.pending.pendingId;
    const rawLegacy = JSON.stringify(legacyObj);

    const g1 = restore(S, rawLegacy);
    assert.equal(g1.pending.type, 'ftEvent');
    assert.equal(typeof g1.pending.pendingId, 'string');
    assert(g1.pending.pendingId.length > 0, '旧档缺 pendingId 必须在迁移阶段补齐');
    const id1 = g1.pending.pendingId;
    const rngBefore = JSON.stringify(g1.rngState);

    // 再次恢复幂等且不消耗随机数
    const g2 = roundTrip(S, g1, true);
    assert.equal(g2.pending.pendingId, id1, '已补齐的 pendingId 再次读档必须稳定不变');
    assert.equal(JSON.stringify(g2.rngState), rngBefore, '补号绝不消耗游戏随机数');

    // 使用当前身份合法支付一次，余额 ¥20,000 -> ¥10,000，forcedCount=1，重放与刷新均不再扣款
    const ref = { pendingId: g2.pending.pendingId, sessionToken: E.sessionToken(g2) };
    const r = A.ftEvent(g2, 'taxaudit', 10000, ref);
    assert.equal(r.ok, true);
    assert.equal(g2.players[0].cash, 10000);
    assert.equal(g2.players[0].stats.forcedCount, 1);
    assert.equal(E.clearPending(g2), true);
    rejectUnchanged(g2, () => A.ftEvent(g2, 'taxaudit', 10000, ref), '已清空待办重放');
    const g3 = roundTrip(S, g2, false);
    assert.equal(g3.players[0].cash, 10000);
    assert.equal(g3.pending, null);
  }

  // E2: 重复号、缺号、嵌套 returnPending / returnOpportunity，已结算 _consumed 不被重置，二次恢复幂等
  {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 50000 });
    const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');
    const innerOpp = {
      type: 'opportunity202', p: 0, choices: ['capgain', 'cashflow'], market: m36,
      pendingId: 'dup-id-1',
      flow: { version: 1, cards: {}, view: 'choices', decision: null, marketDone: false }
    };
    const midMarket = {
      type: 'market', p: 0, card: m36, returnOpportunity: innerOpp,
      pendingId: 'dup-id-1', _consumed: true
    };
    g.pending = {
      type: 'deficit', p: 0, amount: 500, debtId: 'debt-1', returnPending: midMarket
      // 故意省略外层 pendingId
    };
    g.pendingDebts = [{ id: 'debt-1', pid: 0, amount: 500, totalLoss: 500, cashUsed: 0, round: 1, turnNo: 0 }];
    const rng0 = JSON.stringify(g.rngState);
    const r1 = restore(S, save(S, g, true));
    const ids = [
      r1.pending.pendingId,
      r1.pending.returnPending.pendingId,
      r1.pending.returnPending.returnOpportunity.pendingId
    ];
    assert.equal(new Set(ids).size, 3, '外层缺号与嵌套重复号必须全部唯一消解');
    assert.equal(r1.pending.returnPending._consumed, true, '已结算标记不能被重置为未结');
    assert.equal(JSON.stringify(r1.rngState), rng0, '嵌套补号不消耗随机状态');
    const r2 = roundTrip(S, r1, true);
    assert.deepEqual([
      r2.pending.pendingId,
      r2.pending.returnPending.pendingId,
      r2.pending.returnPending.returnOpportunity.pendingId
    ], ids, '首次修复后二次读档不重复修复');
  }

  // E3 & E4: 连续两次同名同额 taxaudit ¥1,000，首笔兼容 3 参成功，第二笔恢复两次拒旧三种（无参/仅旧ID/旧会话），新凭据成功一次 + 缺款补贷重试
  {
    const g0 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 10000 });
    g0.players[0].inFT = true;
    const ev = c.FT_EVENTS.taxaudit;
    E.setPending(g0, { type: 'ftEvent', key: 'taxaudit', ev, amount: 1000 });
    assert.equal(A.ftEvent(g0, 'taxaudit', 1000).ok, true, '首次合法三参兼容调用须保留');
    assert.equal(g0.players[0].cash, 9000);
    assert.equal(g0.players[0].stats.forcedCount, 1);
    E.clearPending(g0);

    const p2 = E.setPending(g0, { type: 'ftEvent', key: 'taxaudit', ev, amount: 1000 });
    const oldId = p2.pendingId, oldTok = E.sessionToken(g0);
    const g = roundTripTwice(S, g0, true);
    assert.equal(g.pending.pendingId, oldId);
    assert.equal(g.players[0].cash, 9000);
    assert.equal(g.players[0].stats.forcedCount, 1);

    // 三种旧调用全部拒绝且零改动
    rejectUnchanged(g, () => A.ftEvent(g, 'taxaudit', 1000), 'E3 三参歧义旧调用');
    rejectUnchanged(g, () => A.ftEvent(g, 'taxaudit', 1000, oldId), 'E3 续局后仅带旧ID');
    rejectUnchanged(g, () => A.ftEvent(g, 'taxaudit', 1000, { pendingId: oldId, sessionToken: oldTok }), 'E3 旧会话token');
    // 篡改金额拒绝
    const freshRef = { pendingId: oldId, sessionToken: E.sessionToken(g) };
    rejectUnchanged(g, () => A.ftEvent(g, 'taxaudit', 999, freshRef), 'E4 篡改金额');

    // 当次完整身份成功一次，二次重放拒绝
    assert.equal(A.ftEvent(g, 'taxaudit', 1000, freshRef).ok, true);
    assert.equal(g.players[0].cash, 8000);
    assert.equal(g.players[0].stats.forcedCount, 2);
    rejectUnchanged(g, () => A.ftEvent(g, 'taxaudit', 1000, freshRef), 'E3 已扣完再次重放');
    E.clearPending(g);

    // E4 缺款补贷再确认（自由圈有稳定被动收入具备授信，现金不足时补贷 ¥800 再付清 ¥1,000）
    g.players[0].assets.ftBusiness.push({ id: 'ftb1', name: '连锁便利店', cost: 500000, cf: 15000, holdingId: 'ftb_e4' });
    g.players[0].cash = 200;
    const p3 = E.setPending(g, { type: 'ftEvent', key: 'taxaudit', ev, amount: 1000 });
    const ref3 = { pendingId: p3.pendingId, sessionToken: E.sessionToken(g) };
    const rShort = A.ftEvent(g, 'taxaudit', 1000, ref3);
    assert.equal(rShort.ok, false);
    assert.equal(rShort.shortfall, 800);
    assert.equal(A.takeLoan(g, 800).ok, true);
    assert.equal(A.ftEvent(g, 'taxaudit', 1000, ref3).ok, true);
    assert.equal(g.players[0].cash, 0);
    assert.equal(g.players[0].stats.forcedCount, 3);
  }
});

/* ==================== R5-C · 同一标的股票双顺序转让（CG3/CG4 × M12/M09/M36）与篡价拒扣 ==================== */
runGroup('R5-C', 'C1–C5 CG3/CG4 同标的先投资后转让与先行情后转让六组全过，拒绝篡价换卡与旧请求', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const cases = [
    { cardId: 'cg3', mId: 'm12', expectedPrice: 75 },
    { cardId: 'cg3', mId: 'm09', expectedPrice: 17 },
    { cardId: 'cg3', mId: 'm36', expectedPrice: 13 },
    { cardId: 'cg4', mId: 'm12', expectedPrice: 75 },
    { cardId: 'cg4', mId: 'm09', expectedPrice: 17 },
    { cardId: 'cg4', mId: 'm36', expectedPrice: 54 }
  ];

  for (const tc of cases) {
    for (const marketFirst of [false, true]) {
      const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 100000 });
      const [p0, p1] = g.players;
      const baseCard = c.DECK_CAPGAIN.find(x => x.id === tc.cardId);
      const mCard = c.DECK_MARKET_202.find(x => x.id === tc.mId);
      g.decks.capgain.draw.push(baseCard);
      const P = E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'], market: mCard });
      A.opportunityState(g);

      if (marketFirst) {
        const Pm = E.setPending(g, { type: 'market', card: mCard, returnOpportunity: P });
        Pm.impact = A.marketImpact(g, mCard);
        P.flow.marketDone = true;
        g.pending = P;
      }

      const drawn = A.chooseDeck(g, 'capgain');
      assert.equal(drawn.ok, true);
      if (!marketFirst) {
        P.impact = A.marketImpact(g, mCard);
        P.quoteRecorded = true;
      }
      // 模拟 showDealCard 通过 E.priceDeal 取得当前有效报价卡
      const pricedView = E.priceDeal(g, P.deal);
      assert.equal(pricedView.price, tc.expectedPrice);
      assert.equal(A.dealCost(g, pricedView, 100), tc.expectedPrice * 100);

      // C4: 同号改价、换标的、买家少 ¥1 均拒绝零改动
      rejectUnchanged(g, () => A.sellOpportunity(g, { ...pricedView, price: tc.expectedPrice + 1 }, 1, 1000), '同号改价');
      rejectUnchanged(g, () => A.sellOpportunity(g, { ...pricedView, symbol: '600666' }, 1, 1000), '换标的');
      const saveCash1 = p1.cash;
      p1.cash = 1000 + tc.expectedPrice * 100 - 1;
      rejectUnchanged(g, () => A.sellOpportunity(g, pricedView, 1, 1000), '买家差 ¥1');
      p1.cash = saveCash1;

      // 合法转让一次
      const rOk = A.sellOpportunity(g, pricedView, 1, 1000);
      assert.equal(rOk.ok, true, `${tc.cardId}/${tc.mId}/marketFirst=${marketFirst}: ${rOk.msg}`);
      assert.equal(p0.cash, 101000);
      assert.equal(p1.cash, 100000 - 1000 - tc.expectedPrice * 100);
      assert.equal(p1.assets.stocks.length, 1);
      assert.equal(p1.assets.stocks[0].symbol, '300999');
      assert.equal(p1.assets.stocks[0].cost, tc.expectedPrice);
      assert.equal(p1.assets.stocks[0].shares, 100);
      assert.equal(P.flow.decision, 'transferred');
      assert.equal(P.flow.marketDone, marketFirst);
      assert.equal(p0.stats.dealsSold, 1);
      assert.equal(p0.stats.dealsSoldTotal, 1000);
      // 重复转让拒绝
      rejectUnchanged(g, () => A.sellOpportunity(g, pricedView, 1, 1000), '重复转让');
    }
  }

  // 买家余额刚好相等 + 保存后继续使用同一有效报价
  {
    const g0 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 100000 });
    const cg3 = c.DECK_CAPGAIN.find(x => x.id === 'cg3');
    const m12 = c.DECK_MARKET_202.find(x => x.id === 'm12');
    g0.decks.capgain.draw.push(cg3);
    const P = E.setPending(g0, { type: 'opportunity202', choices: ['capgain', 'cashflow'], market: m12 });
    A.opportunityState(g0);
    A.chooseDeck(g0, 'capgain');
    P.impact = A.marketImpact(g0, m12);
    g0.players[1].cash = 8500; // 1,000 + 7,500 刚好
    const oldView = E.priceDeal(g0, P.deal);
    const g = roundTripTwice(S, g0, true);
    rejectUnchanged(g, () => A.sellOpportunity(g, oldView, 1, 1000), '恢复后旧卡对象应拒绝');
    const freshView = E.priceDeal(g, g.pending.deal);
    assert.equal(A.sellOpportunity(g, freshView, 1, 1000).ok, true);
    assert.equal(g.players[0].cash, 101000);
    assert.equal(g.players[1].cash, 0);
  }
});

/* ==================== R5-A · 旧合购实体纠错、三人尾差消除与 2–6 人守恒 ==================== */
runGroup('R5-A', 'A1–A3 真实旧合购错误实体迁移纠错、三人估值消除 ¥1,289,999 尾差、2–6 人守恒与挂牌边界', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  const m29 = c.DECK_MARKET_202.find(x => x.id === 'm29');
  const m27 = c.DECK_MARKET_202.find(x => x.id === 'm27');

  // A1: 合成含 e18ebee 错误实体快照（未写入 wholeCost、referencePrice/rent 已按小份额反推失真）的旧档，经两次恢复校正后执行 M29
  const legacyCases = [
    { bAmt: 100000, badRef: 1290000, badRent: 5375 },
    { bAmt: 386000, badRef: 1289871, badRent: 5418 },
    { bAmt: 386999, badRef: 1161000, badRent: 0 }
  ];
  for (const lc of legacyCases) {
    const g0 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    const [p0, p1] = g0.players;
    const aAmt = cf1.dp - lc.bAmt;
    const costs = E.splitInt(cf1.cost, [aAmt, lc.bAmt]);
    const rents = E.splitInt(cf1.rent, [aAmt, lc.bAmt]);
    const cfs = E.splitInt(cf1.cf, [aAmt, lc.bAmt]);
    const pid = 'property-legacy-e18-' + lc.bAmt;
    const h0 = { nm: cf1.nm + '（共有）', dp: aAmt, cost: costs[0], projectDebt: costs[0] - aAmt, financingRate: 0.0041, rent: rents[0], cf: cfs[0], share: aAmt / cf1.dp, joint: true, propertyId: pid, holdingId: 'h-0', capital: false, tier: 'res', opProfile: 'housing', buyRound: 1, heldYears: 0 };
    const h1 = { nm: cf1.nm + '（共有）', dp: lc.bAmt, cost: costs[1], projectDebt: costs[1] - lc.bAmt, financingRate: 0.0041, rent: rents[1], cf: cfs[1], share: lc.bAmt / cf1.dp, joint: true, propertyId: pid, holdingId: 'h-1', capital: false, tier: 'res', opProfile: 'housing', buyRound: 1, heldYears: 0 };
    p0.assets.realEstate.push(h0); p1.assets.realEstate.push(h1);
    // 注入 e18ebee 遗留的错误实体（无 wholeCost）
    E.assetMarket(g0).properties[pid] = {
      id: pid, nm: cf1.nm, referencePrice: lc.badRef, referenceIndex: 1, referenceRevision: 2,
      rent: lc.badRent, downRate: 0.3, capital: false, createdAge: 20,
      history: [
        { type: '买入', propertyId: pid, holdingId: 'h-0', player: 0, round: 1, age: 20, share: h0.share, cost: h0.cost, debt: h0.projectDebt, fee: 0 },
        { type: '买入', propertyId: pid, holdingId: 'h-1', player: 1, round: 1, age: 20, share: h1.share, cost: h1.cost, debt: h1.projectDebt, fee: 0 }
      ]
    };
    const cashSnap = [p0.cash, p1.cash];
    const g = roundTripTwice(S, g0, false);
    assert.deepEqual(Array.from(g.players, x => x.cash), cashSnap, '旧档校正不改写历史现金');
    const prop = E.assetMarket(g).properties[pid];
    assert.equal(prop.referencePrice, 1290000);
    assert.equal(prop.rent, 5375);
    assert.equal(E.propertyValue(g, g.players[0].assets.realEstate[0]) + E.propertyValue(g, g.players[1].assets.realEstate[0]), 1290000);

    E.setPending(g, { type: 'market', card: m29 });
    A.marketImpact(g, m29);
    const r0 = g.players[0].assets.realEstate[0], r1 = g.players[1].assets.realEstate[0];
    assert.equal(prop.rent, 4300);
    assert.equal(r0.rent + r1.rent, 4300);
    assert.equal(r0.cf + r1.cf, 598);
    assert.equal(E.propertyValue(g, r0) + E.propertyValue(g, r1), 1083600);
  }

  // A2: 三人出资 187,000 / 100,000 / 100,000 与 221,457 / 100,000 / 65,543 + 2–6 人确定性分拆守恒（含 ¥1）
  const multiSplits = [
    [187000, 100000, 100000],
    [100000, 187000, 100000],
    [221457, 100000, 65543],
    [386998, 1, 1],
    [100000, 100000, 100000, 87000],
    [100000, 100000, 100000, 86999, 1],
    [77400, 77400, 77400, 77400, 77399, 1]
  ];
  for (const amts of multiSplits) {
    const n = amts.length;
    const g = cleanGame(c, { rule: '202', mode: 'age', count: n, cash: 1000000 });
    g.decks.cashflow.draw.push(cf1);
    E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
    const d = A.chooseDeck(g, 'cashflow');
    assert.equal(d.ok, true);
    const parts = amts.slice(1).map((amt, i) => ({ id: i + 1, amt }));
    const r = A.buyDealJoint(g, d.card, parts);
    assert.equal(r.ok, true, `split ${amts}: ${r.msg}`);
    E.clearPending(g);
    const hs = g.players.map(p => p.assets.realEstate[0]);
    assert.equal(hs.reduce((s, h) => s + h.dp, 0), 387000);
    assert.equal(hs.reduce((s, h) => s + h.cost, 0), 1290000);
    assert.equal(hs.reduce((s, h) => s + E.projectDebt(h), 0), 903000);
    assert.equal(hs.reduce((s, h) => s + h.rent, 0), 5375);
    assert.equal(hs.reduce((s, h) => s + h.cf, 0), 1673);
    assert.equal(hs.reduce((s, h) => s + E.propertyValue(g, h), 0), 1290000, `split ${amts} 初始估值守恒 ¥1,290,000`);
    const gR = roundTripTwice(S, g, false);
    const hsR = gR.players.map(p => p.assets.realEstate[0]);
    assert.equal(hsR.reduce((s, h) => s + E.propertyValue(gR, h), 0), 1290000);
    E.setPending(gR, { type: 'market', card: m29 });
    A.marketImpact(gR, m29);
    assert.equal(hsR.reduce((s, h) => s + h.rent, 0), 4300);
    assert.equal(hsR.reduce((s, h) => s + h.cf, 0), 598);
    assert.equal(hsR.reduce((s, h) => s + E.propertyValue(gR, h), 0), 1083600, `split ${amts} 降租估值守恒 ¥1,083,600`);
  }

  // A3: 已发生真实售房/挂牌的旧实体绝不被 repairLegacyJointProperties 覆盖
  {
    const g0 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    g0.decks.cashflow.draw.push(cf1);
    E.setPending(g0, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
    const d = A.chooseDeck(g0, 'cashflow');
    assert(A.buyDealJoint(g0, d.card, [{ id: 1, amt: 100000 }]).ok);
    E.clearPending(g0);
    E.setPending(g0, { type: 'market', card: m27 });
    const imp = A.marketImpact(g0, m27);
    assert(A.marketSell(g0, A.marketOptions(g0, m27, imp).find(x => x.pid === 1)).ok);
    E.clearPending(g0);
    const pid = g0.players[0].assets.realEstate[0].propertyId;
    delete E.assetMarket(g0).properties[pid].wholeCost; // 模拟旧档已发生部分出售
    const g = roundTripTwice(S, g0, false);
    assert.equal(E.assetMarket(g).properties[pid].referencePrice, 1935000, '已有真实挂牌与售房历史绝不被迁移覆写回买价');
  }
});

/* ==================== R5-D · 合购请求绑定当前机会身份（跨恢复/同卡新机会/跨局拒旧） ==================== */
runGroup('R5-D', 'D1–D3 合购跨恢复、同席重抽同卡、跨局均拒旧零改动，当次新卡合法成交一次后拒连点', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');
  const drawCF1 = g => {
    g.decks.cashflow.draw.push(cf1);
    E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'], market: m36 });
    const o = A.chooseDeck(g, 'cashflow');
    assert.equal(o.ok, true);
    g.pending.impact = A.marketImpact(g, m36);
    return o.card;
  };

  for (const mode of ['restore-twice', 'redraw-same-seat', 'market-first']) {
    let g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    const oldCard = drawCF1(g);
    const parts = [{ id: 1, amt: 100000 }];
    if (mode === 'restore-twice') {
      g = roundTripTwice(S, g, true);
    } else if (mode === 'redraw-same-seat') {
      g.pending.flow.marketDone = true;
      A.decideOpportunity(g, 'skipped');
      E.clearPending(g);
      E.endTurn(g); E.endTurn(g);
      drawCF1(g);
    } else {
      g.pending.flow.marketDone = true;
      g = roundTripTwice(S, g, true);
    }
    const currentCard = g.pending.deal;
    assert.equal(currentCard.id, 'cf1');
    assert.equal(g.cur, 0);
    // 拒旧（老卡对象 + 同号篡价）
    rejectUnchanged(g, () => A.buyDealJoint(g, oldCard, parts), `D(${mode}) 旧卡对象`);
    rejectUnchanged(g, () => A.buyDealJoint(g, { ...currentCard, dp: 100001 }, parts), `D(${mode}) 篡改首付`);
    // 切换方向回来看仍保留当前绑定，合法成交一次
    g.pending.flow.view = 'choices';
    rejectUnchanged(g, () => A.buyDealJoint(g, currentCard, parts), `D(${mode}) choices视图`);
    assert.equal(A.chooseDeck(g, 'cashflow').revisited, true);
    assert.equal(A.buyDealJoint(g, g.pending.deal, parts).ok, true);
    assert.deepEqual(Array.from(g.players, p => [p.cash, p.assets.realEstate.length]), [[713000, 1], [900000, 1]]);
    // 连点拒绝
    rejectUnchanged(g, () => A.buyDealJoint(g, g.pending.deal, parts), `D(${mode}) 连点重放`);
  }

  // 同卡跨局拒绝
  {
    const gA = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    const gB = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    const cardA = drawCF1(gA);
    drawCF1(gB);
    rejectUnchanged(gB, () => A.buyDealJoint(gB, cardA, [{ id: 1, amt: 100000 }]), 'D 跨局同卡请求');
    assert.equal(A.buyDealJoint(gB, gB.pending.deal, [{ id: 1, amt: 100000 }]).ok, true);
  }
});

/* ==================== R5-F · 恢复后残缺 impact 预览纯只读（market / opportunity202） ==================== */
runGroup('R5-F', 'F1–F3 无/空/残缺/已用 impact 经两次恢复后预览逐字节零改动，正式应用后成交 ¥567,600 一次', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');

  for (const kind of ['market', 'opportunity202']) {
    for (const initImpact of [undefined, {}, { forced: [] }]) {
      for (const preId of [false, true]) {
        let g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
        const biz = { nm: '汽车经销店', cost: 258000, cf: 2150 };
        if (preId) E.holdingId(g, biz);
        g.players[0].assets.business.push(biz);
        const node = kind === 'market' ? { type: 'market', card: m36 } : { type: 'opportunity202', market: m36, choices: ['capgain', 'cashflow'] };
        if (initImpact !== undefined) node.impact = JSON.parse(JSON.stringify(initImpact));
        E.setPending(g, node);
        if (kind !== 'market') A.opportunityState(g);

        g = roundTripTwice(S, g, true);
        const before = snap(g), nextBefore = E.assetMarket(g).next;
        const pre1 = A.marketOptions(g, m36);
        const pre2 = A.marketOptions(g, m36);
        assert.equal(snap(g), before, `F(${kind}/${JSON.stringify(initImpact)}/preId=${preId}) 预览必须逐字节只读`);
        assert.equal(E.assetMarket(g).next, nextBefore);
        assert.equal(pre1.length, 1);
        assert.equal(pre2.length, 1);
        rejectUnchanged(g, () => A.marketSell(g, pre1[0]), 'F 未应用预览选项不可成交');

        // 正式应用一次后可按新选项收入 ¥567,600 一次
        const imp = A.marketImpact(g, m36);
        assert.equal(imp.applied, true);
        const realOpt = A.marketOptions(g, m36, imp)[0];
        assert.equal(A.marketSell(g, realOpt).ok, true);
        assert.equal(g.players[0].cash, 1567600);
        rejectUnchanged(g, () => A.marketSell(g, realOpt), 'F 已成交重复点击');
      }
    }
  }
});

/* ==================== R5-G · 融资/费用/份额变动旧报价失效 & 存档不泄漏 sessionToken ==================== */
runGroup('R5-G', 'G1–G3 M27 融资/费用/份额/换资产变动均拒旧报价并可重报成交；存档无 sessionToken 且原局与双独立恢复隔离', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  const m27 = c.DECK_MARKET_202.find(x => x.id === 'm27');
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');

  function setupM27() {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    g.decks.cashflow.draw.push(cf1);
    E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
    const d = A.chooseDeck(g, 'cashflow');
    assert(A.buyDeal(g, d.card).ok);
    E.clearPending(g);
    E.setPending(g, { type: 'market', card: m27 });
    const imp = A.marketImpact(g, m27);
    const opt = imp.options.find(x => x.pid === 0);
    return { g, p: g.players[0], h: g.players[0].assets.realEstate[0], opt };
  }

  // G1: 正常对照 ¥1,032,000 + 改融资 ¥903,000 -> ¥913,000 拒旧并刷新为 ¥1,022,000 成交一次
  {
    const { g, p, opt } = setupM27();
    const cash0 = p.cash;
    assert.equal(opt.proceeds, 1032000);
    assert.equal(A.marketSell(g, opt).ok, true);
    assert.equal(p.cash - cash0, 1032000);
  }
  {
    const { g, p, h, opt } = setupM27();
    assert.equal(h.projectDebt, 903000);
    h.projectDebt = 913000;
    const cash0 = p.cash;
    rejectUnchanged(g, () => A.marketSell(g, opt), 'G1 融资变动旧报价');
    const fresh = A.marketOptions(g, m27, g.pending.impact).find(x => x.pid === 0);
    assert.equal(fresh.debt, 913000);
    assert.equal(fresh.proceeds, 1022000);
    assert(fresh.sub.includes('¥1,022,000'));
    assert.equal(A.marketSell(g, fresh).ok, true);
    assert.equal(p.cash - cash0, 1022000);
    assert.equal(p.assets.realEstate.length, 0);
    rejectUnchanged(g, () => A.marketSell(g, fresh), 'G1 成交后重放');
  }

  // G2: 仅费用变化（0 -> 0.01）、份额变化、篡改字段、同价换资产
  {
    const { g, p, opt } = setupM27();
    assert.equal(E.assetMarket(g).feeRate, 0);
    E.assetMarket(g).feeRate = 0.01;
    const cash0 = p.cash;
    rejectUnchanged(g, () => A.marketSell(g, opt), 'G2 仅费用变化旧报价');
    const fresh = A.marketOptions(g, m27, g.pending.impact).find(x => x.pid === 0);
    assert.equal(fresh.fee, 19350);
    assert.equal(fresh.proceeds, 1935000 - 903000 - 19350);
    assert.equal(A.marketSell(g, fresh).ok, true);
    assert.equal(p.cash - cash0, 1012650);
  }
  {
    const { g, h, opt } = setupM27();
    h.share = 0.5;
    rejectUnchanged(g, () => A.marketSell(g, opt), 'G2 份额变化旧报价');
    h.share = 1;
    rejectUnchanged(g, () => A.marketSell(g, { ...opt, proceeds: 1032001 }), 'G2 篡改净回款');
    rejectUnchanged(g, () => A.marketSell(g, { ...opt, propertyId: 'other-prop' }), 'G2 替换实体编号');
  }

  // G3: 嵌套行情与 options 存档不泄漏 sessionToken/_handoverConfirmed，原局仍有效，同原文双独立恢复隔离
  {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    g.players[0].assets.business.push({ nm: '汽车经销店', cost: 258000, cf: 2150 });
    const opp = E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'], market: m36 });
    A.opportunityState(g);
    const Pm = E.setPending(g, { type: 'market', card: m36, returnOpportunity: opp });
    Pm.impact = A.marketImpact(g, m36);
    Pm._handoverConfirmed = true;
    opp._handoverViewer = 1;
    const liveOpt = Pm.impact.options[0];
    const liveTok = E.sessionToken(g);
    assert(liveTok && liveOpt.sessionToken === liveTok);

    const raw = save(S, g, true);
    assert(!raw.includes(liveTok), 'encode 原文不得含 sessionToken 值');
    assert(!raw.includes('"sessionToken"'), 'encode 原文不得含 sessionToken 键');
    assert(!raw.includes('_handoverConfirmed') && !raw.includes('_handoverViewer'), 'encode 不得残留交接标记');
    // 原局许可保持有效
    assert.equal(E.sessionToken(g), liveTok);
    assert.equal(A.marketSell(g, liveOpt).ok, true);

    // 同一存档原文独立恢复两份，彼此许可互相隔离
    const b1 = restore(S, raw), b2 = restore(S, raw);
    assert.equal(b1.gameId, g.gameId);
    assert.equal(b2.gameId, g.gameId);
    assert.notEqual(E.sessionToken(b1), liveTok);
    assert.notEqual(E.sessionToken(b1), E.sessionToken(b2));
    rejectUnchanged(b1, () => A.marketSell(b1, liveOpt), 'G3 恢复前选项');
    const optB1 = A.marketOptions(b1, b1.pending.card, b1.pending.impact)[0];
    rejectUnchanged(b2, () => A.marketSell(b2, optB1), 'G3 同原文双恢复交叉提交');
    assert.equal(A.marketSell(b1, optB1).ok, true);
    assert.equal(b1.players[0].cash, 1567600);
  }
});

/* ==================== R5-I · 破产者不得排在胜者之前，各出口名次完全统一 ==================== */
runGroup('R5-I', 'I1–I2 真实69→70破产后乙排第1/甲标已出局(null)且不出现第null名，覆盖清偿/三人并列/全员出局/认输', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState, Su = c.UiSummary;

  // I1: 101 双人种子 42，乙锁定 -¥500,000，甲 69 岁失业 ¥100 真实经过发薪日欠 ¥23,400 宣告破产
  {
    const g = cleanGame(c, { rule: '101', mode: 'age', count: 2, cash: 0 });
    const [a, b] = g.players;
    b.cash = 0; b.liabs.home = 500000; E.ensureLoans(b);
    b.age = 70; b.settledYears = 50; b.finished = true; E.recordFinalRank(g, b, 'age-settlement');

    a.age = 69; a.settledAge = 69; a.settledYears = 49; a.joblessNeed = 3; a.joblessProgress = 0;
    E.refreshLife(g, a); a.cash = 100;
    a.pos = (c.RAT_RACE.findIndex(s => s.t === 'paycheck') - 1 + c.RAT_RACE.length) % c.RAT_RACE.length;
    const ld = E.movePlayer(g, a, 1);
    assert.equal(a.age, 70);
    assert.equal(ld.deficit, 23400);
    E.resolveSpace(g, a, ld);
    assert.equal(E.endTurn(g), null, '未清偿前不可判胜');
    assert.equal(g.over, false);

    assert.equal(A.declareBankruptcy(g, a).ok, true);
    assert.equal(g.over, true);
    assert.equal(g.winner, 1, '胜者必须为乙');
    assert.equal(E.rankPlayers(g)[0].id, 1, 'rankPlayers 必须将胜者乙列第一');
    assert.equal(E.rankPosition(g, b), 1);
    assert.equal(E.rankPosition(g, a), null);

    const js = JSON.parse(Su.exportJSON(g));
    assert.equal(js.players[1].rank.position, 1);
    assert.equal(js.players[1].rank.of, 1);
    assert.equal(js.players[0].rank.position, null);
    assert.equal(js.players[0].rank.of, 1);
    assert.equal(js.players[0].rank.eligible, false);
    assert.equal(js.players[0].rank.bookNetWorth, 100);

    const md = Su.exportMarkdown(g);
    assert(!md.includes('第 null 名'), 'Markdown 绝不能输出第 null 名');
    assert(md.includes('第 1 / 1 名') && md.includes('已出局'));
    const htmlA = Su.reportHTML(g, 0), htmlB = Su.reportHTML(g, 1);
    assert(!htmlA.includes('第 null 名') && htmlA.includes('已出局'));
    assert(htmlB.includes('第 1 / 1 名'));

    // 读档后保持一致
    const gR = roundTripTwice(S, g, false);
    assert.equal(gR.winner, 1);
    assert.deepEqual(JSON.parse(Su.exportJSON(gR)).players.map(x => x.rank.position), [null, 1]);
  }

  // I2: 三人含破产者 + 并列 [1, 1, null]；全员出局 [null, null]；主动认输
  {
    const g = cleanGame(c, { rule: '101', mode: 'age', count: 3, cash: 200000 });
    g.players[2].out = true; g.players[2].outReason = '破产'; g.players[2].cash = 999999;
    g.players[0].age = 70; g.players[0].settledYears = 50;
    g.players[1].age = 70; g.players[1].settledYears = 50;
    E.endTurn(g); E.endTurn(g);
    assert.equal(g.over, true);
    assert.deepEqual(Array.from(g.tiedWinners), [0, 1]);
    assert.equal(g.winner, 0);
    const js = JSON.parse(Su.exportJSON(g));
    assert.deepEqual(js.players.map(x => x.rank.position), [1, 1, null]);
    assert.deepEqual(js.players.map(x => x.rank.of), [2, 2, 2]);
  }
  {
    const gAllOut = cleanGame(c, { rule: '101', mode: 'age', count: 2, cash: 100 });
    assert(A.declareBankruptcy(gAllOut, gAllOut.players[0]).ok);
    assert(A.declareBankruptcy(gAllOut, gAllOut.players[1]).ok);
    assert.equal(gAllOut.over, true);
    assert.equal(gAllOut.winner, null);
    const js = JSON.parse(Su.exportJSON(gAllOut));
    assert.deepEqual(js.players.map(x => x.rank.position), [null, null]);
    assert.deepEqual(js.players.map(x => x.rank.of), [0, 0]);
    assert(!Su.exportMarkdown(gAllOut).includes('第 null 名'));
  }
  {
    // 主动认输不占有效名次、保留资产负债
    const gSur = cleanGame(c, { rule: '101', mode: 'age', count: 2, cash: 500000 });
    gSur.players[0].out = true; gSur.players[0].outReason = '主动认输';
    gSur.players[1].cash = 10000; gSur.players[1].age = 70; gSur.players[1].settledYears = 50;
    gSur.cur = 1; E.endTurn(gSur);
    assert.equal(gSur.winner, 1);
    const js = JSON.parse(Su.exportJSON(gSur));
    assert.deepEqual(js.players.map(x => x.rank.position), [null, 1]);
    assert.equal(js.players[0].rank.bookNetWorth, 500000);
  }
});

/* ==================== R5-J · 真实重跑 288 局、全量 JSON/SHA256/表格/个案校验 + 4 项反向改错验证 ==================== */
runGroup('R5-J', 'J1–J2 新跑 288 局全量比对提交 JSON、7 个源码摘要、逐行 Markdown 表格与个案，并验证 4 类改错必检出', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-r5-j-'));
  try {
    const freshPath = path.join(tmpDir, 'fresh.json');
    execFileSync(process.execPath, [path.join(ROOT, 'tools', 'audit-balance.js'), '--out', freshPath], { cwd: ROOT, stdio: 'pipe' });
    const fresh = JSON.parse(fs.readFileSync(freshPath, 'utf8'));
    const committed = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', '游戏平衡核验数据.json'), 'utf8'));
    const md = fs.readFileSync(path.join(ROOT, 'docs', '游戏平衡核验.md'), 'utf8');

    function verifyConsistency(freshObj, committedObj, mdText) {
      const copyCommitted = JSON.parse(JSON.stringify(committedObj));
      const ver = copyCommitted.verification;
      assert(ver && ver.fileSha256, '缺少 verification.fileSha256');
      delete copyCommitted.verification;
      assert.deepEqual(freshObj, copyCommitted, '新跑审计输出与提交 JSON 主体不一致');

      const requiredFiles = ['js/data-careers.js', 'js/data-board.js', 'js/data-cards-101.js', 'js/data-cards-202.js', 'js/engine.js', 'js/engine-actions.js', 'tools/audit-balance.js'];
      for (const f of requiredFiles) {
        assert(ver.fileSha256[f], `缺少 ${f} 摘要`);
        const actualSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex');
        assert.equal(ver.fileSha256[f], actualSha, `${f} SHA-256 摘要不匹配`);
      }

      const rows = freshObj.rows;
      assert.equal(rows.length, 288);
      assert.equal(new Set(rows.map(r => `${r.rule}|${r.policy}|${r.career}|${r.seed}`)).size, 288);
      assert(rows.every(r => !r.capped && !r.deadlock && !r.unresolvedNegCash));

      // 逐行校验 4 个规则/策略汇总表行
      for (const z of freshObj.summary) {
        const grp = rows.filter(r => r.rule === z.rule && r.policy === z.policy);
        const ages = grp.filter(r => r.escapeAge != null).map(r => r.escapeAge).sort((a, b) => a - b);
        const rowLine = `| ${z.rule} / ${z.policy} | ${grp.length} | ${ages.length} | ${ages[Math.floor(ages.length / 2)]} | ${grp.filter(r => r.bankrupt).length} | 0 | 0 / 0 | ${grp.filter(r => r.dream).length} | ${grp.filter(r => r.empire).length} |`;
        assert(mdText.includes(rowLine), `Markdown 汇总表缺少或错写行：${rowLine}`);
      }

      // 独立重算四职业六分类 + 合计 + 个案所在行
      const total6 = [0, 0, 0, 0, 0, 0];
      for (const rec of freshObj.lowIncome202) {
        const grp = rows.filter(r => r.rule === '202' && r.career === rec.career);
        assert.equal(grp.length, 12);
        const sub = [0, 0, 0, 0, 0, 0];
        for (const r of grp) {
          const a = r.firstDeficitTurn, b = r.firstInvestTurn;
          const idx = (a == null) ? (b == null ? 5 : 1) : (b == null ? 0 : a < b ? 2 : a > b ? 3 : 4);
          sub[idx]++; total6[idx]++;
          if (b != null) {
            const caseLine = mdText.split('\n').find(l => l.includes(String(r.seed)));
            assert(caseLine, `Markdown 缺少个案种子 ${r.seed}`);
            assert(caseLine.includes(rec.career) && caseLine.includes(r.policy), `个案行 ${r.seed} 缺少职业或策略`);
            assert(caseLine.includes(`${r.firstInvestAge} 岁 / 第 ${r.firstInvestTurn} 回合`), `个案 ${r.seed} 投资时间不匹配`);
            assert(caseLine.includes(`${r.firstDeficitAge} 岁 / 第 ${r.firstDeficitTurn} 回合`), `个案 ${r.seed} 缺口时间不匹配`);
          }
        }
        assert.deepEqual(sub, ['deficitOnly', 'investOnly', 'deficitBeforeInvest', 'investBeforeDeficit', 'sameTurn', 'neither'].map(k => rec.orderCounts[k]));
        const careerLine = mdText.split('\n').find(l => l.startsWith(`| ${rec.career} |`));
        assert(careerLine && careerLine.includes(sub.join(' / ')), `Markdown 职业行 ${rec.career} 六分类不匹配`);
      }
      assert.deepEqual(total6, [46, 0, 1, 1, 0, 0]);
      assert(mdText.includes(total6.join(' / ')), 'Markdown 缺少合计六分类 46 / 0 / 1 / 1 / 0 / 0');
    }

    // 正向校验真实当前输出
    verifyConsistency(fresh, committed, md);

    // 反向改错测试（仅改内存副本，绝不污染原件）：4 类篡改全部必须抛出异常
    // 1) 改错一格表格
    assert.throws(() => verifyConsistency(fresh, committed, md.replace('| 101 / hold | 72 | 53 |', '| 101 / hold | 72 | 52 |')));
    // 2) 交换两个个案种子
    assert.throws(() => verifyConsistency(fresh, committed, md.replace('20260948', 'TMP_SEED').replace('20261024', '20260948').replace('TMP_SEED', '20261024')));
    // 3) 改一项摘要
    const badSha = JSON.parse(JSON.stringify(committed));
    badSha.verification.fileSha256['js/engine.js'] = '0'.repeat(64);
    assert.throws(() => verifyConsistency(fresh, badSha, md));
    // 4) 改一条 rows
    const badRow = JSON.parse(JSON.stringify(committed));
    badRow.rows[0].cash += 1;
    assert.throws(() => verifyConsistency(fresh, badRow, md));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`ROUND5_NODE_COMPLETE`);
