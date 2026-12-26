/* 第六轮正式上线专项回归：完全独立覆盖 E2/E3、G2、A2、A3、C4、D3、F1、F2、I2、J1、S、V（零外部交接包依赖）。 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');
const path = require('node:path');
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
  const n = opts.count != null ? opts.count : 2;
  const g = E.newGame({
    rule: opts.rule || '202',
    mode: opts.mode || 'age',
    count: n,
    names: opts.names || ['甲', '乙', '丙', '丁', '戊', '己'].slice(0, n),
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
  assert.equal(r.ok, false, `${label || '非法请求'}必须被拒绝`);
  assert.equal(snap(g), before, `${label || '拒绝'}不得修改任何业务状态`);
  return r;
}

function runGroup(tag, title, fn) {
  fn();
  console.log(`✅ [${tag}] ${title}`);
}

/* ==================== E2 · 统一待办编号两阶段补齐、防同轮撞号与 _consumed 恢复推进 ==================== */
runGroup('E2', '同轮补号与新建待办绝不重号，嵌套有效编号不被抢占，_consumed=true 恢复推进不卡死', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;

  // 1) 缺号税务待办恢复补号后，同轮付清并立即再创建同额事件，编号必须唯一且旧凭据被拒
  {
    let g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 10000 });
    g.players[0].inFT = true;
    const p1 = E.setPending(g, { type: 'ftEvent', key: 'taxaudit', ev: c.FT_EVENTS.taxaudit, amount: 1000 });
    delete p1.pendingId;
    const rng0 = JSON.stringify(g.rngState);
    g = roundTrip(S, g, true);
    assert.equal(JSON.stringify(g.rngState), rng0, '补号不消耗随机数');
    const ref1 = { pendingId: g.pending.pendingId, sessionToken: E.sessionToken(g) };
    assert(ref1.pendingId && typeof ref1.pendingId === 'string');
    assert.equal(A.ftEvent(g, 'taxaudit', 1000, ref1).ok, true);
    assert.equal(g.players[0].cash, 9000);
    assert.equal(g.players[0].stats.forcedCount, 1);
    assert.equal(E.clearPending(g), true);

    const p2 = E.setPending(g, { type: 'ftEvent', key: 'taxaudit', ev: c.FT_EVENTS.taxaudit, amount: 1000 });
    assert.notEqual(p2.pendingId, ref1.pendingId, '同轮新建待办编号不得与刚补号冲突');
    rejectUnchanged(g, () => A.ftEvent(g, 'taxaudit', 1000, ref1), '重放第一笔完整凭据');
    rejectUnchanged(g, () => A.ftEvent(g, 'taxaudit', 1000, ref1.pendingId), '重放第一笔裸旧号');
    rejectUnchanged(g, () => A.ftEvent(g, 'taxaudit', 1000, { pendingId: p2.pendingId, sessionToken: 'stale-tok' }), '旧会话 token');
    assert.equal(g.players[0].cash, 9000);
    assert.equal(g.players[0].stats.forcedCount, 1);

    const ref2 = { pendingId: p2.pendingId, sessionToken: E.sessionToken(g) };
    assert.equal(A.ftEvent(g, 'taxaudit', 1000, ref2).ok, true);
    assert.equal(g.players[0].cash, 8000);
    assert.equal(g.players[0].stats.forcedCount, 2);
    rejectUnchanged(g, () => A.ftEvent(g, 'taxaudit', 1000, ref2), '第二笔连点重放');
  }

  // 2) 嵌套 returnOpportunity 已持有 p_0_(next+1) 时，缺号父节点绝不抢占子节点原号，二次恢复幂等
  {
    const g0 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 100000 });
    const childId = 'p_' + g0.turnNo + '_' + (E.assetMarket(g0).next + 1);
    const m0 = c.DECK_MARKET_202[0];
    g0.pending = {
      type: 'market', p: 0, card: m0,
      returnOpportunity: {
        p: 0, type: 'opportunity202', pendingId: childId, market: m0,
        flow: { view: 'choices', cards: {}, version: 1, decision: null, marketDone: false }
      }
    };
    const r1 = roundTrip(S, g0, true);
    assert.equal(r1.pending.returnOpportunity.pendingId, childId, '子节点原有合法编号必须保留');
    assert(r1.pending.pendingId && r1.pending.pendingId !== childId, '缺号父节点须分配新编号');
    const r2 = roundTrip(S, r1, true);
    assert.equal(r2.pending.pendingId, r1.pending.pendingId);
    assert.equal(r2.pending.returnOpportunity.pendingId, childId);
  }

  // 3) _consumed=true 已付款待办恢复推进不卡死、不重扣；携带 returnPending 正确接续；未付对照仍正常付款
  {
    const gPaid = cleanGame(c, { rule: '202', mode: 'solo', count: 1, cash: 20000 });
    gPaid.players[0].inFT = true;
    E.resolveSpace(gPaid, gPaid.players[0], { space: { t: 'taxaudit' }, deficit: 0 });
    const ev = gPaid.pending;
    assert.equal(A.ftEvent(gPaid, ev.key, ev.amount, { pendingId: ev.pendingId, sessionToken: E.sessionToken(gPaid) }).ok, true);
    assert.equal(gPaid.pending._consumed, true);
    const restored = roundTripTwice(S, gPaid, true);
    assert.equal(restored.pending, null, '已付款待办恢复后自动清理不卡在 ftEvent');
    assert.equal(restored.players[0].cash, 10000);
    assert.equal(restored.players[0].stats.forcedCount, 1);

    // 嵌套 returnPending 保留不清空
    const gChain = cleanGame(c, { rule: '202', mode: 'solo', count: 1, cash: 20000 });
    gChain.players[0].inFT = true;
    E.setPending(gChain, {
      type: 'ftEvent', key: 'taxaudit', ev: c.FT_EVENTS.taxaudit, amount: 1000, _consumed: true,
      returnPending: { type: 'info', p: 0, title: '后续事项', text: '继续' }
    });
    const rChain = roundTrip(S, gChain, true);
    assert.equal(rChain.pending && rChain.pending.type, 'info', '不得误清后续 returnPending');
    assert.equal(rChain.players[0].cash, 20000);

    // 未付对照仍可正常支付
    const gUnpaid = cleanGame(c, { rule: '202', mode: 'solo', count: 1, cash: 20000 });
    gUnpaid.players[0].inFT = true;
    E.resolveSpace(gUnpaid, gUnpaid.players[0], { space: { t: 'taxaudit' }, deficit: 0 });
    const rUnpaid = roundTrip(S, gUnpaid, true);
    assert.equal(rUnpaid.pending.type, 'ftEvent');
    assert.equal(A.ftEvent(rUnpaid, 'taxaudit', 10000, { pendingId: rUnpaid.pending.pendingId, sessionToken: E.sessionToken(rUnpaid) }).ok, true);
    assert.equal(rUnpaid.players[0].cash, 10000);
  }
});

