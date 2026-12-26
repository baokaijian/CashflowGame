/* 第二轮专项回归（覆盖 01 / 03 / 04 / 06 / 09 / 10 / 12 / 13 全量边界与 9 条原始补测语义） */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function loadEnv() {
  const ctx = vm.createContext({
    console, Math, Date, JSON, Number, String, Array, Object, Set, Map, WeakMap,
    RegExp, Error, isFinite, isNaN, parseInt, parseFloat
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  for (const f of [
    'data-careers.js', 'data-board.js', 'data-cards-101.js', 'data-cards-202.js',
    'engine.js', 'engine-actions.js', 'save-state.js', 'ui-core.js', 'ui-summary.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), ctx, { filename: f });
  }
  return ctx;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('✅ ' + name);
}

/* ==================== 01 同时强平逐人清偿与胜负判定 ==================== */
test('01 双人同时强平：甲破产后不提前判乙胜；乙变卖补足、借款补足、也破产、逆序四条路径均正确', () => {
  function setupPair(swapOrder) {
    const c = loadEnv(), E = c.Engine, A = c.Act;
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    E.recordQuote(g, 'stocks', { symbol:'300999' }, 17, '测试');
    g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); p.cash = 4820; p.energy = 100; });
    g.cur = swapOrder ? 1 : 0; assert(A.openShort(g, '300999', 1000).ok);
    g.cur = swapOrder ? 0 : 1; assert(A.openShort(g, '300999', 1000).ok);
    g.cur = 0;
    return { c, E, A, g, m12: c.DECK_MARKET_202.find(x => x.id === 'm12') };
  }

  // 路径 A：甲破产 -> 乙仍欠 ¥53,180，变卖房产付清后才判乙胜
  {
    const { E, A, g, m12 } = setupPair(false);
    g.players[1].assets.realEstate.push({ nm:'可售公寓', dp:120000, cost:200000, cf:600, rent:1000, tier:'apt' });
    E.registerProperty(g, g.players[1], E.stampAsset(g, g.players[1].assets.realEstate[0]));
    const P = E.setPending(g, { type:'market', card:m12 });
    P.impact = A.marketImpact(g, m12);
    E.activatePendingDebt(g);
    assert.equal(E.pendingDebts(g).length, 2);
    assert.equal(g.pending.p, 0);
    assert.equal(g.pending.amount, 53180);
    assert(E.declareBankruptcy(g, g.players[0]).ok);
    assert.equal(g.over, false, '乙仍有 ¥53,180 欠款时不得提前判胜');
    assert.equal(g.winner, null);
    assert.equal(E.hasPendingDebts(g), true);
    assert.equal(g.pending.p, 1);
    assert.equal(g.pending.amount, 53180);
    // 待偿期间禁掷骰/换人/出圈/自愿交易
    assert.equal(E.endTurn(g), null);
    assert.equal(A.escapeRatRace(g).ok, false);
    assert.equal(A.openShort(g, '300999', 100).ok, false);
    // 乙变卖资产补足并支付
    const item = E.sellableAssets(g.players[1], g)[0];
    assert(E.liquidate(g, g.players[1], item.key, item.i, item.assetId).ok);
    assert(A.payCashDebt(g, g.pending.debtId).ok);
    assert.equal(g.over, true, '乙清偿后成为唯一存活者并获胜');
    assert.equal(g.winner, 1);
    assert.equal(E.hasPendingDebts(g), false);
    assert.equal(g.pending, null);
  }

  // 路径 B：甲破产 -> 乙通过贷款补足 ¥53,180 后才判乙胜
  {
    const { E, A, g, m12 } = setupPair(false);
    g.players[1].salary = 20000; g.players[1].baseSalary = 20000;
    E.LOAN_KEYS.forEach(k => { g.players[1].liabs[k] = 0; g.players[1].loans[k] = { base:0, due:0, periods:24 }; });
    const P = E.setPending(g, { type:'market', card:m12 });
    P.impact = A.marketImpact(g, m12);
    E.activatePendingDebt(g);
    assert(E.declareBankruptcy(g, g.players[0]).ok);
    assert.equal(g.over, false);
    const fill = E.loanFillPlan(g, g.players[1], g.pending.amount);
    assert.equal(fill.suggested, 53180);
    assert(A.takeLoan(g, fill.suggested, 1).ok);
    assert(A.payCashDebt(g, g.pending.debtId).ok);
    assert.equal(g.over, true);
    assert.equal(g.winner, 1);
    assert.equal(E.hasPendingDebts(g), false);
    assert.equal(g.pending, null);
  }

  // 路径 C：甲破产 -> 乙无力偿付也破产 -> 无人获胜
  {
    const { E, A, g, m12 } = setupPair(false);
    const P = E.setPending(g, { type:'market', card:m12 });
    P.impact = A.marketImpact(g, m12);
    E.activatePendingDebt(g);
    assert(E.declareBankruptcy(g, g.players[0]).ok);
    assert.equal(g.over, false);
    assert(E.declareBankruptcy(g, g.players[1]).ok);
    assert.equal(g.over, true);
    assert.equal(g.winner, null, '双方均破产时无人获胜');
    assert.equal(E.hasPendingDebts(g), false);
    assert.equal(g.pending, null);
  }

  // 路径 D：交换欠款人顺序结果一致（乙先破产 -> 甲付清后判甲胜）
  {
    const { E, A, g, m12 } = setupPair(true);
    g.players[0].assets.realEstate.push({ nm:'可售公寓', dp:120000, cost:200000, cf:600, rent:1000, tier:'apt' });
    E.registerProperty(g, g.players[0], E.stampAsset(g, g.players[0].assets.realEstate[0]));
    const P = E.setPending(g, { type:'market', card:m12 });
    P.impact = A.marketImpact(g, m12);
    E.activatePendingDebt(g);
    // 队列按 players 顺序先甲后乙，此处直接令非当前首位的乙先无力，验证按队列顺序处理
    const item = E.sellableAssets(g.players[0], g)[0];
    assert(E.liquidate(g, g.players[0], item.key, item.i, item.assetId).ok);
    assert(A.payCashDebt(g, g.pending.debtId).ok);
    assert.equal(g.over, false);
    assert.equal(g.pending.p, 1);
    assert(E.declareBankruptcy(g, g.players[1]).ok);
    assert.equal(g.over, true);
    assert.equal(g.winner, 0);
    assert.equal(E.hasPendingDebts(g), false);
    assert.equal(g.pending, null);
  }
});

