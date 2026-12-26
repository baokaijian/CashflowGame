/* 第四轮专项回归：完整覆盖交付要求 A–K（动作层、引擎、存档恢复与 288 局六分类核验）。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
    Setup: { showAll: true },
    toast: () => {}, openModal: () => {}, closeModal: () => {}
  };
  for (const f of ['data-careers', 'data-board', 'data-cards-101', 'data-cards-202', 'engine', 'engine-actions', 'save-state', 'ui-summary']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f + '.js'), 'utf8'), c);
  }
  return c;
}

function fullSnapshot(g) {
  return JSON.stringify({
    gameId: g.gameId, round: g.round, turnNo: g.turnNo, cur: g.cur,
    over: g.over, winner: g.winner, tiedWinners: g.tiedWinners, winReason: g.winReason,
    rngState: g.rngState, pending: g.pending, pendingDebts: g.pendingDebts,
    market: g.market, assetMarket: g.assetMarket, logLen: g.log.length,
    players: g.players.map(p => ({
      id: p.id, cash: p.cash, energy: p.energy, age: p.age, out: p.out, finished: p.finished,
      skipTurns: p.skipTurns, pausedThisTurn: p.pausedThisTurn,
      assets: p.assets, liabs: p.liabs, loans: p.loans, options: p.options, shorts: p.shorts,
      stats: p.stats, milestones: p.milestones, finalRankNetWorth: p.finalRankNetWorth
    }))
  });
}

function saveAndRestoreTwice(S, g, rolled = false) {
  const raw1 = S.encode(g, { rolled, pendingDice: null }, false);
  const g1 = S.prepare(raw1).g;
  const raw2 = S.encode(g1, { rolled, pendingDice: null }, false);
  const g2 = S.prepare(raw2).g;
  assert.equal(fullSnapshot(g2), fullSnapshot(g1), '连续两次存档恢复必须幂等');
  return g1;
}

function openOpportunityDeal(E, A, g, card, market) {
  const P = E.setPending(g, {
    type: g.rule === '202' ? 'opportunity202' : 'opportunity',
    p: g.cur,
    choices: g.rule === '202' ? ['capgain', 'cashflow'] : ['small', 'big'],
    deal: card,
    deckName: g.rule === '202' ? 'cashflow' : 'big',
    ...(market ? { market } : {})
  });
  A.opportunityState(g);
  P.flow.view = 'deal';
  return P;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('✅ ' + name);
}

/* ==================== A · 共有房产整套成交数据、三档出资、M29、挂牌与旧档 ==================== */
test('[A] 共有房产三档出资(100k/386k/386999)与独购统一按整套口径结算，M29后全组总租金¥4,300/月净额¥598且估值一致', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  const m29 = c.DECK_MARKET_202.find(x => x.id === 'm29');
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');
  const m27 = c.DECK_MARKET_202.find(x => x.id === 'm27');

  // 1) 整套独购对照
  const soloCheck = (() => {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); p.cash = 999999; p.energy = 100; });
    openOpportunityDeal(E, A, g, cf1);
    assert(A.buyDeal(g, cf1).ok);
    E.clearPending(g);
    const re = g.players[0].assets.realEstate[0];
    const prop = E.assetMarket(g).properties[re.propertyId];
    const initVal = E.propertyValue(g, re);
    const Pm = E.setPending(g, { type:'market', card:m29 });
    Pm.impact = A.marketImpact(g, m29);
    const postVal = E.propertyValue(g, re);
    return { ref: prop.referencePrice, initRent: 5375, initVal, rent: re.rent, cf: re.cf, postVal };
  })();
  assert.equal(soloCheck.ref, 1290000);
  assert.equal(soloCheck.initVal, 1290000);
  assert.equal(soloCheck.rent, 4300);
  assert.equal(soloCheck.cf, 598);
  assert.equal(soloCheck.postVal, 1083600);

  // 2) 三档出资 + 互换牵头人
  const splits = [
    { lead: 0, partner: 1, bAmt: 100000 },
    { lead: 0, partner: 1, bAmt: 386000 },
    { lead: 0, partner: 1, bAmt: 386999 },
    { lead: 1, partner: 0, bAmt: 386999 } // 互换牵头人
  ];
  for (const sp of splits) {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); p.energy = 100; });
    g.players[0].cash = 999999; g.players[1].cash = 765432;
    g.cur = sp.lead;
    const P = openOpportunityDeal(E, A, g, cf1, m36);
    const r = A.buyDealJoint(g, cf1, [{ id: sp.partner, amt: sp.bAmt }]);
    assert.equal(r.ok, true, r.msg);
    // 同次机会 M36 完成并清待办
    const Pm36 = E.setPending(g, { type:'market', card:m36, returnOpportunity:P });
    Pm36.impact = A.marketImpact(g, m36);
    P.flow.marketDone = true;
    E.clearPending(g);

    const hLead = g.players[sp.lead].assets.realEstate[0];
    const hPart = g.players[sp.partner].assets.realEstate[0];
    const prop = E.assetMarket(g).properties[hLead.propertyId];
    assert.equal(hLead.propertyId, hPart.propertyId);
    assert.equal(prop.referencePrice, 1290000);
    assert.equal(prop.wholeCost, 1290000);
    assert.equal(prop.wholeDp, 387000);
    assert.equal(prop.rent, 5375);
    assert(Math.abs(hLead.share + hPart.share - 1) < 1e-12);
    assert.equal(hLead.cost + hPart.cost, 1290000);
    assert.equal(hLead.dp + hPart.dp, 387000);
    assert.equal(E.projectDebt(hLead) + E.projectDebt(hPart), 903000);
    assert.equal(hLead.rent + hPart.rent, 5375);
    assert.equal(hLead.cf + hPart.cf, 1673);
    assert.equal(E.propertyValue(g, hLead) + E.propertyValue(g, hPart), soloCheck.initVal);

    // 下一轮 M29 降租 20% + 估值联动
    const Pm29 = E.setPending(g, { type:'market', card:m29 });
    Pm29.impact = A.marketImpact(g, m29);
    assert.equal(prop.rent, 4300);
    assert.equal(hLead.rent + hPart.rent, 4300);
    assert.equal(hLead.cf + hPart.cf, 598);
    assert.equal(E.propertyValue(g, hLead) + E.propertyValue(g, hPart), soloCheck.postVal);
    // 报表被动收入与持仓一致
    assert.equal(E.finance(g.players[0]).inc.realEstate + E.finance(g.players[1]).inc.realEstate, 598);
    // M29 重复调用与两次存档恢复不二次降租
    A.marketImpact(g, m29);
    assert.equal(prop.rent, 4300);
    const restored = saveAndRestoreTwice(S, g, false);
    assert.equal(E.assetMarket(restored).properties[hLead.propertyId].rent, 4300);
    assert.equal(restored.players[0].assets.realEstate[0].cf + restored.players[1].assets.realEstate[0].cf, 598);
    E.clearPending(g);

    // M27 整套报价出售核对：两人回款合计 = 整套报价 1,935,000 - 融资 903,000 = 1,032,000
    const cash0Before = g.players[0].cash, cash1Before = g.players[1].cash;
    const Pm27 = E.setPending(g, { type:'market', card:m27 });
    Pm27.impact = A.marketImpact(g, m27);
    const sellOpts = A.marketOptions(g, m27, Pm27.impact);
    assert.equal(sellOpts.length, 2);
    for (const o of sellOpts) assert.equal(A.marketSell(g, o).ok, true);
    assert.equal((g.players[0].cash - cash0Before) + (g.players[1].cash - cash1Before), 1935000 - 903000);
  }

  // 3) 三人合购含 ¥100,000 与 ¥65,543，部分出售/再挂牌/买回/连续涨跌不翻倍也不发已售份额租金
  {
    const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
    g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); p.cash = 1000000; p.energy = 100; });
    openOpportunityDeal(E, A, g, cf1);
    assert(A.buyDealJoint(g, cf1, [{ id:1, amt:100000 }, { id:2, amt:65543 }]).ok);
    E.clearPending(g);
    const hs = g.players.map(p => p.assets.realEstate[0]);
    assert.equal(hs.reduce((s, h) => s + h.dp, 0), 387000);
    assert.equal(hs.reduce((s, h) => s + h.cost, 0), 1290000);
    assert.equal(hs.reduce((s, h) => s + E.projectDebt(h), 0), 903000);
    assert.equal(hs.reduce((s, h) => s + h.rent, 0), 5375);
    assert.equal(hs.reduce((s, h) => s + h.cf, 0), 1673);
    // 乙出售自己份额 -> 挂牌
    const Pm27 = E.setPending(g, { type:'market', card:m27 });
    Pm27.impact = A.marketImpact(g, m27);
    const optB = A.marketOptions(g, m27, Pm27.impact).find(o => o.pid === 1);
    assert(A.marketSell(g, optB).ok);
    E.clearPending(g);
    g.turnNo++;
    // 此时仅甲、丙持有 (287000/387000 份额)，M29 降租后甲+丙合计仅得未售份额的租金，不得把乙已售份额发给甲丙
    const Pm29 = E.setPending(g, { type:'market', card:m29 });
    Pm29.impact = A.marketImpact(g, m29);
    const remainRent = g.players[0].assets.realEstate[0].rent + g.players[2].assets.realEstate[0].rent;
    const expectedRemainRent = Math.round(4300 * (287000 / 387000));
    assert.equal(remainRent, expectedRemainRent, '已售挂牌份额的租金绝不发给原留存业主');
    const listing = E.propertyListings(g)[0];
    assert.equal(listing.rent, Math.round(4300 * (100000 / 387000)));
    E.clearPending(g);
    // 买回挂牌后再遇 M31 (+15%)，三人合计 = Math.round(4300 * 1.15) = 4945
    E.setPending(g, { type:'opportunity202', p:0 });
    assert(A.buyPropertyListing(g, listing.listingId, listing).ok);
    E.clearPending(g);
    const m31 = c.DECK_MARKET_202.find(x => x.id === 'm31');
    const Pm31 = E.setPending(g, { type:'market', card:m31 });
    Pm31.impact = A.marketImpact(g, m31);
    const totalRentAfter = g.players.flatMap(p => p.assets.realEstate).reduce((s, h) => s + h.rent, 0);
    assert.equal(totalRentAfter, Math.round(4300 * 1.15));
  }

  // 4) 纯资本房、负现金流房、单人机构方案
  {
    const gSolo = E.newGame({ rule:'202', mode:'solo', seed:42, names:['单人甲'] });
    gSolo.players[0].cash = 1000000; gSolo.players[0].energy = 100;
    gSolo.players[0].assets.realEstate = [];
    assert(A.buyDealWithOrg(gSolo, cf1, 'balanced').ok);
    const propOrg = Object.values(E.assetMarket(gSolo).properties).find(x => x.nm === cf1.nm);
    assert.equal(propOrg.wholeCost, 1290000);
    assert.equal(propOrg.rent, 5375);

    // 纯资本房联合购买（模拟 joint:true 纯资本）
    const gCap = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    gCap.players.forEach(p => { p.cash = 1000000; p.energy = 100; p.assets.realEstate = []; });
    const capDeal = { id:'cap-test', nm:'测试纯资本房', kind:'realestate', dp:100000, cost:200000, cf:0, rent:0, capital:true, joint:true, tier:'res' };
    openOpportunityDeal(E, A, gCap, capDeal);
    assert(A.buyDealJoint(gCap, capDeal, [{ id:1, amt:1 }]).ok);
    E.clearPending(gCap);
    const Pm29 = E.setPending(gCap, { type:'market', card:m29 });
    Pm29.impact = A.marketImpact(gCap, m29);
    assert.equal(gCap.players[0].assets.realEstate[0].rent, 0);
    assert.equal(gCap.players[1].assets.realEstate[0].cf, 0);
  }

  // 5) 旧档兼容：可信整套快照 / 完整产权 vs 信息不足不完整微小份额（绝不盲推）
  {
    // 5a 可信完整产权（无 assetMarket.properties，但两人份额相加 100%）
    const gTrust = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    gTrust.players.forEach(p => { p.assets.realEstate = []; });
    const pid = 'property-legacy-full';
    gTrust.players[0].assets.realEstate.push({ nm:'长租公寓整栋（共有）', propertyId:pid, dp:1, cost:3, projectDebt:2, rent:0, cf:0, share:1/387000, joint:true, legacyAsset:true });
    gTrust.players[1].assets.realEstate.push({ nm:'长租公寓整栋（共有）', propertyId:pid, dp:386999, cost:1289997, projectDebt:902998, rent:5375, cf:1673, share:386999/387000, joint:true, legacyAsset:true });
    const cash0 = gTrust.players[0].cash;
    E.migrateAssets(gTrust);
    const propT = E.assetMarket(gTrust).properties[pid];
    assert.equal(propT.legacyIncomplete, false);
    assert.equal(propT.referencePrice, 1290000);
    assert.equal(propT.rent, 5375);
    assert.equal(gTrust.players[0].cash, cash0, '旧档迁移不改写历史现金');

    // 5b 信息不足（仅有单人 1/387000 微小份额，缺失共有人且无实体快照）
    const gInc = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    gInc.players.forEach(p => { p.assets.realEstate = []; });
    const pidInc = 'property-legacy-inc';
    gInc.players[0].assets.realEstate.push({ nm:'长租公寓整栋（共有）', propertyId:pidInc, dp:1, cost:3, projectDebt:2, rent:0, cf:0, share:1/387000, joint:true, legacyAsset:true });
    E.migrateAssets(gInc);
    const propI = E.assetMarket(gInc).properties[pidInc];
    assert.equal(propI.legacyIncomplete, true, '信息不足的孤立小份额标记为 legacyIncomplete，不盲推 ¥1,161,000');
    assert.equal(propI.referencePrice, null);
    assert.equal(E.propertyValue(gInc, gInc.players[0].assets.realEstate[0]), 3);
  }
});