/* ==================== E3 · 跨版本（无 ftLegacyUsed）三参数重放拒付 + 换人/不同金额/缺款补贷 ==================== */
runGroup('E3', '无 ftLegacyUsed 历史存档双次恢复后三参重放拒绝，首笔兼容、不同人/不同额及新凭据合法一次', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;

  // 1) 构造模拟 e18ebee / 17c0708 编码器产出：首笔已扣（forcedCount=1），第二笔待办，且存档中无 ftLegacyUsed
  {
    const g0 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 10000 });
    g0.players[0].inFT = true;
    E.setPending(g0, { type: 'ftEvent', key: 'taxaudit', ev: c.FT_EVENTS.taxaudit, amount: 1000 });
    assert.equal(A.ftEvent(g0, 'taxaudit', 1000).ok, true, '确实首次的同会话三参兼容调用保留');
    assert.equal(E.clearPending(g0), true);
    E.setPending(g0, { type: 'ftEvent', key: 'taxaudit', ev: c.FT_EVENTS.taxaudit, amount: 1000 });
    const raw = JSON.parse(save(S, g0, true));
    delete raw.g.ftLegacyUsed; // 模拟 e18ebee / 17c0708 历史存档无此字段
    const rawText = JSON.stringify(raw);

    const gA = roundTrip(S, restore(S, rawText), true);
    const gB = restore(S, rawText);
    assert.notEqual(E.sessionToken(gA), E.sessionToken(gB), '同文本独立恢复两份运行时许可互不通用');

    rejectUnchanged(gA, () => A.ftEvent(gA, 'taxaudit', 1000), '缺 ftLegacyUsed 的跨恢复三参调用');
    rejectUnchanged(gA, () => A.ftEvent(gA, 'taxaudit', 1000, gA.pending.pendingId), '跨恢复裸旧号');
    rejectUnchanged(gA, () => A.ftEvent(gA, 'taxaudit', 1000, { pendingId: gA.pending.pendingId, sessionToken: E.sessionToken(gB) }), '跨副本 sessionToken');

    const freshRef = { pendingId: gA.pending.pendingId, sessionToken: E.sessionToken(gA) };
    assert.equal(A.ftEvent(gA, 'taxaudit', 1000, freshRef).ok, true);
    assert.equal(gA.players[0].cash, 8000);
    assert.equal(gA.players[0].stats.forcedCount, 2);
    rejectUnchanged(gA, () => A.ftEvent(gA, 'taxaudit', 1000, freshRef), '第二笔重放拒绝');
  }

  // 2) 换人（乙）与不同金额（离婚）不受甲同名事件影响
  {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 20000 });
    g.players[0].inFT = true; g.players[1].inFT = true;
    E.setPending(g, { type: 'ftEvent', key: 'taxaudit', ev: c.FT_EVENTS.taxaudit, amount: 1000 });
    assert.equal(A.ftEvent(g, 'taxaudit', 1000).ok, true);
    E.clearPending(g);
    g.cur = 1;
    E.setPending(g, { type: 'ftEvent', key: 'taxaudit', ev: c.FT_EVENTS.taxaudit, amount: 1000 });
    assert.equal(A.ftEvent(g, 'taxaudit', 1000).ok, true, '换人首次三参兼容不受甲屏蔽');
    E.clearPending(g);
    g.cur = 0;
    E.setPending(g, { type: 'ftEvent', key: 'divorce', ev: c.FT_EVENTS.divorce, amount: 5000 });
    assert.equal(A.ftEvent(g, 'divorce', 5000).ok, true, '同人不同金额/类型不受屏蔽');
  }
});

/* ==================== G2 · 重复持仓号恢复分离与独立锁定报价防省略/替换 propertyId ==================== */
runGroup('G2', '两套 CF1 重复 holdingId 恢复分离并准确卖第二套(¥1,022,000)/第一套(¥1,032,000)，省略/替换 propertyId 全拒', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  const m27 = c.DECK_MARKET_202.find(x => x.id === 'm27');

  function buyTwoCF1(g) {
    for (let i = 0; i < 2; i++) {
      g.decks.cashflow.draw.push(cf1);
      E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
      const d = A.chooseDeck(g, 'cashflow');
      assert.equal(A.buyDeal(g, d.card).ok, true);
      E.clearPending(g);
    }
    return g.players[0].assets.realEstate;
  }

  // 1) 两套 CF1（融资 ¥903,000 / ¥913,000），测试原持仓号、缺号、重复 holding-5，卖第二套得 ¥1,022,000 与反向卖第一套得 ¥1,032,000
  for (const variant of ['normal', 'missing', 'duplicate']) {
    for (const targetIdx of [1, 0]) {
      let g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 2000000 });
      const hs = buyTwoCF1(g);
      hs[1].projectDebt = 913000;
      const pId0 = hs[0].propertyId, pId1 = hs[1].propertyId;
      assert.notEqual(pId0, pId1);
      if (variant === 'missing') { delete hs[0].holdingId; delete hs[1].holdingId; }
      if (variant === 'duplicate') { hs[0].holdingId = 'holding-5'; hs[1].holdingId = 'holding-5'; }
      g = roundTripTwice(S, g, false);
      const p = g.players[0];
      assert.notEqual(p.assets.realEstate[0].holdingId, p.assets.realEstate[1].holdingId, `${variant} 恢复后持仓号必须唯一`);
      assert.equal(p.assets.realEstate[0].propertyId, pId0);
      assert.equal(p.assets.realEstate[1].propertyId, pId1);

      E.setPending(g, { type: 'market', card: m27 });
      const imp = A.marketImpact(g, m27);
      const opts = imp.options.filter(o => o.pid === 0);
      assert.equal(opts.length, 2);
      assert.notEqual(opts[0].id, opts[1].id);
      const cash0 = p.cash;
      const r = A.marketSell(g, opts[targetIdx]);
      assert.equal(r.ok, true);
      const expectedInc = targetIdx === 1 ? 1022000 : 1032000;
      const expectedKept = targetIdx === 1 ? pId0 : pId1;
      assert.equal(p.cash - cash0, expectedInc, `${variant} target=${targetIdx} 到账金额`);
      assert.deepEqual(Array.from(p.assets.realEstate, h => h.propertyId), [expectedKept]);
      rejectUnchanged(g, () => A.marketSell(g, opts[targetIdx]), `${variant} 重放已售项`);
    }
  }

  // 2) 未经恢复的运行时重复 holdingId 直调安全拒绝
  {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 2000000 });
    const hs = buyTwoCF1(g);
    E.setPending(g, { type: 'market', card: m27 });
    const opts = A.marketImpact(g, m27).options.filter(o => o.pid === 0);
    hs[1].holdingId = hs[0].holdingId;
    rejectUnchanged(g, () => A.marketSell(g, opts[0]), '运行时重复 holdingId 禁止盲卖第一套');
  }

  // 3) 两套同价同融资 CF1：省略 propertyId、替换 propertyId、改 assetId 均拒绝，合法第二份仍可成交
  {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 2000000 });
    buyTwoCF1(g);
    E.setPending(g, { type: 'market', card: m27 });
    const opts = A.marketImpact(g, m27).options.filter(o => o.pid === 0);
    const reqOmit = { ...opts[0], assetId: opts[1].assetId }; delete reqOmit.propertyId;
    const reqReplace = { ...opts[0], assetId: opts[1].assetId, propertyId: opts[1].propertyId };
    const reqOmitSame = { ...opts[0] }; delete reqOmitSame.propertyId;
    rejectUnchanged(g, () => A.marketSell(g, reqOmit), 'G2 换 assetId 并删 propertyId');
    rejectUnchanged(g, () => A.marketSell(g, reqReplace), 'G2 换 assetId 与 propertyId 但沿用第一份报价 id');
    rejectUnchanged(g, () => A.marketSell(g, reqOmitSame), 'G2 删除原报价 propertyId');
    // 合法第二份仍可正常成交一次
    const cash0 = g.players[0].cash;
    assert.equal(A.marketSell(g, opts[1]).ok, true);
    assert.equal(g.players[0].cash - cash0, 1032000);
    assert.deepEqual(Array.from(g.players[0].assets.realEstate, h => h.propertyId), [opts[0].propertyId]);
  }
});