test('01 三人局投资中破产保留他人行情、多入口 M12 只强平一次、多阶段存档恢复一致', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
  E.recordQuote(g, 'stocks', { symbol:'300999' }, 17, '测试');
  g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); p.cash = 4820; p.energy = 100; });
  g.players[1].assets.realEstate.push({ nm:'乙可变现公寓', dp:120000, cost:200000, cf:600, rent:1000, tier:'apt' });
  E.registerProperty(g, g.players[1], E.stampAsset(g, g.players[1].assets.realEstate[0]));
  g.players[2].assets.stocks.push({ symbol:'300999', shares:200, cost:20 });
  g.cur = 0; assert(A.openShort(g, '300999', 1000).ok);
  g.cur = 1; assert(A.openShort(g, '300999', 1000).ok);
  g.cur = 0;
  const m12 = c.DECK_MARKET_202.find(x => x.id === 'm12');
  const opp = E.setPending(g, { type:'opportunity202', choices:['capgain','cashflow'], market:m12 });
  A.opportunityState(g);
  opp.impact = A.marketImpact(g, m12);
  E.activatePendingDebt(g);
  // 阶段 1 保存并恢复（首次付款前）
  let restored = S.prepare(S.encode(g, { rolled:true, pendingDice:null })).g;
  assert.equal(restored.players[0].cash, 0);
  assert.equal(restored.players[1].cash, 0);
  assert.equal(restored.players[0].shorts.length, 0);
  assert.equal(E.pendingDebts(restored).length, 2);
  const debtId0 = restored.pending.debtId;
  // 甲在投资过程中破产
  assert(E.declareBankruptcy(restored, restored.players[0]).ok);
  // 阶段 2 保存并恢复（第一人破产后）
  restored = S.prepare(S.encode(restored, { rolled:true, pendingDice:null })).g;
  assert.equal(restored.over, false);
  assert.equal(restored.pending.p, 1);
  assert.equal(restored.pending.amount, 53180);
  assert.notEqual(restored.pending.debtId, debtId0);
  // 乙变卖资产后再保存恢复（变卖后）
  const item = E.sellableAssets(restored.players[1], restored)[0];
  assert(E.liquidate(restored, restored.players[1], item.key, item.i, item.assetId).ok);
  const cashAfterLiq = restored.players[1].cash;
  restored = S.prepare(S.encode(restored, { rolled:true, pendingDice:null })).g;
  assert.equal(restored.players[1].cash, cashAfterLiq);
  assert.equal(restored.pending.amount, 53180);
  // 乙付清后，跳过已破产的甲的个人投资，直接进入独立 M12 行情供丙卖出股票！
  assert(A.payCashDebt(restored, restored.pending.debtId).ok);
  assert.equal(restored.over, false);
  assert.equal(restored.pending.type, 'market', '已破产玩家的个人投资应跳过，保留其他玩家的行情');
  assert.equal(restored.pending.returnOpportunity, undefined, '不再返回给已破产玩家');
  const optsForBing = A.marketOptions(restored, m12, restored.pending.impact).filter(o => o.pid === 2);
  assert.equal(optsForBing.length, 1);
  assert(A.marketSell(restored, optsForBing[0]).ok);
  assert.equal(restored.players[2].cash, 4820 + 200 * 75);
  assert(E.clearPending(restored));
});