/* ==================== C · 机会转让失败原子回滚、重试成功、边缘输入 ==================== */
test('[C] 机会转让失败零痕迹(不增dealsSold/日志/里程碑、不留g.cur)，补足现金重试成功一次且旧重放失效', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');
  const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
  const [p0, p1, p2] = g.players;
  g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); p.energy = 100; });
  p0.cash = 10000; p1.cash = 87654; p2.cash = 500000;
  const P = openOpportunityDeal(E, A, g, cf1, m36);

  // 1) 乙够付转让费 ¥1,000 但不够付首付 -> 连续失败两次均完全零改动
  const before = fullSnapshot(g);
  for (let i = 0; i < 2; i++) {
    const rFail = A.sellOpportunity(g, cf1, 1, 1000);
    assert.equal(rFail.ok, false);
    assert(!rFail.msg.includes('87,654') && !rFail.msg.includes('87654'), '错误提示不得暴露对手余额');
    assert.equal(g.cur, 0, '失败后绝不残留临时切换的 g.cur');
    assert.equal(p0.stats.dealsSold, 0);
    assert.equal(p0.stats.dealsSoldTotal, 0);
    assert.equal(p1.assets.realEstate.length, 0);
    assert.equal(P.flow.decision, null);
    assert.equal(P.flow.marketDone, false);
    assert.equal(fullSnapshot(g), before);
  }

  // 2) 边缘拒绝输入：只差 ¥1、精力不足、暂停、出局、买家=卖家、错卡、负数/非整数/非有限数/超额
  p1.cash = 1000 + cf1.dp - 1; // 只差 ¥1
  const beforeEdge = fullSnapshot(g);
  assert.equal(A.sellOpportunity(g, cf1, 1, 1000).ok, false);
  p1.cash = 500000; p1.energy = 1;
  assert.equal(A.sellOpportunity(g, cf1, 1, 1000).ok, false);
  p1.energy = 100; p1.pausedThisTurn = true;
  assert.equal(A.sellOpportunity(g, cf1, 1, 1000).ok, false);
  p1.pausedThisTurn = false; p1.out = true;
  assert.equal(A.sellOpportunity(g, cf1, 1, 1000).ok, false);
  p1.out = false;
  assert.equal(A.sellOpportunity(g, cf1, 0, 1000).ok, false); // 买家=卖家
  assert.equal(A.sellOpportunity(g, { ...cf1, dp: 100001 }, 1, 1000).ok, false); // 错卡/篡价
  for (const badPrice of [-1, -1000, 12.5, NaN, Infinity, '1000', 99999999]) {
    assert.equal(A.sellOpportunity(g, cf1, 1, badPrice).ok, false);
  }
  assert.equal(p0.stats.dealsSold, 0);
  assert.equal(p0.stats.dealsSoldTotal, 0);
  assert.equal(p1.assets.realEstate.length, 0);

  // 3) 存档恢复两次后仍准确：旧卡引用被拒，使用当前待办卡片重试成功一次 -> 甲 ¥11,000、乙 ¥112,000、dealsSold=1 / ¥1,000
  const gRestored = saveAndRestoreTwice(S, g, true);
  const rp0 = gRestored.players[0], rp1 = gRestored.players[1];
  assert.equal(A.sellOpportunity(gRestored, cf1, 1, 1000).ok, false, '恢复前旧卡对象不能直接用于恢复后的转让');
  const rOk = A.sellOpportunity(gRestored, gRestored.pending.deal, 1, 1000);
  assert.equal(rOk.ok, true, rOk.msg);
  assert.equal(rp0.cash, 11000);
  assert.equal(rp1.cash, 500000 - 1000 - cf1.dp); // 112,000
  assert.equal(rp1.cash, 112000);
  assert.equal(rp1.assets.realEstate.length, 1);
  assert.equal(rp0.stats.dealsSold, 1);
  assert.equal(rp0.stats.dealsSoldTotal, 1000);
  assert.equal(rp1.stats.dealsBought, 1);
  assert.equal(gRestored.pending.flow.decision, 'transferred');
  assert.equal(gRestored.pending.flow.marketDone, false, '未处理的独立行情仍在');
  assert.equal(gRestored.cur, 0);
  // 重复点击无效
  const afterSuccess = fullSnapshot(gRestored);
  assert.equal(A.sellOpportunity(gRestored, cf1, 1, 1000).ok, false);
  assert.equal(A.sellOpportunity(gRestored, cf1, 2, 1000).ok, false);
  assert.equal(fullSnapshot(gRestored), afterSuccess);

  // 4) 零元合法转让（当前规则允许 price === 0）与单人无转让
  {
    const g0 = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    g0.players.forEach(p => { p.cash = 500000; p.energy = 100; p.assets.realEstate = []; });
    openOpportunityDeal(E, A, g0, cf1);
    assert.equal(A.sellOpportunity(g0, cf1, 1, 0).ok, true);
    assert.equal(g0.players[0].cash, 500000);
    assert.equal(g0.players[1].cash, 500000 - cf1.dp);
    assert.equal(g0.players[0].stats.dealsSold, 1);
    assert.equal(g0.players[0].stats.dealsSoldTotal, 0);

    const gSolo = E.newGame({ rule:'202', mode:'solo', seed:42, names:['单人'] });
    openOpportunityDeal(E, A, gSolo, cf1);
    assert.equal(A.sellOpportunity(gSolo, cf1, 0, 1000).ok, false);
  }
});