/* ==================== A2 · 估值与实际出售统一整元守恒（20 组 + 2–6 人 + 逆序 + 挂牌 + 含费） ==================== */
runGroup('A2', 'CF1/CF2/CF3/CF8 × 5 档（20 组）及 2–6 人、逆序、先卖后恢复、含费与负回款全部整元守恒', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const mapM = { cf1: 'm27', cf2: 'm28', cf3: 'm24', cf8: 'm26' };

  // 1) 四套房 × 100000..100004 共 20 组，正序与逆序均差额 0
  for (const [cardId, mId] of Object.entries(mapM)) {
    const cf = c.DECK_CASHFLOW.find(x => x.id === cardId);
    const mc = c.DECK_MARKET_202.find(x => x.id === mId);
    for (let amt = 100000; amt <= 100004; amt++) {
      for (const reverse of [false, true]) {
        const g = cleanGame(c, { rule: '202', mode: 'age', count: 3, cash: 3000000 });
        g.decks.cashflow.draw.push(cf);
        E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
        assert.equal(A.buyDealJoint(g, A.chooseDeck(g, 'cashflow').card, [{ id: 1, amt }, { id: 2, amt }]).ok, true);
        E.clearPending(g);
        E.setPending(g, { type: 'market', card: mc });
        const os = A.marketImpact(g, mc).options;
        const vals = g.players.map(p => E.propertyValue(g, p.assets.realEstate[0]));
        assert.equal(vals.reduce((s, v) => s + v, 0), mc.price, `${cardId} ${amt} 估值守恒`);
        const order = reverse ? [...os].reverse() : os;
        let gross = 0;
        for (const o of order) {
          assert.equal(o.price, vals[o.pid], `${cardId} ${amt} reverse=${reverse} 报价与估值一致`);
          assert.equal(A.marketSell(g, o).ok, true);
          gross += o.price;
        }
        assert.equal(gross, mc.price, `${cardId} ${amt} reverse=${reverse} 实售毛价合计精确守恒`);
      }
    }
  }

  // 2) CF2 三人 573,998 / 100,001 / 100,001 + 先卖第一份再两次恢复 + 手续费 1%
  {
    let g = cleanGame(c, { rule: '202', mode: 'age', count: 3, cash: 3000000 });
    const cf2 = c.DECK_CASHFLOW.find(x => x.id === 'cf2');
    const m28 = c.DECK_MARKET_202.find(x => x.id === 'm28');
    E.assetMarket(g).feeRate = 0.01;
    g.decks.cashflow.draw.push(cf2);
    E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
    assert.equal(A.buyDealJoint(g, A.chooseDeck(g, 'cashflow').card, [{ id: 1, amt: 100001 }, { id: 2, amt: 100001 }]).ok, true);
    E.clearPending(g);
    E.setPending(g, { type: 'market', card: m28 });
    const os1 = A.marketImpact(g, m28).options;
    assert.deepEqual(Array.from(os1, o => o.price), [2072770, 361115, 361115]);
    assert.equal(A.marketSell(g, os1[0]).ok, true);
    // 恢复两次后剩余两人重新获取报价仍保持精确 361,115 与 361,115
    g = roundTripTwice(S, g, true);
    const os2 = A.marketOptions(g, m28, g.pending.impact);
    assert.deepEqual(Array.from(os2, o => o.price), [361115, 361115]);
    for (const o of os2) {
      assert.equal(o.fee, Math.round(o.price * 0.01));
      assert.equal(o.proceeds, o.price - o.debt - o.fee);
      assert.equal(A.marketSell(g, o).ok, true);
    }
  }

  // 3) 2–6 人含 ¥1 出资、退出者不转嫁份额与负回款缺现金拒绝
  for (const splits of [[386999, 1], [100000, 100000, 100000, 87000], [77400, 77400, 77400, 77400, 77399, 1]]) {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: splits.length, cash: 2000000 });
    const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
    const m27 = c.DECK_MARKET_202.find(x => x.id === 'm27');
    g.decks.cashflow.draw.push(cf1);
    E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
    const parts = splits.slice(1).map((amt, i) => ({ id: i + 1, amt }));
    assert.equal(A.buyDealJoint(g, A.chooseDeck(g, 'cashflow').card, parts).ok, true);
    E.clearPending(g);
    E.setPending(g, { type: 'market', card: m27 });
    const os = A.marketImpact(g, m27).options;
    assert.equal(os.reduce((s, o) => s + o.price, 0), 1935000);
  }
  // 负回款：现金不足拒绝出售且状态不变
  {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
    const m27 = c.DECK_MARKET_202.find(x => x.id === 'm27');
    g.decks.cashflow.draw.push(cf1);
    E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
    assert.equal(A.buyDeal(g, A.chooseDeck(g, 'cashflow').card).ok, true);
    E.clearPending(g);
    g.players[0].assets.realEstate[0].projectDebt = 2000000; // 负权益 -65,000
    g.players[0].cash = 1000;
    E.setPending(g, { type: 'market', card: m27 });
    const opt = A.marketImpact(g, m27).options[0];
    assert.equal(opt.proceeds, -65000);
    rejectUnchanged(g, () => A.marketSell(g, opt), '负回款现金不足');
  }
});

/* ==================== A3 · 保护认输残留旧档真实降租 + 极小份额可核实重建与证据不足提示 ==================== */
runGroup('A3', '旧档认输者残留租金绝不覆盖已发生 M29 降租；¥1/¥386,999 可核实行情链重建 ¥4,300→¥3,440，证据不足清晰标明不虚构', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  const m29 = c.DECK_MARKET_202.find(x => x.id === 'm29');

  // 1) 构造旧档：甲(¥287k) + 乙(¥100k) 合购 CF1，甲认输后执行过 M29（实体整租 ¥4,300，甲残留 ¥3,986，乙有效 ¥1,111）
  {
    const g0 = cleanGame(c, { rule: '202', mode: 'age', count: 3, cash: 1000000 });
    const pid = 'property-stale-r6';
    const h0 = { nm: cf1.nm + '（共有）', dp: 287000, cost: 956667, projectDebt: 669667, financingRate: 0.0041, rent: 3986, cf: 1240, share: 287000 / 387000, joint: true, propertyId: pid, holdingId: 'h-stale-0', capital: false, tier: 'res', opProfile: 'housing', buyRound: 1, heldYears: 0 };
    const h1 = { nm: cf1.nm + '（共有）', dp: 100000, cost: 333333, projectDebt: 233333, financingRate: 0.0041, rent: 1111, cf: 154, share: 100000 / 387000, joint: true, propertyId: pid, holdingId: 'h-stale-1', capital: false, tier: 'res', opProfile: 'housing', buyRound: 1, heldYears: 0 };
    g0.players[0].out = true; g0.players[0].outReason = '主动认输';
    g0.players[0].assets.realEstate.push(h0);
    g0.players[1].assets.realEstate.push(h1);
    g0.market.realEstate = 0.84;
    E.assetMarket(g0).properties[pid] = {
      id: pid, nm: cf1.nm, referencePrice: 1290000, referenceIndex: 1, referenceRevision: 2,
      rent: 4300, downRate: 0.3, capital: false, createdAge: 20,
      history: [
        { type: '买入', propertyId: pid, holdingId: 'h-stale-0', player: 0, round: 1, age: 20, share: h0.share, cost: h0.cost, debt: h0.projectDebt, fee: 0 },
        { type: '买入', propertyId: pid, holdingId: 'h-stale-1', player: 1, round: 1, age: 20, share: h1.share, cost: h1.cost, debt: h1.projectDebt, fee: 0 }
      ]
    };
    const g = roundTripTwice(S, g0, false);
    const prop = E.assetMarket(g).properties[pid];
    Object.assign(g0.assetMarket.properties[pid], {wholeCost:1290000, legacyJointRepaired:true, rent:5097});
    const repaired = roundTripTwice(S,g0);
    assert.equal(repaired.assetMarket.properties[pid].rent, 4300);
    assert.equal(repaired.players[0].assets.realEstate[0].rent, 3986);
    assert.equal(prop.rent, 4300, '恢复后整套租金必须保持 ¥4,300，绝不合成 ¥5,097');
    assert.equal(g.players[1].assets.realEstate[0].rent, 1111, '乙当前有效租金保持 ¥1,111');
    assert.equal(g.players[0].assets.realEstate[0].rent, 3986, '出局甲历史快照保留');

    E.setPending(g, { type: 'market', card: m29 });
    A.marketImpact(g, m29);
    assert.equal(prop.rent, 3440, '再遇一次 M29 整套租金降至 ¥3,440');
    assert.equal(g.players[1].assets.realEstate[0].rent, 889, '乙月租降至 ¥889，不吞并甲份额');
  }

  // 2) ¥1 / ¥386,999 旧档已遭一次 M29（market.realEstate=0.84、原实体整租错误为 0）：可核实卡片+行情链重建 ¥4,300 → 再降 ¥3,440
  {
    const g0 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    const pid = 'property-zero-verifiable';
    const h0 = { nm: cf1.nm + '（共有）', dp: 1, cost: 3, projectDebt: 2, financingRate: 0.0041, rent: 0, cf: 0, share: 1 / 387000, joint: true, propertyId: pid, holdingId: 'hz-0', capital: false, tier: 'res', opProfile: 'housing', buyRound: 1, heldYears: 0 };
    const h1 = { nm: cf1.nm + '（共有）', dp: 386999, cost: 1289997, projectDebt: 902998, financingRate: 0.0041, rent: 0, cf: -3702, share: 386999 / 387000, joint: true, propertyId: pid, holdingId: 'hz-1', capital: false, tier: 'res', opProfile: 'housing', buyRound: 1, heldYears: 0 };
    g0.players[0].assets.realEstate.push(h0); g0.players[1].assets.realEstate.push(h1);
    g0.market.realEstate = 0.84;
    E.assetMarket(g0).properties[pid] = {
      id: pid, nm: cf1.nm, referencePrice: 1161000, referenceIndex: 1, referenceRevision: 2,
      rent: 0, downRate: 0.3, capital: false, createdAge: 20,
      history: [
        { type: '买入', propertyId: pid, holdingId: 'hz-0', player: 0, round: 1, age: 20, share: h0.share, cost: h0.cost, debt: h0.projectDebt, fee: 0 },
        { type: '买入', propertyId: pid, holdingId: 'hz-1', player: 1, round: 1, age: 20, share: h1.share, cost: h1.cost, debt: h1.projectDebt, fee: 0 }
      ]
    };
    const g1 = roundTrip(S, g0, false);
    const logCount1 = g1.log.length;
    const g = roundTrip(S, g1, false);
    assert.equal(g.log.length, logCount1, '二次恢复不重复记账');
    const prop = E.assetMarket(g).properties[pid];
    assert.equal(prop.referencePrice, 1290000);
    assert.equal(prop.rent, 4300, '可核实一次 M29 应重建为 ¥4,300');
    assert.equal(g.players[0].assets.realEstate[0].cf + g.players[1].assets.realEstate[0].cf, 598);
    E.setPending(g, { type: 'market', card: m29 });
    A.marketImpact(g, m29);
    assert.equal(prop.rent, 3440);
  }

  // 3) 证据不足（无法核实行情链，如未知指数 0.77）：绝不擅自恢复为 ¥5,375，保留 ¥0 并在日志与 repairStatus 清晰标明且二次恢复不重复记账
  {
    const g0 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    const pid = 'property-zero-uncertain';
    const h0 = { nm: cf1.nm + '（共有）', dp: 1, cost: 3, projectDebt: 2, financingRate: 0.0041, rent: 0, cf: 0, share: 1 / 387000, joint: true, propertyId: pid, holdingId: 'hu-0', capital: false, tier: 'res', opProfile: 'housing', buyRound: 1, heldYears: 0 };
    const h1 = { nm: cf1.nm + '（共有）', dp: 386999, cost: 1289997, projectDebt: 902998, financingRate: 0.0041, rent: 0, cf: -3702, share: 386999 / 387000, joint: true, propertyId: pid, holdingId: 'hu-1', capital: false, tier: 'res', opProfile: 'housing', buyRound: 1, heldYears: 0 };
    g0.players[0].assets.realEstate.push(h0); g0.players[1].assets.realEstate.push(h1);
    g0.market.realEstate = 0.77; // 不可核实的混合变动
    E.assetMarket(g0).properties[pid] = {
      id: pid, nm: cf1.nm, referencePrice: 1161000, referenceIndex: 1, referenceRevision: 2,
      rent: 0, downRate: 0.3, capital: false, createdAge: 20,
      history: [
        { type: '买入', propertyId: pid, holdingId: 'hu-0', player: 0, round: 1, age: 20, share: h0.share, cost: h0.cost, debt: h0.projectDebt, fee: 0 },
        { type: '买入', propertyId: pid, holdingId: 'hu-1', player: 1, round: 1, age: 20, share: h1.share, cost: h1.cost, debt: h1.projectDebt, fee: 0 }
      ]
    };
    const g1 = roundTrip(S, g0, false);
    const prop1 = E.assetMarket(g1).properties[pid];
    assert.equal(prop1.rent, 0, '证据不足时绝不可恢复为 ¥5,375');
    assert(prop1.legacyRentUncertain && prop1.legacyRentUncertain.adoptedRent === 0);
    assert(S.repairStatus(g1).some(s => s.includes('租金待核对') && s.includes('¥0')));
    assert(g1.log.some(x => x.text.includes('证据不足') && x.text.includes('¥0')));
    const logCount1 = g1.log.length;
    const g2 = roundTrip(S, g1, false);
    assert.equal(g2.log.length, logCount1, '证据不足提示二次恢复不得重复记账');
  }
});