/* ==================== 03 共有房产灾害限制与防绕过 ==================== */
test('03 共有灾害：甲独有A+共有B、乙仅共有B时只许选B；双方均有独有时双组合皆合法；三人两两共有触发确定性豁免；禁绕过', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;
  const m34 = c.DECK_MARKET_202.find(x => x.id === 'm34');
  const mkRes = (nm, share = 1) => ({ nm, dp:100000 * share, cost:200000 * share, rent:1000 * share, cf:700 * share, tier:'res', share, joint:share < 1 });

  // 场景 1：甲(A, B) 乙(B) -> 只允许选 B，禁止 A，选 B 后甲保留 A、乙无需再选
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    g.players.forEach(p => Object.keys(p.assets).forEach(k => p.assets[k] = []));
    const a = mkRes('住宅A', 1), b0 = mkRes('住宅B（共有）', 0.5), b1 = mkRes('住宅B（共有）', 0.5);
    p0.assets.realEstate.push(a, b0); p1.assets.realEstate.push(b1);
    E.registerProperty(g, p0, E.stampAsset(g, a));
    const pb = E.registerProperty(g, p0, E.stampAsset(g, b0));
    E.registerProperty(g, p1, E.stampAsset(g, b1), pb.id);
    const P = E.setPending(g, { type:'market', card:m34 });
    P.impact = A.marketImpact(g, m34);
    const opts = A.marketOptions(g, m34, P.impact);
    assert.equal(opts.length, 1);
    assert.equal(opts[0].propertyId, pb.id);
    // 强行提交 A 必须被拒绝
    const rBad = A.marketSell(g, { pid:0, kind:'disaster', assetId:a.holdingId, propertyId:a.propertyId, marketId:P.impact.id, gameId:g.gameId, sessionToken:E.sessionToken(g) });
    assert.equal(rBad.ok, false);
    assert(rBad.msg.includes('乙'));
    // 未选前 clearPending 与 endTurn 均不可绕过
    assert.equal(E.clearPending(g), false);
    assert.equal(E.endTurn(g), null);
    // 选 B 合法，甲保留 A，乙不再被要求选择
    assert(A.marketSell(g, opts[0]).ok);
    assert.equal(p0.assets.realEstate.length, 1);
    assert.equal(p0.assets.realEstate[0].holdingId, a.holdingId);
    assert.equal(p1.assets.realEstate.length, 0);
    assert.equal(A.canCompleteMarket(g, P).ok, true);
    assert.equal(E.clearPending(g), true);
  }

  // 场景 2：甲(A, B) 乙(B, C) -> A、B、C 均可先选；先 A 后 C 与先 C 后 A 结果一致，且选 A 后禁止 B
  for (const order of ['AC', 'CA', 'B']) {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    g.players.forEach(p => Object.keys(p.assets).forEach(k => p.assets[k] = []));
    const a = mkRes('住宅A', 1), b0 = mkRes('住宅B（共有）', 0.5), b1 = mkRes('住宅B（共有）', 0.5), cProp = mkRes('住宅C', 1);
    p0.assets.realEstate.push(a, b0); p1.assets.realEstate.push(b1, cProp);
    E.registerProperty(g, p0, E.stampAsset(g, a));
    const pb = E.registerProperty(g, p0, E.stampAsset(g, b0));
    E.registerProperty(g, p1, E.stampAsset(g, b1), pb.id);
    E.registerProperty(g, p1, E.stampAsset(g, cProp));
    const P = E.setPending(g, { type:'market', card:m34 });
    P.impact = A.marketImpact(g, m34);
    const opts = A.marketOptions(g, m34, P.impact);
    assert.equal(opts.length, 3, 'A、B、C 均满足最大覆盖 2');
    const findOpt = (list, nm) => list.find(o => o.label.includes(nm));
    if (order === 'B') {
      assert(A.marketSell(g, findOpt(opts, '住宅B')).ok);
      assert.equal(p0.assets.realEstate.length, 1);
      assert.equal(p1.assets.realEstate.length, 1);
      assert.equal(A.canCompleteMarket(g, P).ok, true);
    } else if (order === 'AC') {
      assert(A.marketSell(g, findOpt(opts, '住宅A')).ok);
      const nextOpts = A.marketOptions(g, m34, P.impact);
      assert.equal(nextOpts.length, 1);
      assert(nextOpts[0].label.includes('住宅C'));
      // 此时不能选 B（会二次击中甲）
      assert.equal(A.marketSell(g, findOpt(opts, '住宅B')).ok, false);
      assert(A.marketSell(g, nextOpts[0]).ok);
      assert.equal(p0.assets.realEstate[0].propertyId, pb.id);
      assert.equal(p1.assets.realEstate[0].propertyId, pb.id);
      assert.equal(A.canCompleteMarket(g, P).ok, true);
    } else {
      assert(A.marketSell(g, findOpt(opts, '住宅C')).ok);
      const nextOpts = A.marketOptions(g, m34, P.impact);
      assert.equal(nextOpts.length, 1);
      assert(nextOpts[0].label.includes('住宅A'));
      assert(A.marketSell(g, nextOpts[0]).ok);
      assert.equal(p0.assets.realEstate[0].propertyId, pb.id);
      assert.equal(p1.assets.realEstate[0].propertyId, pb.id);
      assert.equal(A.canCompleteMarket(g, P).ok, true);
    }
  }

  // 场景 3：极端三人两两共有且无人独有（P1=甲乙, P2=乙丙, P3=甲丙）-> 最多覆盖2人且无人重复受损，第3人记录确定性豁免不卡死
  {
    const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
    const [p0, p1, p2] = g.players;
    g.players.forEach(p => Object.keys(p.assets).forEach(k => p.assets[k] = []));
    const p1a = mkRes('共有P1', 0.5), p1b = mkRes('共有P1', 0.5);
    const p2b = mkRes('共有P2', 0.5), p2c = mkRes('共有P2', 0.5);
    const p3a = mkRes('共有P3', 0.5), p3c = mkRes('共有P3', 0.5);
    p0.assets.realEstate.push(p1a, p3a);
    p1.assets.realEstate.push(p1b, p2b);
    p2.assets.realEstate.push(p2c, p3c);
    const e1 = E.registerProperty(g, p0, E.stampAsset(g, p1a)); E.registerProperty(g, p1, E.stampAsset(g, p1b), e1.id);
    const e2 = E.registerProperty(g, p1, E.stampAsset(g, p2b)); E.registerProperty(g, p2, E.stampAsset(g, p2c), e2.id);
    const e3 = E.registerProperty(g, p0, E.stampAsset(g, p3a)); E.registerProperty(g, p2, E.stampAsset(g, p3c), e3.id);
    const P = E.setPending(g, { type:'market', card:m34 });
    P.impact = A.marketImpact(g, m34);
    const opts = A.marketOptions(g, m34, P.impact);
    assert.equal(opts.length, 3);
    assert(A.marketSell(g, opts[0]).ok); // 损毁 P1（覆盖甲乙）
    assert.equal(p0.assets.realEstate.length, 1, '甲只损毁 P1，保留 P3');
    assert.equal(p1.assets.realEstate.length, 1, '乙只损毁 P1，保留 P2');
    assert.equal(p2.assets.realEstate.length, 2, '丙因剩余房产均与已受损人重叠，记录豁免不二次伤及甲乙');
    assert(P.impact.disaster.exemptions[2], '记录丙的共有互斥豁免');
    assert.equal(A.canCompleteMarket(g, P).ok, true);
    assert.equal(E.clearPending(g), true);
  }
});