/* ==================== D · 合购强绑定未决定机会、锁定字段防篡改、无待办重放拒绝 ==================== */
test('[D] buyDealJoint 严格绑定活跃未决定机会与全字段锁定卡，先买后行情/先行情后买均合法且清空待办后重放零改动', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  const cf2 = c.DECK_CASHFLOW.find(x => x.id === 'cf2');
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');

  for (const order of ['buy-then-market', 'market-then-buy']) {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); p.cash = 1000000; p.energy = 100; });
    const P = openOpportunityDeal(E, A, g, cf1, m36);

    if (order === 'market-then-buy') {
      const Pm = E.setPending(g, { type:'market', card:m36, returnOpportunity:P });
      Pm.impact = A.marketImpact(g, m36);
      P.flow.marketDone = true;
      g.pending = P;
    }

    // 篡改任一经济字段（同 ID 错价 / 改总价 / 改租金 / 改现金流 / 改 capital）均拒绝且零改动
    const snapPre = fullSnapshot(g);
    for (const tampered of [
      { ...cf1, dp: 100001 },
      { ...cf1, cost: 1290001 },
      { ...cf1, rent: 9999 },
      { ...cf1, cf: 5000 },
      { ...cf1, capital: true },
      cf2
    ]) {
      assert.equal(A.buyDealJoint(g, tampered, [{ id:1, amt:100000 }]).ok, false);
      assert.equal(fullSnapshot(g), snapPre);
    }

    // 切回方向选择视图时拒绝，回到卡片后合法成交一次
    P.flow.view = 'choices';
    assert.equal(A.buyDealJoint(g, cf1, [{ id:1, amt:100000 }]).ok, false);
    P.flow.view = 'deal';

    const rOk = A.buyDealJoint(g, cf1, [{ id:1, amt:100000 }]);
    assert.equal(rOk.ok, true, rOk.msg);
    assert.equal(g.players[0].cash, 713000);
    assert.equal(g.players[1].cash, 900000);
    assert.equal(g.players[0].assets.realEstate.length, 1);
    assert.equal(g.players[1].assets.realEstate.length, 1);

    if (order === 'buy-then-market') {
      const Pm = E.setPending(g, { type:'market', card:m36, returnOpportunity:P });
      Pm.impact = A.marketImpact(g, m36);
      P.flow.marketDone = true;
    }
    E.clearPending(g);

    // 清空待办、尚未换人直接重放 -> 必须拒绝，绝不变为 ¥426,000 / ¥800,000
    const snapDone = fullSnapshot(g);
    assert.equal(A.buyDealJoint(g, cf1, [{ id:1, amt:100000 }]).ok, false);
    assert.equal(fullSnapshot(g), snapDone);

    // 普通信息待办 -> 拒绝
    E.setPending(g, { type:'info', title:'普通信息', msg:'非机会' });
    const snapInfo = fullSnapshot(g);
    assert.equal(A.buyDealJoint(g, cf1, [{ id:1, amt:100000 }]).ok, false);
    assert.equal(fullSnapshot(g), snapInfo);
    E.clearPending(g);

    // 存档恢复两次后无待办重放仍拒绝
    const gR = saveAndRestoreTwice(S, g, false);
    assert.equal(A.buyDealJoint(gR, cf1, [{ id:1, amt:100000 }]).ok, false);
    assert.equal(gR.players[0].cash, 713000);
    assert.equal(gR.players[1].cash, 900000);
  }
});