/* ==================== C4 & D3 · 不可变原卡 + 独立条款快照防改价 ==================== */
runGroup('C4', 'CG3 不可原地改价且复制篡改/换卡/余额差¥1 全拒；原价 100 股 + ¥1,000 精确扣 ¥2,300，M12/M09/M36 双顺序全通', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const deckOrig = JSON.stringify(c.DECK_CAPGAIN);

  // 1) 原地改价无效 + 复制篡改拒绝 + 余额差 ¥1 拒绝 + 余额刚好 ¥2,300 合法成交一次
  {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    const cg3 = c.DECK_CAPGAIN.find(x => x.id === 'cg3');
    g.decks.capgain.draw.push(cg3);
    E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
    const card = A.chooseDeck(g, 'capgain').card;
    assert.equal(card.price, 13);
    assert.equal(Reflect.set(card, 'price', 1), false, '抽出的原卡对象必须不可写');
    assert.equal(card.price, 13);
    rejectUnchanged(g, () => A.sellOpportunity(g, { ...card, price: 1 }, 1, 1000), '复制改价 ¥1');
    rejectUnchanged(g, () => A.sellOpportunity(g, { ...card, min: 1 }, 1, 1000), '复制改最小股数');
    rejectUnchanged(g, () => A.sellOpportunity(g, { ...card, symbol: '588000' }, 1, 1000), '复制换标的');
    g.players[1].cash = 2299;
    rejectUnchanged(g, () => A.sellOpportunity(g, card, 1, 1000), '余额差 ¥1（¥2,299 < ¥2,300）');
    g.players[1].cash = 2300;
    assert.equal(A.sellOpportunity(g, card, 1, 1000).ok, true, '余额刚好 ¥2,300 合法成交');
    assert.equal(g.players[1].cash, 0);
    assert.equal(g.players[0].cash, 1001000);
    assert.equal(g.players[1].assets.stocks[0].shares, 100);
    assert.equal(g.players[1].assets.stocks[0].cost, 13);
    rejectUnchanged(g, () => A.sellOpportunity(g, card, 1, 1000), '成交后重放拒绝');
  }

  // 2) 恢复后原卡依然冻结不可写，M12(¥75)/M09(¥17)/M36(¥13) 双顺序有效价全部畅通
  for (const [mId, px] of [['m12', 75], ['m09', 17], ['m36', 13]]) {
    for (const marketFirst of [false, true]) {
      let g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 100000 });
      const cg3 = c.DECK_CAPGAIN.find(x => x.id === 'cg3');
      const mc = c.DECK_MARKET_202.find(x => x.id === mId);
      g.decks.capgain.draw.push(cg3);
      const P = E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'], market: mc });
      A.opportunityState(g);
      if (marketFirst) {
        const Pm = E.setPending(g, { type: 'market', card: mc, returnOpportunity: P });
        Pm.impact = A.marketImpact(g, mc);
        P.flow.marketDone = true; g.pending = P;
      }
      A.chooseDeck(g, 'capgain');
      g = roundTrip(S, g, true);
      assert.equal(Reflect.set(g.pending.deal, 'price', 1), false, '恢复后的待办原卡同样冻结不可写');
      if (!marketFirst) {
        const Pm = E.setPending(g, { type: 'market', card: mc, returnOpportunity: g.pending });
        Pm.impact = A.marketImpact(g, mc);
        g.pending = Pm.returnOpportunity;
      }
      const need = 100 * px + 1000;
      g.players[1].cash = need - 1;
      rejectUnchanged(g, () => A.sellOpportunity(g, E.priceDeal(g, g.pending.deal), 1, 1000), `${mId} 差 ¥1`);
      g.players[1].cash = need;
      assert.equal(A.sellOpportunity(g, E.priceDeal(g, g.pending.deal), 1, 1000).ok, true);
      assert.equal(g.players[1].cash, 0);
      assert.equal(g.players[1].assets.stocks[0].cost, px);
    }
  }
  assert.equal(JSON.stringify(c.DECK_CAPGAIN), deckOrig, '全局牌库零污染');
});