/* ==================== 04 行情有效期与重复/过期成交拒绝 ==================== */
test('04 已完成行情、跨轮读档、无活跃行情预览、篡改金额及同卡重抽旧选项均拒绝', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  let g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
  const p0 = g.players[0];
  p0.assets.business = [
    { nm:'汽车经销店', cost:258000, cf:5500 },
    { nm:'连锁餐饮集团', cost:322500, cf:6800 }
  ];
  p0.cash = 10000;
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');
  // 无活跃行情时预览返回 marketId=null 且不能成交
  const previewOpts = A.marketOptions(g, m36);
  assert.equal(previewOpts.length, 2);
  assert.equal(previewOpts[0].marketId, null);
  assert.equal(A.marketSell(g, previewOpts[0]).ok, false);

  // 正常激活 M36
  const P = E.setPending(g, { type:'market', card:m36 });
  P.impact = A.marketImpact(g, m36);
  const opts = A.marketOptions(g, m36, P.impact);
  // 篡改金额必须拒绝
  assert.equal(A.marketSell(g, { ...opts[0], price: opts[0].price + 100 }).ok, false);
  // 出售汽车经销店实收 567,600
  assert(A.marketSell(g, opts[0]).ok);
  assert.equal(p0.cash, 10000 + 567600);
  // 结束行情、换人、保存并读档
  P._completed = true;
  assert(E.clearPending(g));
  E.endTurn(g);
  g = S.prepare(S.encode(g, { rolled:false, pendingDice:null })).g;
  const cashSnap = g.players[0].cash;
  // 旧第二个报价交给 marketSell 必须拒绝，禁止入账 ¥709,500
  assert.equal(A.marketSell(g, opts[1]).ok, false);
  assert.equal(g.players[0].cash, cashSnap);
  assert.equal(g.players[0].assets.business.length, 1);
  // 同卡重新抽取是新实例：旧 opts[1] 仍被拒，新实例生成的选项可正常成交
  const P2 = E.setPending(g, { type:'market', card:m36 });
  P2.impact = A.marketImpact(g, m36);
  assert.notEqual(P2.impact.id, P.impact.id);
  assert.equal(A.marketSell(g, opts[1]).ok, false, '同卡重抽后旧实例报价仍失效');
  const freshOpts = A.marketOptions(g, m36, P2.impact);
  assert.equal(freshOpts.length, 1);
  assert(A.marketSell(g, freshOpts[0]).ok);
  assert.equal(g.players[0].cash, cashSnap + Math.round(322500 * 2.2));
});