/* ==================== E · 连续同名同额自由圈事件 pendingId + sessionToken 绑定 ==================== */
test('[E] 连续两张 taxaudit ¥1,000 绑定 pendingId/sessionToken：第一张旧请求与歧义3参重放均拒绝，新身份确认成功', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const g = E.newGame({ rule:'202', mode:'solo', seed:42, names:['甲'] });
  const p = g.players[0];
  p.inFT = true; p.cash = 10000;
  const ev = c.FT_EVENTS.taxaudit;

  // 第一张 taxaudit ¥1,000：保留首次合法 3 参兼容调用
  const P1 = E.setPending(g, { type:'ftEvent', key:'taxaudit', ev, amount:1000 });
  const tok1 = { pendingId: P1.pendingId, sessionToken: E.sessionToken(g) };
  assert.equal(A.ftEvent(g, 'taxaudit', 1000).ok, true);
  assert.equal(p.cash, 9000);
  assert.equal(p.stats.forcedCount, 1);
  E.clearPending(g);

  // 第二张同名同额 taxaudit ¥1,000
  const P2 = E.setPending(g, { type:'ftEvent', key:'taxaudit', ev, amount:1000 });
  assert.notEqual(P2.pendingId, P1.pendingId);
  const snapP2 = fullSnapshot(g);

  // 1) 重放第一张的 {pendingId, sessionToken} -> 拒绝且零改动
  assert.equal(A.ftEvent(g, 'taxaudit', 1000, tok1).ok, false);
  assert.equal(fullSnapshot(g), snapP2);
  // 2) 同名同额歧义 3 参调用 -> 拒绝且零改动
  assert.equal(A.ftEvent(g, 'taxaudit', 1000).ok, false);
  assert.equal(fullSnapshot(g), snapP2);
  // 3) 错误 sessionToken -> 拒绝且零改动
  assert.equal(A.ftEvent(g, 'taxaudit', 1000, { pendingId: P2.pendingId, sessionToken: 'stale-session' }).ok, false);
  assert.equal(fullSnapshot(g), snapP2);
  // 4) 读档后用读档前 sessionToken -> 拒绝；用恢复后的新 sessionToken 合法成功一次
  const preRestoreRef = { pendingId: P2.pendingId, sessionToken: E.sessionToken(g) };
  const gR = saveAndRestoreTwice(S, g, true);
  assert.equal(A.ftEvent(gR, 'taxaudit', 1000, preRestoreRef).ok, false);
  assert.equal(gR.players[0].cash, 9000);
  assert.equal(A.ftEvent(gR, 'taxaudit', 1000, { pendingId: gR.pending.pendingId, sessionToken: E.sessionToken(gR) }).ok, true);
  assert.equal(gR.players[0].cash, 8000);
  assert.equal(gR.players[0].stats.forcedCount, 2);
});