runGroup('D3', 'CF1 不可原地改首付/租金/总价，复制篡改与已放弃全拒；合法合购精确 ¥713k/¥900k 且融资和 ¥903k', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const deckOrig = JSON.stringify(c.DECK_CASHFLOW);
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');

  let g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
  g.decks.cashflow.draw.push(cf1);
  E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
  const card = A.chooseDeck(g, 'cashflow').card;
  assert.equal(card.dp, 387000);
  assert.equal(Reflect.set(card, 'dp', 100001), false, 'CF1 原卡首付不可改写');
  assert.equal(Reflect.set(card, 'rent', 99999), false, 'CF1 原卡租金不可改写');
  assert.equal(Reflect.set(card, 'cost', 100001), false, 'CF1 原卡总价不可改写');
  assert.equal(card.dp, 387000);

  rejectUnchanged(g, () => A.buyDealJoint(g, { ...card, dp: 100001 }, [{ id: 1, amt: 100000 }]), '复制改首付');
  rejectUnchanged(g, () => A.buyDealJoint(g, { ...card, cost: 500000 }, [{ id: 1, amt: 100000 }]), '复制改总价');
  rejectUnchanged(g, () => A.buyDealJoint(g, { ...card, rent: 99999 }, [{ id: 1, amt: 100000 }]), '复制改租金');

  assert.equal(A.buyDealJoint(g, card, [{ id: 1, amt: 100000 }]).ok, true);
  assert.deepEqual(Array.from(g.players, p => p.cash), [713000, 900000]);
  assert.equal(E.projectDebt(g.players[0].assets.realEstate[0]) + E.projectDebt(g.players[1].assets.realEstate[0]), 903000);
  assert.deepEqual(Array.from(g.players, p => p.assets.realEstate.length), [1, 1]);
  rejectUnchanged(g, () => A.buyDealJoint(g, card, [{ id: 1, amt: 100000 }]), '合购后连点重放');

  // 已放弃状态拒绝合购
  const gSkip = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
  gSkip.decks.cashflow.draw.push(cf1);
  E.setPending(gSkip, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
  const c2 = A.chooseDeck(gSkip, 'cashflow').card;
  A.decideOpportunity(gSkip, 'skipped');
  rejectUnchanged(gSkip, () => A.buyDealJoint(gSkip, c2, [{ id: 1, amt: 100000 }]), '已放弃后合购');
  assert.equal(JSON.stringify(c.DECK_CASHFLOW), deckOrig, '全局现金流牌库零污染');
});

/* ==================== F1 & F2 · 全 7 类残缺/已执行/已用行情预览纯只读与合法成交 ==================== */
runGroup('F1', 'market 与 opportunity202 全 7 类 impact 状态（含 {applied:true}/{used:{0:1}}）双恢复覆盖校验', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');

  const states = [
    { name: 'missing', init: undefined, expectCount: 1, canSellPre: false },
    { name: 'empty', init: {}, expectCount: 1, canSellPre: false },
    { name: 'forced-only', init: { forced: [] }, expectCount: 1, canSellPre: false },
    { name: 'applied-only', init: { applied: true }, expectCount: 1, canSellPre: false },
    { name: 'used-only', init: { used: { 0: 1 } }, expectCount: 0, canSellPre: false },
    { name: 'full-unsold', init: 'REAL_UNSOLD', expectCount: 1, canSellPre: true },
    { name: 'full-used', init: 'REAL_USED', expectCount: 0, canSellPre: false }
  ];

  for (const kind of ['market', 'opportunity202']) {
    for (const st of states) {
      for (const preId of [false, true]) {
        let g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
        const biz = { nm: '汽车经销店', cost: 258000, cf: 2150 };
        if (preId) E.holdingId(g, biz);
        g.players[0].assets.business.push(biz);
        const node = kind === 'market' ? { type: 'market', card: m36 } : { type: 'opportunity202', market: m36, choices: ['capgain', 'cashflow'] };
        E.setPending(g, node);
        if (kind === 'opportunity202') A.opportunityState(g);

        if (st.init === 'REAL_UNSOLD' || st.init === 'REAL_USED') {
          const imp = A.marketImpact(g, m36);
          if (st.init === 'REAL_USED') {
            assert.equal(A.marketSell(g, imp.options[0]).ok, true);
            g.players[0].assets.business.push({ nm: '第二家店', cost: 258000, cf: 2150 });
          }
        } else if (st.init !== undefined) {
          g.pending.impact = JSON.parse(JSON.stringify(st.init));
        }

        g = roundTripTwice(S, g, true);
        const before = snap(g);
        const next0 = E.assetMarket(g).next;
        const keys0 = g.pending.impact ? Object.keys(g.pending.impact) : null;

        const opts1 = A.marketOptions(g, m36);
        const chk1 = A.canCompleteMarket(g, g.pending);
        const opts2 = A.marketOptions(g, m36);
        assert.equal(snap(g), before, `F1(${kind}/${st.name}/preId=${preId}) 预览与 canCompleteMarket 逐字节零写入`);
        assert.equal(E.assetMarket(g).next, next0, `F1(${kind}/${st.name}) next 不得递增`);
        assert.deepEqual(g.pending.impact ? Object.keys(g.pending.impact) : null, keys0, `F1(${kind}/${st.name}) impact 键集合不变`);
        assert.equal(opts1.length, st.expectCount, `F1(${kind}/${st.name}) 选项数=${st.expectCount}`);
        assert.equal(opts2.length, st.expectCount);
        assert.equal(chk1.ok, true);

        if (!st.canSellPre && opts1.length > 0) {
          rejectUnchanged(g, () => A.marketSell(g, opts1[0]), `F1(${kind}/${st.name}) 未正式执行预览不可卖`);
        }
      }
    }
  }
});

runGroup('F2', '残缺行情正式执行后不重置已用额度，未售可入账 ¥567,600 一次；保留 M12/M29 双待办对照', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');
  const m12 = c.DECK_MARKET_202.find(x => x.id === 'm12');
  const m29 = c.DECK_MARKET_202.find(x => x.id === 'm29');

  // 1) {applied:true} 经正式 marketImpact 补齐 id 后可卖出一次收入 ¥567,600；{used:{0:1}} 正式执行后仍保留名额已用（0 选项）
  for (const kind of ['market', 'opportunity202']) {
    let g1 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    g1.players[0].assets.business.push({ nm: '汽车经销店', cost: 258000, cf: 2150 });
    E.setPending(g1, kind === 'market' ? { type: 'market', card: m36, impact: { applied: true } } : { type: 'opportunity202', market: m36, choices: ['capgain', 'cashflow'], impact: { applied: true } });
    if (kind === 'opportunity202') A.opportunityState(g1);
    g1 = roundTripTwice(S, g1, true);
    const imp1 = A.marketImpact(g1, m36);
    assert.equal(imp1.options.length, 1);
    assert.equal(A.marketSell(g1, imp1.options[0]).ok, true);
    assert.equal(g1.players[0].cash, 1567600);
    rejectUnchanged(g1, () => A.marketSell(g1, imp1.options[0]), 'F2 售出后连点');

    let g2 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    g2.players[0].assets.business.push({ nm: '汽车经销店', cost: 258000, cf: 2150 });
    E.setPending(g2, kind === 'market' ? { type: 'market', card: m36, impact: { used: { 0: 1 } } } : { type: 'opportunity202', market: m36, choices: ['capgain', 'cashflow'], impact: { used: { 0: 1 } } });
    if (kind === 'opportunity202') A.opportunityState(g2);
    g2 = roundTripTwice(S, g2, true);
    const imp2 = A.marketImpact(g2, m36);
    assert.equal(imp2.used[0], 1, '已用额度绝不能被重置');
    assert.equal(imp2.options.length, 0);
  }

  // 2) M12 强平 + M29 降租在 market 与 opportunity202 两种待办均纯只读预览且正式执行不重扣
  for (const kind of ['market', 'opportunity202']) {
    const gM12 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000 });
    gM12.players[0].shorts.push({ symbol: m12.symbol, shares: 1000, price: 20 });
    E.setPending(gM12, kind === 'market' ? { type: 'market', card: m12 } : { type: 'opportunity202', market: m12, choices: ['capgain', 'cashflow'] });
    if (kind === 'opportunity202') A.opportunityState(gM12);
    const pre = snap(gM12);
    A.marketOptions(gM12, m12);
    assert.equal(snap(gM12), pre, `M12(${kind}) 预览不触发强平也不改写状态`);
    assert.equal(A.canCompleteMarket(gM12, gM12.pending).ok, false, `M12(${kind}) 未执行强平前不得完成`);
    A.marketImpact(gM12, m12);
    assert.equal(gM12.pendingDebts[0].amount, 54000);
    A.marketImpact(gM12, m12); // 二次不重扣
    assert.equal(gM12.pendingDebts.length, 1);

    const gM29 = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 1000000 });
    const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
    gM29.decks.cashflow.draw.push(cf1);
    E.setPending(gM29, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
    assert.equal(A.buyDeal(gM29, A.chooseDeck(gM29, 'cashflow').card).ok, true);
    E.clearPending(gM29);
    E.setPending(gM29, kind === 'market' ? { type: 'market', card: m29 } : { type: 'opportunity202', market: m29, choices: ['capgain', 'cashflow'] });
    if (kind === 'opportunity202') A.opportunityState(gM29);
    const pre29 = snap(gM29);
    A.marketOptions(gM29, m29);
    assert.equal(snap(gM29), pre29, `M29(${kind}) 预览不降租`);
    A.marketImpact(gM29, m29);
    assert.equal(gM29.players[0].assets.realEstate[0].rent, 4300);
    A.marketImpact(gM29, m29);
    assert.equal(gM29.players[0].assets.realEstate[0].rent, 4300, `M29(${kind}) 重复调用不二次降租`);
  }
});