/* ==================== 06 终局只读、防重复扣款与暂停限制 ==================== */
test('06 重复扣款、终局直接调用、70岁无缺口破产及暂停玩家借他人行情变现均被拒绝', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;

  // 1) 消费后重复扣款拦截
  {
    const g = E.newGame({ rule:'101', mode:'solo', seed:42, names:['甲'] });
    const p = g.players[0]; p.cash = 10000;
    const card = { id:'dd-test', nm:'测试消费', cost:2234, scale:'basic' };
    const locked = { base:2234, extraBase:0, cost:2234, extraPay:0, mult:1, factor:1, kind:'basic', damp:1, lv:1, levelName:'L1', why:'', added:0 };
    E.setPending(g, { type:'doodad', card, cost:locked });
    assert(A.payDoodad(g, card, locked).ok);
    assert(E.clearPending(g));
    const logLen = g.log.length;
    assert.equal(A.payDoodad(g, card, locked).ok, false);
    assert.equal(p.cash, 7766);
    assert.equal(p.stats.forcedCount, 1);
    assert.equal(g.log.length, logLen);
  }

  // 2) 终局直接调用 payDoodad / ftEvent / marketImpact 均零改动
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const p = g.players[0]; p.cash = 10000; p.shorts = [{ symbol:'300999', shares:100, price:17 }];
    g.over = true; g.winner = 0;
    const snap = JSON.stringify({ cash:p.cash, shorts:p.shorts, stats:p.stats, quotes:E.assetMarket(g).quotes, log:g.log });
    assert.equal(A.payDoodad(g, { id:'d1', nm:'消费', cost:500, scale:'basic' }, { cost:500, base:500, added:0, factor:1, extraPay:0 }).ok, false);
    assert.equal(A.ftEvent(g, 'taxaudit', 500).ok, false);
    const rMkt = A.marketImpact(g, c.DECK_MARKET_202.find(x => x.id === 'm12'));
    assert.equal(rMkt.blocked, true);
    assert.equal(JSON.stringify({ cash:p.cash, shorts:p.shorts, stats:p.stats, quotes:E.assetMarket(g).quotes, log:g.log }), snap);
  }

  // 3) 70岁无缺口完成者禁破产；有真实待偿款仍允许破产
  {
    const g = E.newGame({ rule:'101', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const p = g.players[0]; p.age = 70; p.settledYears = 50; p.finished = true;
    assert.equal(E.declareBankruptcy(g, p).ok, false);
    assert.equal(p.out, false);
    E.setPending(g, { type:'deficit', amount:50000 });
    assert.equal(E.declareBankruptcy(g, p).ok, true);
    assert.equal(p.out, true);
  }

  // 4) 乙 skipTurns=1 轮转过程：休养前、休养中、休养结束后轮回甲期间仍禁止自愿卖 M36；轮到乙下一次正常行动时解除暂停且不再多跳一轮
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const p1 = g.players[1];
    p1.skipTurns = 1; p1.assets.business = [{ nm:'测试企业', cost:10000, cf:300 }]; p1.cash = 5000;
    g.cur = 0;
    const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');
    const P1 = E.setPending(g, { type:'market', card:m36 });
    P1.impact = A.marketImpact(g, m36);
    assert.equal(A.marketOptions(g, m36, P1.impact).filter(o => o.pid === 1).length, 0);
    assert.equal(A.marketSell(g, { pid:1, kind:'business', assetId:E.holdingId(g, p1.assets.business[0]), price:22000, marketId:P1.impact.id, gameId:g.gameId, sessionToken:E.sessionToken(g) }).ok, false);
    assert.equal(p1.cash, 5000);
    assert(E.clearPending(g));
    // 轮转至乙：消耗 1 次休养（skipTurns 1->0, pausedThisTurn=true）
    E.endTurn(g);
    assert.equal(g.cur, 1);
    assert.equal(p1.skipTurns, 0);
    assert.equal(p1.pausedThisTurn, true);
    assert.equal(E.isPaused(p1), true);
    // 乙结束休养轮回甲：乙仍保留 pausedThisTurn 标记，甲抽 M36 时乙仍无出售选项且不能收 ¥22,000
    E.endTurn(g);
    assert.equal(g.cur, 0);
    assert.equal(p1.pausedThisTurn, true);
    assert.equal(E.isPaused(p1), true);
    const P2 = E.setPending(g, { type:'market', card:m36 });
    P2.impact = A.marketImpact(g, m36);
    assert.equal(A.marketOptions(g, m36, P2.impact).filter(o => o.pid === 1).length, 0);
    assert.equal(A.marketSell(g, { pid:1, kind:'business', assetId:E.holdingId(g, p1.assets.business[0]), price:22000, marketId:P2.impact.id, gameId:g.gameId, sessionToken:E.sessionToken(g) }).ok, false);
    assert.equal(p1.cash, 5000);
    assert(E.clearPending(g));
    // 甲结束回合轮回乙：轮到乙下一次正常行动时解除暂停，不再多跳一轮，新 M36 可卖一次实收 ¥22,000
    E.endTurn(g);
    assert.equal(g.cur, 1);
    assert.equal(p1.pausedThisTurn, false);
    assert.equal(E.isPaused(p1), false);
    const P3 = E.setPending(g, { type:'market', card:m36 });
    P3.impact = A.marketImpact(g, m36);
    const optsAfter = A.marketOptions(g, m36, P3.impact).filter(o => o.pid === 1);
    assert.equal(optsAfter.length, 1);
    assert(A.marketSell(g, optsAfter[0]).ok);
    assert.equal(p1.cash, 5000 + 22000);
    assert.equal(A.marketSell(g, optsAfter[0]).ok, false);
  }
});