/* ==================== F · 行情 M12 错价拒绝、M29 过期重放拒绝、M36 纯只读预览零改动 ==================== */
test('[F] M12 拒绝同ID假价 ¥17 并按真价 ¥75 强平欠 ¥53,180；M29 过期/信息待办重放零改动；M36 预览 100% 纯只读', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;

  // 1) M12 同 ID 错价 ¥17
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const p0 = g.players[0];
    E.recordQuote(g, 'stocks', { symbol:'300999' }, 17, '测试');
    p0.cash = 4820; p0.energy = 100; p0.shorts = [{ symbol:'300999', shares:1000, price:17 }];
    const m12 = c.DECK_MARKET_202.find(x => x.id === 'm12');
    const fakeM12 = { ...m12, price: 17 };
    const P = E.setPending(g, { type:'market', card:m12 });

    const beforeFake = fullSnapshot(g);
    const rFake = A.marketImpact(g, fakeM12);
    assert.equal(rFake.applied, false);
    assert.equal(fullSnapshot(g), beforeFake, '传入同 ID 假价 ¥17 绝不能清仓免债或改账');
    assert.equal(A.canCompleteMarket(g, P).ok, false);

    // 按真卡 ¥75 正式结算
    const imp = A.marketImpact(g, m12);
    assert.equal(imp.applied, true);
    assert.equal(p0.cash, 0);
    assert.equal(p0.shorts.length, 0);
    assert.equal(E.pendingDebts(g).length, 1);
    assert.equal(E.pendingDebts(g)[0].amount, 53180);
    assert.equal(E.endTurn(g), null, '欠款处理前不可结束回合');
    // 保存恢复两次并重复调用不漏不重
    const gR = saveAndRestoreTwice(S, g, true);
    A.marketImpact(gR, m12);
    assert.equal(E.pendingDebts(gR).length, 1);
    assert.equal(E.pendingDebts(gR)[0].amount, 53180);
  }

  // 2) M29 过期重放（清空待办 / 换成无关信息待办）零改动；下次真抽才降至 ¥1,720
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    g.players.forEach(pl => { pl.assets.realEstate = []; });
    const re0 = { nm:'测试共有房（共有）', dp:100000, cost:200000, rent:1344, cf:900, share:0.5, joint:true, financingRate:0.0041 };
    const re1 = { nm:'测试共有房（共有）', dp:100000, cost:200000, rent:1344, cf:900, share:0.5, joint:true, financingRate:0.0041 };
    p0.assets.realEstate.push(re0); p1.assets.realEstate.push(re1);
    const prop = E.registerProperty(g, p0, E.stampAsset(g, re0));
    E.registerProperty(g, p1, E.stampAsset(g, re1), prop.id);
    assert.equal(prop.rent, 2688);

    const m29 = c.DECK_MARKET_202.find(x => x.id === 'm29');
    E.setPending(g, { type:'market', card:m29 });
    A.marketImpact(g, m29);
    assert.equal(prop.rent, 2150);
    E.clearPending(g);

    // 清空待办后重放 M29 -> 零改动
    const snapCleared = fullSnapshot(g);
    assert.equal(A.marketImpact(g, m29).applied, false);
    assert.equal(fullSnapshot(g), snapCleared);

    // 换成无关信息待办后重放 M29 -> 零改动
    E.setPending(g, { type:'info', title:'无关提示', msg:'测试' });
    const snapInfo = fullSnapshot(g);
    assert.equal(A.marketImpact(g, m29).applied, false);
    assert.equal(fullSnapshot(g), snapInfo);
    E.clearPending(g);

    // 下次真实抽取 M29 -> 降至 1,720
    E.setPending(g, { type:'market', card:m29 });
    A.marketImpact(g, m29);
    assert.equal(prop.rent, 1720);
  }

  // 3) M36 预览纯只读：未编号与已编号企业反复预览均不改 assetMarket.next / holdingId / quotes / pending / rng
  for (const withId of [false, true]) {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const p0 = g.players[0];
    p0.cash = 10000;
    const biz = { nm:'汽车经销店', cost:258000, cf:2150 };
    if (withId) E.holdingId(g, biz);
    p0.assets.business = [biz];
    const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');
    const P = E.setPending(g, { type:'market', card:m36 });

    const beforePreview = fullSnapshot(g);
    const pv1 = A.marketOptions(g, m36);
    const pv2 = A.marketOptions(g, m36);
    assert.equal(pv1.length, 1);
    assert.equal(pv1[0].price, 567600);
    assert.equal(fullSnapshot(g), beforePreview, `M36 正式应用前预览(withId=${withId})必须 100% 零改动`);
    // 预览选项不得提前成交
    assert.equal(A.marketSell(g, pv1[0]).ok, false);
    assert.equal(fullSnapshot(g), beforePreview);

    // 正式应用后新选项可成交一次收入 ¥567,600
    P.impact = A.marketImpact(g, m36);
    const realOpts = A.marketOptions(g, m36, P.impact);
    assert.equal(A.marketSell(g, realOpts[0]).ok, true);
    assert.equal(p0.cash, 10000 + 567600);
    assert.equal(A.marketSell(g, realOpts[0]).ok, false);
  }
});