/* ==================== I2 · 主动认输全流程统一口径（含旧里程碑兼容、单人/并列/全员出局/无限局） ==================== */
runGroup('I2', '主动认输全流程统一「不计入有效名次」，无旧文案矛盾，覆盖历史里程碑、单人、并列、全员出局与无限局', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState, Su = c.UiSummary;

  // 1) 双人真实认输：里程碑、复盘 HTML、Markdown、JSON 全口径一致
  {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 500000 });
    assert.equal(E.surrender(g, g.players[0]).ok, true);
    assert.equal(g.players[0].out, true);
    assert.equal(g.players[0].outReason, '主动认输');
    const js = JSON.parse(Su.exportJSON(g));
    assert.equal(js.players[0].rank.position, null);
    assert.equal(js.players[0].rank.eligible, false);
    assert.equal(js.players[0].rank.of, 1);
    assert.equal(js.players[0].rank.bookNetWorth, 500000);
    const md = Su.exportMarkdown(g);
    const html0 = Su.reportHTML(g, 0);
    assert(md.includes('不计入有效名次'), 'Markdown 必须明确写不计入有效名次');
    assert(html0.includes('不计入有效名次'), '复盘 HTML 必须明确写不计入有效名次');
    assert(!/按净资产计入排名|第 null 名/.test(md + html0), 'Markdown/HTML 绝不能出现旧文案或第 null 名');
    const gR = roundTripTwice(S, g, false);
    assert.equal(JSON.parse(Su.exportJSON(gR)).players[0].rank.position, null);
  }

  // 2) 历史存档旧里程碑包含「按净资产计入排名」时，渲染自动标明历史旧版口径，不篡改已结束局胜者
  {
    const g = cleanGame(c, { rule: '101', mode: 'age', count: 2, cash: 500000 });
    g.players[0].out = true; g.players[0].outReason = '主动认输';
    g.players[0].milestones.push({ round: 3, age: 23, kind: 'bad', text: '第 3 轮主动认输退出本局（资产与负债完整保留，按净资产计入排名）' });
    g.over = true; g.winner = 1;
    const md = Su.exportMarkdown(g);
    assert(!md.includes('按净资产计入排名'), '旧里程碑展示不得输出与现行规则冲突的原文');
    assert(md.includes('历史旧版口径'));
    assert.equal(g.winner, 1, '绝不篡改已结束局的胜者');
  }

  // 3) 单人认输评级 + 无限模式认输 + 全员认输
  {
    const gSolo = cleanGame(c, { rule: '101', mode: 'solo', count: 1, cash: 300000 });
    assert.equal(E.surrender(gSolo, gSolo.players[0]).ok, true);
    assert.equal(gSolo.over, true);
    const mdSolo = Su.exportMarkdown(gSolo);
    assert(!/按净资产计入排名|第 null 名/.test(mdSolo));

    const gEndless = cleanGame(c, { rule: '202', mode: 'endless', count: 2, cash: 300000 });
    assert.equal(E.surrender(gEndless, gEndless.players[0]).ok, true);
    assert.equal(gEndless.over, true);
    assert.equal(gEndless.winner, 1);
    assert.equal(JSON.parse(Su.exportJSON(gEndless)).players[0].rank.position, null);
  }
});

/* ==================== J1 · 共享 verifyConsistency 按表头逐列 + 事件标签绑定校验 + 7 类改错检出 ==================== */
runGroup('Hotfix', '跨年旧租与间接迁移、挂牌买回、交易条款、只读报价和嵌套欠款', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  function draw(g, id = 'cf1') {
    const deck = id.startsWith('cf') ? 'cashflow' : 'capgain';
    g.decks[deck].draw.push(c['DECK_' + deck.toUpperCase()].find(x => x.id === id));
    E.setPending(g, {type:'opportunity202', choices:['capgain','cashflow']});
    return A.chooseDeck(g, deck).card;
  }
  function market(g, id) {
    const card = c.DECK_MARKET_202.find(x => x.id === id);
    E.setPending(g, {type:'market', card});
    return A.marketImpact(g, card);
  }
  for (const amt of [386999, 386000]) {
    const g = cleanGame(c, {count:3});
    assert(A.buyDealJoint(g, draw(g), [{id:1, amt}]).ok);
    E.clearPending(g);
    g.players[1].age = 21;
    const id = g.players[0].assets.realEstate[0].propertyId;
    const prop = g.assetMarket.properties[id];
    delete prop.wholeCost;
    delete prop.wholeDp;
    prop.rent = amt === 386999 ? 0 : 5418;
    prop.referencePrice = 1161000;
    const b = roundTripTwice(S, g);
    const sum = key => b.players.slice(0,2).reduce((n,p) => n + p.assets.realEstate[0][key], 0);
    assert.equal(b.assetMarket.properties[id].rent, 5375);
    assert.equal(sum('rent'), 5375);
    assert.equal(sum('cf'), 1673);
    assert.equal(snap(b.players.map(p => p.cash)), snap(g.players.map(p => p.cash)));
    const logs = b.log.filter(l => l.text.includes('旧档共有房产'));
    assert.equal(logs.length, 1);
    assert.equal(logs[0].scope, 'shared');
    assert.equal(snap(logs[0].participants), '[0,1]');
    market(b, 'm29');
    assert.equal(sum('rent'), 4300);
    assert.equal(sum('cf'), 598);
  }
  for (const [id, amt, pid] of [['cf1',100033,1], ['cf1',100044,2], ['cf2',100035,2]]) {
    const g = cleanGame(c, {count:3, cash:2000000}), card = draw(g, id);
    assert(A.buyDealJoint(g, card, [{id:1,amt}, {id:2,amt}]).ok);
    E.clearPending(g);
    const quote = market(g, id === 'cf1' ? 'm27' : 'm28').options[pid];
    assert(A.marketSell(g, quote).ok);
    E.clearPending(g);
    for (let i=0; i<pid; i++) E.endTurn(g);
    E.setPending(g, {type:'opportunity202', choices:['capgain','cashflow']});
    const listing = E.propertyListings(g)[0];
    assert(A.buyPropertyListing(g, listing.listingId, listing).ok);
    for (const b of [g, roundTripTwice(S,g)]) {
      assert.equal(b.players.reduce((n,p) => n + p.assets.realEstate[0].rent, 0), card.rent);
    }
  }
  {
    const g = cleanGame(c), card = draw(g, 'cg3');
    rejectUnchanged(g, () => A.buyDeal(g, {...card, price:1}), '个人改价');
    rejectUnchanged(g, () => A.buyDeal(g, card, {qty:0}), '零股');
    assert(A.chooseDeck(g, 'cashflow').ok);
    rejectUnchanged(g, () => A.buyDeal(g, card), '已换卡');
    assert(A.chooseDeck(g, 'capgain').ok);
    assert(A.buyDeal(g, g.pending.deal).ok);
    assert.equal(g.players[0].cash, 998700);
  }
  {
    const g = cleanGame(c, {count:1,mode:'solo'}), card = draw(g);
    rejectUnchanged(g, () => A.buyDealWithOrg(g, {...card, dp:2}), '机构改价');
    assert(A.buyDealWithOrg(g, card).ok);
    assert.equal(g.players[0].cash, 806500);
  }
  {
    const g = cleanGame(c);
    assert(A.buyDeal(g,draw(g)).ok);
    E.clearPending(g);
    const old = market(g, 'm27').options[0], b = roundTripTwice(S,g);
    rejectUnchanged(b, () => A.marketSell(b, {...old,sessionToken:E.sessionToken(b)}), '未重新报价');
    assert(A.marketSell(b,A.marketOptions(b,b.pending.card)[0]).ok);
  }
  {
    const g = cleanGame(c);
    market(g, 'm36');
    g.players[0].assets.business.push({nm:'汽车经销店', cost:258000, cf:2150});
    const before = snap(g), options = A.marketOptions(g,g.pending.card);
    assert.equal(snap(g), before);
    assert(A.marketSell(g,options[0]).ok);
    assert.equal(g.players[0].cash, 1567600);
  }
  {
    const g = cleanGame(c, {cash:20000}), p = g.players[0];
    p.inFT = true;
    E.resolveSpace(g,p,{space:{t:'taxaudit'},deficit:0});
    assert(A.ftEvent(g,g.pending.key,g.pending.amount,{sessionToken:E.sessionToken(g),pendingId:g.pending.pendingId}).ok);
    g.pending.returnPending = {type:'info', title:'待确认', msg:'后续事项', p:0};
    const d = E.queueCashDebt(g,{pid:0,amount:300});
    E.activatePendingDebt(g);
    const b = roundTripTwice(S,g);
    assert(A.payCashDebt(b,d.id).ok);
    assert.equal(b.pending.type, 'info');
    assert.equal(b.players[0].cash, 9700);
  }
});