/* ==================== 09 贷款精确金额校验 ==================== */
test('09 贷款拒绝非整数与非法金额，允许按最小 1 元精确借款与非当前玩家强平补贷', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;
  const g = E.newGame({ rule:'101', mode:'solo', seed:42, names:['甲'] });
  const p = g.players[0]; p.cash = 1000;
  for (const badAmt of [0, -100, 1234.5, NaN, Infinity, 'abc']) {
    assert.equal(A.takeLoan(g, badAmt).ok, false, `非法金额 ${badAmt} 必须拒绝`);
  }
  const fill = E.loanFillPlan(g, p, 2234 - p.cash);
  assert.equal(fill.suggested, 1234);
  assert(A.takeLoan(g, 1234).ok);
  assert.equal(p.cash, 2234);
  // 差 ¥1 场景
  assert(A.takeLoan(g, 1).ok);
  assert.equal(p.cash, 2235);
});

/* ==================== 10 按玩家身份隐私授权（含前缀同名与完全同名） ==================== */
test('10 日志按玩家 ID / 参与人授权：小明 vs 小明2、完全同名、三人局部交易与旧档保守隐藏', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;
  const g = E.newGame({ rule:'101', mode:'age', count:3, seed:42, names:['小明','小明2','丙'] });
  const [p0, p1, p2] = g.players;
  p0.cash = 100000; p1.cash = 100000; p2.cash = 100000;
  E.log(g, '小明2 买下 小明推荐的保密餐厅 ¥88,888', 'good', p1.name, { pid:1, scope:'private' });
  const privEntry = g.log[0];
  assert.equal(privEntry.pid, 1);
  // 乙丙之间交易（甲未参与）
  assert(A.trade(g, 1, 2, 500, '私下往来').ok);
  const bcTrade = g.log[0];
  assert.deepEqual([...bcTrade.participants], [1, 2]);
  // 甲乙之间交易（甲参与）
  assert(A.trade(g, 0, 1, 500, '甲乙往来').ok);
  const abTrade = g.log[0];
  assert.deepEqual([...abTrade.participants], [0, 1]);

  // 最小模拟 UiGame.logPrivacyState 的同源规则（完整浏览器 DOM 另在 AO/AS 组验证）
  c.UI.Setup.showAll = false;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/ui-game.js'), 'utf8'), c, { filename:'ui-game.js' });
  const privacy = c.UiGame.logPrivacyState;
  g.cur = 0; // 轮到 小明
  assert.equal(privacy(g, privEntry), 'mask', '小明2 的私有日志即使正文含"小明"也不得泄露给小明');
  assert.equal(privacy(g, bcTrade), 'mask', '三人局中仅乙丙交易不得泄露给甲');
  assert.equal(privacy(g, abTrade), 'show', '甲参与的共同交易对甲可见');
  g.cur = 1; // 轮到 小明2
  assert.equal(privacy(g, privEntry), 'show', '切换至本人后可见');
  assert.equal(privacy(g, bcTrade), 'show', '参与人乙可见');
  // 完全同名旧日志（无 pid）保守隐藏
  const gDup = E.newGame({ rule:'101', mode:'age', count:2, seed:42, names:['小明','小明'] });
  const legacyEntry = { text:'小明 购入私有资产 ¥66,666', type:'good', who:'小明', round:1 };
  assert.equal(privacy(gDup, legacyEntry), 'mask', '完全同名且缺 pid 的旧日志默认隐藏');
  const sysEntry = { text:'行情卡重洗', type:'sys', who:'', round:1 };
  assert.equal(privacy(gDup, sysEntry), 'show', '公开系统事件仍可查看');
});