/* ==================== G · 持久 gameId 与运行时 sessionToken 分离 ==================== */
test('[G] 同局恢复后 gameId/回合/持仓/已用名额不变，但恢复前 M36 报价与买断报价全部失效，新报价合法成交一次', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');

  // 1) M36 恢复前后凭据隔离 + 已用名额不重置 + 连续恢复两次
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    p0.cash = 10000; p1.cash = 20000;
    p0.assets.business = [
      { nm:'汽车经销店', cost:258000, cf:2150 },
      { nm:'连锁餐饮集团', cost:322500, cf:2419 }
    ];
    p1.assets.business = [{ nm:'乙经销店', cost:100000, cf:1000 }];
    const P = E.setPending(g, { type:'market', card:m36 });
    P.impact = A.marketImpact(g, m36);
    const preOpts = A.marketOptions(g, m36, P.impact);
    const preGameId = g.gameId, preRound = g.round, preRng = JSON.stringify(g.rngState);

    const gR1 = S.prepare(S.encode(g, { rolled:true, pendingDice:null }, false)).g;
    assert.equal(gR1.gameId, preGameId, '持久 gameId 恢复后保持不变');
    assert.equal(gR1.round, preRound);
    assert.equal(JSON.stringify(gR1.rngState), preRng);
    assert.notEqual(E.sessionToken(gR1), E.sessionToken(g), '运行时 sessionToken 恢复后独立轮换');

    // 用恢复前凭据直调 -> 必须拒绝且零改动
    const snapR1 = fullSnapshot(gR1);
    assert.equal(A.marketSell(gR1, preOpts[0]).ok, false);
    assert.equal(fullSnapshot(gR1), snapR1);

    // 用恢复后新选项成交甲第一家 ¥567,600 一次
    const r1Opts = A.marketOptions(gR1, m36, gR1.pending.impact);
    const optP0First = r1Opts.find(o => o.pid === 0 && o.price === 567600);
    assert.equal(A.marketSell(gR1, optP0First).ok, true);
    assert.equal(gR1.players[0].cash, 577600);
    assert.equal(gR1.pending.impact.used[0], 1);

    // 再次保存恢复 -> 甲已用名额 1 不重置（不能再卖第二家 ¥709,500），乙剩余名额仍可卖一次
    const gR2 = S.prepare(S.encode(gR1, { rolled:true, pendingDice:null }, false)).g;
    assert.equal(gR2.gameId, preGameId);
    assert.equal(gR2.pending.impact.used[0], 1);
    const r2Opts = A.marketOptions(gR2, m36, gR2.pending.impact);
    assert.equal(r2Opts.filter(o => o.pid === 0).length, 0, '甲已用名额保留，不能再收 ¥709,500');
    assert.equal(A.marketSell(gR2, preOpts[1]).ok, false);
    const optP1 = r2Opts.find(o => o.pid === 1);
    assert(optP1);
    assert.equal(A.marketSell(gR2, optP1).ok, true);
    assert.equal(gR2.players[1].cash, 20000 + 220000);
  }

  // 2) 三人局买断：旧买断报价续局后失效，重新报价合法成交一次
  {
    const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
    g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); });
    g.players[0].inFT = true; g.players[0].cash = 1000000;
    g.players[1].cash = 0; g.players[1].assets.business = [{ nm:'乙唯一企业', cost:10000, cf:300 }];
    const qOld = A.buyoutQuote(g, 1);
    assert.equal(qOld.ok, true); assert.equal(qOld.price, 15000);

    const gR = saveAndRestoreTwice(S, g, false);
    assert.equal(gR.gameId, g.gameId);
    const snapR = fullSnapshot(gR);
    // 旧报价、缺 sessionToken 报价均拒绝
    assert.equal(A.buyout(gR, 1, qOld).ok, false);
    const { sessionToken: _drop, ...noTok } = qOld;
    assert.equal(A.buyout(gR, 1, noTok).ok, false);
    assert.equal(fullSnapshot(gR), snapR);

    // 重新报价成功一次
    const qNew = A.buyoutQuote(gR, 1);
    assert.equal(qNew.ok, true);
    assert.equal(A.buyout(gR, 1, qNew).ok, true);
    assert.equal(gR.players[0].cash, 985000);
    assert.equal(gR.players[1].cash, 15000);
    assert.equal(gR.players[1].out, true);
    assert.equal(A.buyout(gR, 1, qNew).ok, false);
  }
});

/* ==================== H · T1 保留：非当轮合法双方交易 vs 精确现金校验 ==================== */
test('[H] 保留精确转账与合法非当轮双方 Act.trade，拒绝越界/小数/自转/失格且全模式覆盖', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;
  for (const rule of ['101', '202']) {
    for (const mode of ['age', 'endless']) {
      const g = E.newGame({ rule, mode, count:3, seed:42, names:['甲','乙','丙'] });
      g.players[0].cash = 10000; g.players[1].cash = 500; g.players[2].cash = 3000;
      g.cur = 0;
      // 合法当轮转账 ¥1,000
      assert.equal(A.trade(g, 0, 1, 1000).ok, true);
      assert.equal(g.players[0].cash, 9000); assert.equal(g.players[1].cash, 1500);
      // 合法非当轮双方主动交易（乙向丙转 ¥500）不受一刀切拦截
      assert.equal(A.trade(g, 1, 2, 500, '场外协商').ok, true);
      assert.equal(g.players[1].cash, 1000); assert.equal(g.players[2].cash, 3500);
      // 最小 ¥1 与全额转账及再次同额转账
      assert.equal(A.trade(g, 1, 2, 1).ok, true);
      assert.equal(A.trade(g, 1, 2, 999).ok, true);
      assert.equal(g.players[1].cash, 0);
      assert.equal(A.trade(g, 0, 1, 1000).ok, true);
      // 非法输入全拒且零改动
      const snap = fullSnapshot(g);
      for (const bad of [0, -1, 0.5, NaN, Infinity, 999999]) {
        assert.equal(A.trade(g, 0, 1, bad).ok, false);
      }
      assert.equal(A.trade(g, 0, 0, 100).ok, false);
      assert.equal(fullSnapshot(g), snap);
    }
  }
});