runGroup('J1', 'verifyConsistency 逐列校验策略/职业/合计与事件标签顺序，9 类改错样本（含文员/合计/事件对调）全部检出', () => {
  const { verifyConsistency } = require(path.join(ROOT, 'test', 'lib', 'verify-consistency.cjs'));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-r6-j1-'));
  try {
    const freshPath = path.join(tmpDir, 'fresh.json');
    execFileSync(process.execPath, [path.join(ROOT, 'tools', 'audit-balance.js'), '--out', freshPath], { cwd: ROOT, stdio: 'pipe' });
    const fresh = JSON.parse(fs.readFileSync(freshPath, 'utf8'));
    const committed = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', '游戏平衡核验数据.json'), 'utf8'));
    const md = fs.readFileSync(path.join(ROOT, 'docs', '游戏平衡核验.md'), 'utf8');

    // 正向通过
    assert.equal(verifyConsistency(fresh, committed, md), true);

    // 全部 9 类反向改错（仅改内存副本）必须抛出异常
    assert.throws(() => verifyConsistency(fresh, committed, md.replace('101 / hold | 72', '101 / hold | 71')), '策略行改错必检出');
    assert.throws(() => verifyConsistency(fresh, committed, md.replace('公司文员 | 0 / 12 / 0', '公司文员 | 0 / 11 / 1')), '职业结局列改错必检出');
    assert.throws(() => verifyConsistency(fresh, committed, md.replace('0 / 48 / 0', '0 / 44 / 4')), '合计结局列改错必检出');
    assert.throws(() => verifyConsistency(fresh, committed, md.replace(
      '首次投资于 **31 岁 / 第 25 回合**，同局首次资金缺口于 **35 岁 / 第 33 回合**',
      '首次投资于 **35 岁 / 第 33 回合**，同局首次资金缺口于 **31 岁 / 第 25 回合**'
    )), '同一行对调投资与缺口时间必检出');
    assert.throws(() => verifyConsistency(fresh, committed, md.replace('20260948', 'TMP').replace('20261024', '20260948').replace('TMP', '20261024')), '互换个案种子必检出');
    assert.throws(() => verifyConsistency(fresh, committed, md.replace('圆梦 | 企业成就','企业成就 | 圆梦')));
    assert.throws(() => verifyConsistency(fresh, committed, md.replace('首次实际投资（未发生单列）','首次资金缺口（未发生）')));
    const badSha = JSON.parse(JSON.stringify(committed));
    badSha.verification.fileSha256['js/engine.js'] = '0'.repeat(64);
    assert.throws(() => verifyConsistency(fresh, badSha, md), '改写源码摘要必检出');
    const badRow = JSON.parse(JSON.stringify(committed));
    badRow.rows[0].cash += 1;
    assert.throws(() => verifyConsistency(fresh, badRow, md), '改写单局 rows 必检出');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

/* ==================== S · 股票受让最低手数、价款、费用、合计与非法金额/单人边界 ==================== */
runGroup('S', 'CG4 配 M12 固定按 100 股 × ¥75 承接（¥7,500 + ¥1,000 = ¥8,500），覆盖 0 费/非法费/缺款/单人拒绝', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;
  const cg4 = c.DECK_CAPGAIN.find(x => x.id === 'cg4');
  const m12 = c.DECK_MARKET_202.find(x => x.id === 'm12');

  for (const fee of [0, 1000]) {
    const g = cleanGame(c, { rule: '202', mode: 'age', count: 2, cash: 2000000 });
    g.decks.capgain.draw.push(cg4);
    const P = E.setPending(g, { type: 'opportunity202', choices: ['capgain', 'cashflow'], market: m12 });
    A.opportunityState(g);
    const Pm = E.setPending(g, { type: 'market', card: m12, returnOpportunity: P });
    Pm.impact = A.marketImpact(g, m12);
    P.flow.marketDone = true; g.pending = P;
    const card = A.chooseDeck(g, 'capgain').card;
    const priced = E.priceDeal(g, card);
    assert.equal(priced.price, 75);
    assert.equal(priced.min, 100);
    assert.equal(A.dealCost(g, priced, 200), 15000);
    assert.equal(A.dealCost(g, priced, priced.min), 7500);

    rejectUnchanged(g, () => A.sellOpportunity(g, priced, 1, -1), '负转让费');
    rejectUnchanged(g, () => A.sellOpportunity(g, priced, 1, 100.5), '小数转让费');
    g.players[1].cash = 7500 + fee - 1;
    rejectUnchanged(g, () => A.sellOpportunity(g, priced, 1, fee), '买家差 ¥1 资金不足');
    g.players[1].cash = 2000000;
    assert.equal(A.sellOpportunity(g, priced, 1, fee).ok, true);
    assert.deepEqual(Array.from(g.players, p => p.cash), [2000000 + fee, 2000000 - 7500 - fee]);
    assert.equal(g.players[1].assets.stocks[0].shares, 100);
    assert.equal(g.players[1].assets.stocks[0].cost, 75);
  }

  // 单人模式无转让路径
  const gSolo = cleanGame(c, { rule: '202', mode: 'solo', count: 1, cash: 2000000 });
  gSolo.decks.capgain.draw.push(cg4);
  E.setPending(gSolo, { type: 'opportunity202', choices: ['capgain', 'cashflow'] });
  const cSolo = A.chooseDeck(gSolo, 'capgain').card;
  rejectUnchanged(gSolo, () => A.sellOpportunity(gSolo, cSolo, 0, 1000), '单人模式拒绝机会转让');
});

/* ==================== V · 202 低收入四职业独立保守策略复核（同 24 种子，零参数修改） ==================== */
runGroup('V', '202 低收入四职业同 24 种子独立保守去杠杆策略可复现：账本零错，投资可达 9/24 且 61 岁养老金自洽', () => {
  const lib = require(path.join(ROOT, 'tools', 'audit-balance.js'));
  const c = lib.load(), E = c.Engine, A = c.Act;
  const LOW = ['公司文员', '货运司机', '汽修技师', '小区保安'];
  const samples = lib.samples(c).filter(s => LOW.includes(s.career));
  assert.equal(samples.length, 24);

  // 1) 验证四职业开局预算与 61 岁缴满 41 年无债养老金账本精确自洽
  const expectedCF20 = { '公司文员': 363, '货运司机': 644, '汽修技师': 61, '小区保安': 340 };
  for (const name of LOW) {
    const job = c.CAREERS.find(x => x.name === name);
    const g = E.newGame({ rule: '202', mode: 'solo', count: 1, names: ['复核'], seed: 100 });
    const p = g.players[0];
    p.job = job; p.baseSalary = job.salary;
    p.liabs = Object.assign({ home: 0, school: 0, car: 0, credit: 0, retail: 0, other: 0, bank: 0 }, job.liab);
    p.loans = null; E.ensureLoans(p);
    for (const k of Object.keys(p.assets)) p.assets[k] = [];
    E.refreshLife(g, p);
    assert.equal(E.finance(p).cashflow, expectedCF20[name], `${name} 开局月净现金流校验`);
    p.age = 61; p.settledAge = 61; p.settledYears = 41; p.family.contributionYears = 41;
    for (const k of E.LOAN_KEYS) p.liabs[k] = 0;
    E.ensureLoans(p); E.refreshLife(g, p);
    assert(E.finance(p).cashflow > 0, `${name} 61 岁无债养老金收支应为正`);
  }

  // 2) 运行独立保守去杠杆策略验证 24 局无死锁、无负现金、投资可达显著高于原固定策略
  let totalInvested = 0, reached61 = 0, maxClerk = 0;
  for (const sample of samples) {
    const g = E.newGame({ rule: '202', mode: 'solo', count: 1, names: ['保守复核'], seed: sample.seed });
    const p = g.players[0];
    let turns = 0, invested = false, seen61 = false;
    const fund = need => {
      if (p.cash >= need) return true;
      const fill = E.loanFillPlan(g, p, need - p.cash);
      if (fill.canCover && fill.amount > 0) A.takeLoan(g, fill.amount, p.id);
      while (p.cash < need) {
        const items = E.sellableAssets(p, g).filter(x => x.value > 0).sort((a, b) => a.value - b.value);
        if (!items.length || !E.liquidate(g, p, items[0].key, items[0].i, items[0].assetId).ok) break;
      }
      if (p.cash < need) {
        const fill2 = E.loanFillPlan(g, p, need - p.cash);
        if (fill2.canCover && fill2.amount > 0) A.takeLoan(g, fill2.amount, p.id);
      }
      return p.cash >= need;
    };
    const handle = () => {
      let guard = 0;
      while (g.pending && !p.out && guard++ < 40) {
        if (E.hasPendingDebts(g) && !(g.pending && g.pending.debtId)) E.activatePendingDebt(g);
        const P = g.pending;
        if (P.type === 'deficit') {
          if (P.debtId) { if (!fund(P.amount) || !A.payCashDebt(g, P.debtId).ok) E.declareBankruptcy(g, p); continue; }
          if (!fund(P.amount) || !A.payDeficit(g, P.amount).ok) { E.declareBankruptcy(g, p); E.clearPending(g); break; }
          E.clearPending(g); if (P.landed) E.resolveSpace(g, p, { ...P.landed, deficit: 0 }); continue;
        } else if (P.type === 'opportunity202' || P.type === 'opportunity') {
          if (P.market && !P.impact) P.impact = A.marketImpact(g, P.market);
          if (E.hasPendingDebts(g)) continue;
          const cushion = Math.max(12000, E.finance(p).totalExpenses * 4);
          if (p.cash > cushion + 2000 && p.energy >= 45) {
            const r = A.chooseDeck(g, p.cash < 150000 ? 'capgain' : 'cashflow');
            if (r.ok) {
              const d = r.card, need = A.dealCost(g, d), flow = d.kind === 'savings' ? d.interest : (d.cf || 0);
              let okBuy = false;
              if (flow > 0 && p.cash - need >= cushion) okBuy = A.buyDeal(g, d).ok;
              else if (d.kind === 'stock' && d.price <= 20 && p.cash - need >= cushion) okBuy = A.buyDeal(g, d).ok;
              else if (d.joint && flow > 0 && p.cash - need * 0.5 >= cushion) okBuy = A.buyDealWithOrg(g, d).ok;
              if (okBuy) invested = true;
              else if (P.flow && !P.flow.decision) A.decideOpportunity(g, 'skipped');
            } else if (P.flow && !P.flow.decision) A.decideOpportunity(g, 'skipped');
          } else {
            A.opportunityState(g);
            if (P.flow && !P.flow.decision) A.decideOpportunity(g, 'skipped');
          }
          if (P.market) {
            for (const opt of A.marketOptions(g, P.market, P.impact)) {
              const must = ['disaster', 'land-disaster'].includes(opt.kind);
              const prof = opt.kind === 'stock' ? opt.price > (p.assets.stocks.find(x => x.holdingId === opt.assetId)?.cost || 0) : ['business', 'savings', 'collectible', 'land'].includes(opt.kind);
              if (must || prof) { const sr = A.marketSell(g, opt); if (sr.ok && must) break; }
            }
            if (E.hasPendingDebts(g)) continue;
            if (P.flow) P.flow.marketDone = true;
          }
        } else if (P.type === 'market') {
          if (!P.impact) P.impact = A.marketImpact(g, P.card);
          if (E.hasPendingDebts(g)) continue;
          for (const opt of A.marketOptions(g, P.card, P.impact)) {
            const must = ['disaster', 'land-disaster'].includes(opt.kind);
            const prof = opt.kind === 'stock' ? opt.price > (p.assets.stocks.find(x => x.holdingId === opt.assetId)?.cost || 0) : ['business', 'savings', 'collectible', 'land'].includes(opt.kind);
            if (must || prof) { const sr = A.marketSell(g, opt); if (sr.ok && must) break; }
          }
          if (E.hasPendingDebts(g)) continue;
        } else if (P.type === 'doodad') {
          if (!fund(P.cost.cost) || !A.payDoodad(g, P.card, P.cost).ok) E.declareBankruptcy(g, p);
        } else if (P.type === 'downsized') { A.doDownsized(g, P.amount); }
        else if (P.type === 'baby') { A.addBaby(g); }
        else if (P.type === 'charity') { A.doCharity(g, false); }
        else if (P.type === 'rest') { if (p.energy < 50 && p.cash > 15000) A.vacation(g); }
        else if (P.type === 'ftEvent') {
          if (!fund(P.amount) || !A.ftEvent(g, P.key, P.amount, { pendingId: P.pendingId, sessionToken: E.sessionToken(g) }).ok) E.declareBankruptcy(g, p);
        }
        if (!E.hasPendingDebts(g)) E.clearPending(g);
      }
      assert(guard < 40, `保守复核种子 ${sample.seed} 不得死锁`);
    };
    while (!g.over && turns++ < 500) {
      E.beginTurn(g); handle();
      assert(p.cash >= 0 && !E.hasPendingDebts(g), `保守复核种子 ${sample.seed} 不得出现未解决负现金`);
      if (p.out || g.over) break;
      if (p.age >= 61) seen61 = true;
      const cushion = Math.max(12000, E.finance(p).totalExpenses * 3);
      for (const k of [...E.LOAN_KEYS].sort((a, b) => E.loanType(b).rate - E.loanType(a).rate)) {
        const bal = p.liabs[k] || 0;
        if (bal > 0 && p.cash - bal >= cushion) E.prepay(g, p, k, bal, 'term');
      }
      if (E.isJobless(p) && !p.pausedThisTurn && !E.lifeComplete(g, p)) A.huntJob(g);
      if (!p.pausedThisTurn && !E.lifeComplete(g, p)) {
        const dice = E.rollDice(g, E.diceCount(g, p));
        E.resolveSpace(g, p, E.movePlayer(g, p, dice.reduce((a, b) => a + b, 0)));
        handle();
      }
      E.endTurn(g);
    }
    if (sample.career === '公司文员') maxClerk = Math.max(maxClerk,p.age);
    if (invested) totalInvested++;
    if (seen61) reached61++;
  }
  const md = fs.readFileSync(path.join(ROOT,'docs','游戏平衡核验.md'),'utf8');
  const solo = E.newGame({rule:'202', mode:'solo', count:1, seed:42});
  const min = Math.min(...c.OPERATIONS.partners.flatMap(z => c.DECK_CASHFLOW.filter(k => k.joint).map(k => A.orgPartnerPlan(solo,k,z.id).mine)));
  assert.equal(maxClerk, 56);
  assert.equal(min, 116100);
  assert(md.includes('最长存活至 ' + maxClerk + ' 岁') && md.includes('资金后盾方案最低自付 ¥' + min.toLocaleString('en-US')));
  assert.equal(totalInvested, 9, '独立保守去杠杆策略在 24 个低收入种子中投资可达 9 局（高于原策略 2/48）');
  assert.equal(reached61, 2, '独立保守去杠杆策略有 2 局抵达 61 岁触发退休');
});

console.log('ROUND6_NODE_COMPLETE');