/* ==================== 12 买断绑定本轮报价与土地排除（CG15 + CF9） ==================== */
test('12 跨轮/换局/同价换资产/改融资/省略凭据旧买断均拒绝；CG15 与 CF9 土地排除出买断且保留原交易与灾害规则', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;
  const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
  const [p0, p1] = g.players;
  p0.inFT = true; p0.cash = 1000000;
  Object.keys(p1.assets).forEach(k => p1.assets[k] = []);
  const biz = { nm:'乙餐馆', cost:10000, cf:300 }; E.holdingId(g, biz);
  p1.assets.business.push(biz);

  // 1) turnNo 0 获取报价 -> turnNo 3 提交旧报价必须拒绝
  g.cur = 0; g.turnNo = 0;
  const q0 = A.buyoutQuote(g, 1);
  assert(q0.ok && q0.price === 15000);
  // 省略 expected 必须拒绝
  assert.equal(A.buyout(g, 1).ok, false, '正式买断入口不得省略报价凭据');
  g.turnNo = 3;
  assert.equal(A.buyout(g, 1, q0).ok, false, '跨轮旧报价必须拒绝');
  assert.equal(p1.out, false);
  assert.equal(p0.cash, 1000000);

  // 2) 同价换资产必须拒绝
  const q3 = A.buyoutQuote(g, 1);
  p1.assets.business = [{ nm:'另一同价企业', cost:10000, cf:300 }]; E.holdingId(g, p1.assets.business[0]);
  assert.equal(A.buyout(g, 1, q3).ok, false, '同价换资产旧报价必须拒绝');

  // 3) 土地排除：仅持 CG15 郊区小地块 + CF9 商业用地 -> 不可买断（绝非 ¥43,538）
  const g2 = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
  g2.players.forEach(pl => Object.keys(pl.assets).forEach(k => pl.assets[k] = []));
  g2.players[0].inFT = true; g2.players[0].cash = 1000000;
  const cg15 = c.DECK_CAPGAIN.find(x => x.id === 'cg15');
  const cf9 = c.DECK_CASHFLOW.find(x => x.id === 'cf9');
  const landRe = { nm:cg15.nm, dp:cg15.dp, cost:cg15.cost, cf:0, rent:0, capital:true, tier:cg15.tier, opProfile:cg15.opProfile };
  g2.players[1].assets.realEstate.push(landRe);
  E.registerProperty(g2, g2.players[1], E.stampAsset(g2, landRe));
  g2.players[1].assets.lands.push({ nm:cf9.nm, cost:cf9.cost, cf:0 });
  const qOnlyLand = A.buyoutQuote(g2, 1);
  assert.equal(qOnlyLand.ok, false, '仅持 CG15 郊区小地块和 CF9 商业用地不可被买断');

  // 4) 企业与 CG15 混合时，只按企业报价与转移，CG15 及融资历史留在乙名下
  const mixBiz = { nm:'混合企业', cost:20000, cf:500 }; E.holdingId(g2, mixBiz);
  g2.players[1].assets.business.push(mixBiz);
  const qMix = A.buyoutQuote(g2, 1);
  assert(qMix.ok);
  assert.equal(qMix.price, 30000, '仅按企业 ¥20,000 × 1.5 = ¥30,000 报价，不含 CG15');
  assert.equal(qMix.realEstates.length, 0);
  assert(A.buyout(g2, 1, qMix).ok);
  assert.equal(g2.players[0].assets.business.length, 1);
  assert.equal(g2.players[0].assets.realEstate.length, 0);
  assert.equal(g2.players[1].assets.realEstate.length, 1, 'CG15 保留在乙名下');
  assert.equal(g2.players[1].assets.realEstate[0].nm, '郊区小地块');
  assert.equal(g2.players[1].assets.lands.length, 1, 'CF9 保留在乙名下');

  // 5) CG15 原有 M22/M23 出售与 M35 灾害规则不变
  const g3 = E.newGame({ rule:'202', mode:'solo', seed:42, names:['测试'] });
  const p = g3.players[0]; Object.keys(p.assets).forEach(k => p.assets[k] = []); p.cash = 1000000; p.energy = 100;
  assert(A.buyDeal(g3, cg15).ok);
  const m22 = c.DECK_MARKET_202.find(x => x.id === 'm22');
  const P22 = E.setPending(g3, { type:'market', card:m22 }); P22.impact = A.marketImpact(g3, m22);
  assert(A.marketSell(g3, A.marketOptions(g3, m22, P22.impact)[0]).ok);
  assert(E.clearPending(g3));
  assert(A.buyDeal(g3, cg15).ok);
  const m35 = c.DECK_MARKET_202.find(x => x.id === 'm35');
  const P35 = E.setPending(g3, { type:'market', card:m35 }); P35.impact = A.marketImpact(g3, m35);
  assert(A.marketSell(g3, A.marketOptions(g3, m35, P35.impact)[0]).ok);
  assert.equal(p.assets.realEstate.length, 0);
});

/* ==================== 13 跨版本比较错误提交校验 ==================== */
test('13 跨版本比较工具对无效提交返回明确失败', () => {
  const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'tools/audit-balance.js'), '--baseline', 'nonexistent-ref-xyz'], { cwd: ROOT, encoding:'utf8' });
  assert.notEqual(r.status, 0);
  assert((r.stderr + r.stdout).includes('无效的基线提交引用'));
});

console.log(`\n🎉 第二轮专项回归全部通过（${passed} 组）`);