/* ==================== I · 终龄竞赛排名 [1,1] / [1,1,3]、灾害不破平局、69->70 真实发薪缺口与破产 ==================== */
test('[I] 竞赛排名(1,1,3 / [1,1])、后续灾害不破平局、真实69→70发薪缺口清偿与破产、导出与旧档兼容', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState, Su = c.UiSummary;
  const m34 = c.DECK_MARKET_202.find(x => x.id === 'm34');

  // 1) 双人各 ¥1,000,000 并列 -> rank.position 必须为 [1, 1]
  {
    const g = E.newGame({ rule:'101', mode:'age', count:2, seed:42, names:['甲','乙'] });
    g.players.forEach(p => {
      Object.keys(p.assets).forEach(k => p.assets[k] = []);
      E.LOAN_KEYS.forEach(k => p.liabs[k] = 0); E.ensureLoans(p);
      p.cash = 1000000; p.age = 70; p.settledYears = 50;
    });
    E.endTurn(g); E.endTurn(g);
    assert.equal(g.over, true);
    assert.deepEqual(Array.from(g.tiedWinners), [0, 1]);
    assert.equal(g.winner, 0);
    const js = JSON.parse(Su.exportJSON(g));
    assert.deepEqual(js.players.map(x => x.rank.position), [1, 1]);
    const md = Su.exportMarkdown(g);
    assert(md.includes('并列获胜') && md.includes('第 1 / 2 名'));
  }

  // 2) 三人甲、丙均锁定 ¥200,000，乙更低 -> 有无 M34 两组均甲丙并列 [1, 3, 1]，代表均甲
  for (const withM34 of [false, true]) {
    const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
    const [p0, p1, p2] = g.players;
    g.players.forEach(p => {
      Object.keys(p.assets).forEach(k => p.assets[k] = []);
      E.LOAN_KEYS.forEach(k => p.liabs[k] = 0); E.ensureLoans(p);
    });
    const b0 = { nm:'共有住宅（共有）', dp:193500, cost:387000, projectDebt:193500, rent:2000, cf:1200, share:0.5, joint:true, tier:'res' };
    const b1 = { nm:'共有住宅（共有）', dp:193500, cost:387000, projectDebt:193500, rent:2000, cf:1200, share:0.5, joint:true, tier:'res' };
    p0.assets.realEstate.push(b0); p1.assets.realEstate.push(b1);
    const prop = E.registerProperty(g, p0, E.stampAsset(g, b0));
    E.registerProperty(g, p1, E.stampAsset(g, b1), prop.id);
    p0.cash = 6500; // 193,500 + 6,500 = 200,000
    p1.cash = 0; p1.liabs.home = 150000; E.ensureLoans(p1); // 43,500
    p2.cash = 200000; // 200,000
    p0.age = 70; p0.settledYears = 50; g.cur = 0;
    E.endTurn(g);
    assert.equal(p0.finalRankNetWorth, 200000);
    if (withM34) {
      const P = E.setPending(g, { type:'market', card:m34 });
      P.impact = A.marketImpact(g, m34);
      assert(A.marketSell(g, A.marketOptions(g, m34, P.impact)[0]).ok);
      E.clearPending(g);
      assert.equal(E.netWorth(p0), 6500, 'M34 后甲实际账面降至 ¥6,500');
    }
    p1.age = 70; p1.settledYears = 50; p2.age = 70; p2.settledYears = 50;
    E.endTurn(g); E.endTurn(g);
    assert.equal(g.over, true);
    assert.deepEqual(Array.from(g.tiedWinners), [0, 2], `withM34=${withM34} 均应由甲、丙并列第一`);
    assert.equal(g.winner, 0, '固定席位顺位代表均为甲');
    const js = JSON.parse(Su.exportJSON(g));
    assert.deepEqual(js.players.map(x => x.rank.position), [1, 3, 1], '竞赛排名应为 1, 3, 1');
    const gR = saveAndRestoreTwice(S, g, false);
    assert.deepEqual(Array.from(gR.tiedWinners), [0, 2]);
    assert.equal(gR.winner, 0);
  }

  // 3) 非首位并列 (1, 2, 2) 与负值并列
  {
    const g = E.newGame({ rule:'101', mode:'age', count:3, seed:9, names:['甲','乙','丙'] });
    g.players.forEach((p, idx) => {
      Object.keys(p.assets).forEach(k => p.assets[k] = []);
      E.LOAN_KEYS.forEach(k => p.liabs[k] = 0); E.ensureLoans(p);
      p.cash = idx === 0 ? 500000 : 0;
      p.liabs.home = idx === 0 ? 0 : 50000;
      E.ensureLoans(p);
      p.age = 70; p.settledYears = 50;
    });
    E.endTurn(g); E.endTurn(g); E.endTurn(g);
    const js = JSON.parse(Su.exportJSON(g));
    assert.deepEqual(js.players.map(x => x.rank.position), [1, 2, 2]);
  }

  // 4) 从 69 岁通过真实发薪进入 70 岁并产生真实缺口 -> 分别验证清偿后锁定一次 vs 破产不获胜
  for (const branch of ['settle', 'bankrupt']) {
    const g = E.newGame({ rule:'101', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); });
    // 乙先完成 70 岁（净资产 -¥500,000）
    E.LOAN_KEYS.forEach(k => p1.liabs[k] = 0);
    p1.cash = 0; p1.liabs.home = 500000; E.ensureLoans(p1);
    p1.age = 70; p1.settledYears = 50; p1.finished = true; E.recordFinalRank(g, p1, 'age-settlement');

    // 甲 69 岁，失业工资归零且现金不足 -> 经过真实发薪格触发 69->70 真实缺口
    E.LOAN_KEYS.forEach(k => p0.liabs[k] = 0); E.ensureLoans(p0);
    p0.age = 69; p0.settledAge = 69; p0.settledYears = 49;
    p0.joblessNeed = 3; p0.joblessProgress = 0; // 失业，月净现金流为负
    E.refreshLife(g, p0);
    p0.cash = 100;
    const payIdx = c.RAT_RACE.findIndex(s => s.t === 'paycheck');
    p0.pos = (payIdx - 1 + c.RAT_RACE.length) % c.RAT_RACE.length;
    g.cur = 0;
    const ld = E.movePlayer(g, p0, 1);
    assert.equal(p0.age, 70, '真实经过发薪格进入 70 岁');
    assert(ld.deficit > 0, '制造真实年度发薪缺口');
    E.resolveSpace(g, p0, ld);
    assert.equal(g.pending && g.pending.type, 'deficit');
    // 未清偿缺口前绝不能结束回合或判胜
    assert.equal(E.endTurn(g), null);
    assert.equal(g.over, false);

    if (branch === 'settle') {
      const gap = g.pending.amount - p0.cash;
      p0.cash += gap + 5000; // 模拟变现/补资清偿
      assert.equal(A.payDeficit(g, g.pending.amount).ok, true);
      E.clearPending(g);
      E.endTurn(g);
      assert.equal(g.over, true);
      assert.equal(g.winner, 0, '清偿 69→70 缺口后按锁定终龄净资产判甲胜');
      const locked = p0.finalRankNetWorth;
      p0.cash = 0;
      E.recordFinalRank(g, p0, 'age-settlement');
      assert.equal(p0.finalRankNetWorth, locked, '终龄排名净资产只锁一次');
    } else {
      assert.equal(A.declareBankruptcy(g, p0).ok, true);
      assert.equal(p0.out, true);
      assert.equal(g.over, true);
      assert.equal(g.winner, 1, '70 岁真实缺口破产者绝不能获胜，由未破产的乙获胜');
    }
  }
});

/* ==================== J · 202 低薪四职业六分类互斥统计与真实数据/文档一致性 ==================== */
test('[J] summarizeLowIncome202 六分类严格互斥，人工 6 样本逐类命中，且与真实 288 局、JSON 及 MD 文档完全一致', () => {
  const { summarizeLowIncome202 } = require(path.join(ROOT, 'tools', 'audit-balance.js'));

  // 1) 六条人工构造样本各命中一类（含同回合、null、0）
  const synthetic = [
    { rule:'202', career:'公司文员', ended:'bankrupt', firstDeficitTurn:10, firstInvestTurn:null }, // deficitOnly
    { rule:'202', career:'公司文员', ended:'escaped',  firstDeficitTurn:null, firstInvestTurn:5 },  // investOnly
    { rule:'202', career:'公司文员', ended:'bankrupt', firstDeficitTurn:18, firstInvestTurn:52 },   // deficitBeforeInvest
    { rule:'202', career:'公司文员', ended:'bankrupt', firstDeficitTurn:33, firstInvestTurn:25 },   // investBeforeDeficit
    { rule:'202', career:'公司文员', ended:'bankrupt', firstDeficitTurn:12, firstInvestTurn:12 },   // sameTurn
    { rule:'202', career:'公司文员', ended:'age',      firstDeficitTurn:null, firstInvestTurn:null }, // neither
    // 边界：0 视作有效回合（而非 falsy 当作未发生）
    { rule:'202', career:'货运司机', ended:'bankrupt', firstDeficitTurn:0, firstInvestTurn:3 },     // deficitBeforeInvest
    { rule:'202', career:'货运司机', ended:'bankrupt', firstDeficitTurn:0, firstInvestTurn:0 }      // sameTurn
  ];
  const sOut = summarizeLowIncome202(synthetic);
  const clerk = sOut.find(x => x.career === '公司文员');
  assert.deepEqual(clerk.orderCounts, {
    deficitOnly: 1, investOnly: 1, deficitBeforeInvest: 1, investBeforeDeficit: 1, sameTurn: 1, neither: 1
  });
  assert.equal(Object.values(clerk.orderCounts).reduce((a, b) => a + b, 0), clerk.games);
  const drv = sOut.find(x => x.career === '货运司机');
  assert.equal(drv.orderCounts.deficitBeforeInvest, 1);
  assert.equal(drv.orderCounts.sameTurn, 1);

  // 2) 独立按 rows 复算真实 288 局 JSON（不用生产函数生成期望）
  const dataPath = path.join(ROOT, 'docs', '游戏平衡核验数据.json');
  const docPath = path.join(ROOT, 'docs', '游戏平衡核验.md');
  const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  const doc = fs.readFileSync(docPath, 'utf8');
  const targets = ['公司文员', '货运司机', '汽修技师', '小区保安'];

  const indepTotals = { deficitOnly:0, investOnly:0, deficitBeforeInvest:0, investBeforeDeficit:0, sameTurn:0, neither:0 };
  for (const career of targets) {
    const grp = data.rows.filter(r => r.rule === '202' && r.career === career);
    assert.equal(grp.length, 12);
    const counts = { deficitOnly:0, investOnly:0, deficitBeforeInvest:0, investBeforeDeficit:0, sameTurn:0, neither:0 };
    for (const r of grp) {
      const hasD = r.firstDeficitTurn != null;
      const hasI = r.firstInvestTurn != null;
      if (hasD && !hasI) counts.deficitOnly++;
      else if (!hasD && hasI) counts.investOnly++;
      else if (hasD && hasI && r.firstDeficitTurn < r.firstInvestTurn) counts.deficitBeforeInvest++;
      else if (hasD && hasI && r.firstInvestTurn < r.firstDeficitTurn) counts.investBeforeDeficit++;
      else if (hasD && hasI && r.firstDeficitTurn === r.firstInvestTurn) counts.sameTurn++;
      else counts.neither++;
    }
    assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), grp.length);
    const rec = data.lowIncome202.find(x => x.career === career);
    assert.deepEqual(rec.orderCounts, counts, `${career} 六分类与逐行独立复算一致`);
    for (const k of Object.keys(indepTotals)) indepTotals[k] += counts[k];
  }
  assert.deepEqual(indepTotals, {
    deficitOnly: 46, investOnly: 0, deficitBeforeInvest: 1, investBeforeDeficit: 1, sameTurn: 0, neither: 0
  });
  // 验证两条关键实证个案与文档一致
  const rowDriver = data.rows.find(r => r.rule === '202' && r.policy === 'realize' && r.career === '货运司机' && r.seed === 20260948);
  const rowMech = data.rows.find(r => r.rule === '202' && r.policy === 'realize' && r.career === '汽修技师' && r.seed === 20261024);
  assert.equal(rowDriver.firstInvestAge, 31); assert.equal(rowDriver.firstInvestTurn, 25);
  assert.equal(rowDriver.firstDeficitAge, 35); assert.equal(rowDriver.firstDeficitTurn, 33);
  assert.equal(rowMech.firstDeficitAge, 28); assert.equal(rowMech.firstDeficitTurn, 18);
  assert.equal(rowMech.firstInvestAge, 43); assert.equal(rowMech.firstInvestTurn, 52);
  assert(doc.includes('46') && doc.includes('只有缺口') && doc.includes('先缺口后投资') && doc.includes('先投资后缺口'), '文档须完整反映六分类口径');
});

/* ==================== K · T8 保留：月还款、¥1,004 尾款月=年、自由圈、精准 ¥1,234 补贷 ==================== */
test('[K] 贷款管家月供 ¥1,990 / 年 ¥23,880、¥1,004 尾款月=年、自由圈/无负债/恢复与非当轮被强平者精准补贷', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const g = E.newGame({ rule:'101', mode:'age', count:2, seed:42, names:['甲','乙'] });
  const p0 = g.players[0];
  assert.equal(E.creditProfile(g, p0).monthlyIncome, 9500);
  assert.equal(E.finance(p0).loanTotal, 1990);
  assert.equal(E.settlementPlan(p0).loanTotal, 23880);

  // 仅余本金 ¥1,000（尾期本息合计 ¥1,004，due=1330）：本月实付 = 未来一年实付 = ¥1,004
  E.LOAN_KEYS.forEach(k => p0.liabs[k] = 0);
  p0.liabs.home = 1000;
  E.ensureLoans(p0);
  assert.equal(E.finance(p0).loanTotal, 1004, '仅余尾期本息 ¥1,004 时现有月还款为 ¥1,004');
  assert.equal(E.settlementPlan(p0).loanTotal, 1004, '仅余尾期本息 ¥1,004 时未来一年实际还款也为 ¥1,004');
  const gR = saveAndRestoreTwice(S, g, false);
  assert.equal(E.finance(gR.players[0]).loanTotal, 1004);
  assert.equal(E.settlementPlan(gR.players[0]).loanTotal, 1004);

  // 自由圈下贷款月供与年供口径一致
  p0.inFT = true;
  assert.equal(E.ftFinance(p0).loans, 1004);
  assert.equal(E.settlementPlan(p0).loanTotal, 1004);
  p0.inFT = false;

  // 现金 ¥1,000 应付 ¥2,234 精准补贷 ¥1,234 + 非当轮被强平者补贷
  const g2 = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
  g2.players[0].cash = 1000;
  assert.equal(E.loanFillPlan(g2, g2.players[0], 2234 - 1000).suggested, 1234);
  assert.equal(A.takeLoan(g2, 1234).ok, true);
  assert.equal(g2.players[0].cash, 2234);

  g2.cur = 0;
  g2.players[1].cash = 0;
  E.queueCashDebt(g2, { pid:1, amount:2000, totalLoss:2000, cashUsed:0, reason:'强平', title:'强制平仓补款', source:'short-cover' });
  E.activatePendingDebt(g2);
  assert.equal(A.takeLoan(g2, 2000, 1).ok, true, '允许非当轮被强平债务人本人补贷');
  assert.equal(g2.players[1].cash, 2000);
});

console.log(`\n🎉 第四轮专项回归全部通过（${passed} 组，覆盖 A–K）`);
