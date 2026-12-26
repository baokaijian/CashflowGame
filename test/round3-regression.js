/* 第三轮专项回归测试：覆盖 T1–T9 全部核心需求、拒绝与成功对照、边界与旧档兼容 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function loadEnv() {
  const c = vm.createContext({
    console,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    JSON,
    Set,
    Map,
    WeakMap,
    RegExp,
    Error,
    isFinite,
    isNaN,
    parseInt,
    parseFloat
  });
  c.window = c;
  c.UI = {
    $: () => null,
    $$: () => [],
    esc: s => String(s == null ? '' : s),
    money: n => '¥' + Math.round(n || 0).toLocaleString('en-US'),
    pct: n => Math.round((n || 0) * 100) + '%',
    Setup: { showAll: true },
    openModal() {},
    closeModal() {},
    toast() {}
  };
  for (const f of ['data-careers', 'data-board', 'data-cards-101', 'data-cards-202', 'engine', 'engine-actions', 'save-state', 'ui-summary']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', `${f}.js`), 'utf8'), c);
  }
  return c;
}

let passed = 0;
function test(name, fn) {
  fn();
  console.log('✅ ' + name);
  passed++;
}

/* ==================== T1 · 06 现金转账必须按确认金额执行一次 ==================== */
test('T1 现金转账拒绝全部非法与超额输入、零改动；合法转账按精确金额守恒执行', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;
  const invalidInputs = [
    -1000, 0, 0.5, '', null, undefined, 10001, 15000,
    NaN, Infinity, -Infinity, '1000', Number.MAX_SAFE_INTEGER + 1
  ];
  for (const bad of invalidInputs) {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    p0.cash = 10000; p1.cash = 500;
    const snap = JSON.stringify({ c0:p0.cash, c1:p1.cash, log:g.log.length });
    const r = A.trade(g, 0, 1, bad, '玩家协商');
    assert.equal(r.ok, false, `非法金额 ${String(bad)} 必须拒绝`);
    assert.equal(JSON.stringify({ c0:p0.cash, c1:p1.cash, log:g.log.length }), snap, `拒绝 ${String(bad)} 后状态必须零改动`);
  }

  // 拒绝自己转自己、出局、终龄、暂停、终局
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    p0.cash = 10000; p1.cash = 500;
    assert.equal(A.trade(g, 0, 0, 100, '自转').ok, false);
    p1.pausedThisTurn = true;
    assert.equal(A.trade(g, 0, 1, 100, '对方暂停').ok, false);
    p1.pausedThisTurn = false; p1.out = true;
    assert.equal(A.trade(g, 0, 1, 100, '对方出局').ok, false);
    p1.out = false; p1.finished = true;
    assert.equal(A.trade(g, 0, 1, 100, '对方终龄').ok, false);
    p1.finished = false; g.over = true;
    assert.equal(A.trade(g, 0, 1, 100, '终局').ok, false);
    assert.equal(p0.cash, 10000); assert.equal(p1.cash, 500);
  }

  // 合法转账：¥1,000、¥1、全部可用余额、再次主动发起同额转账
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    p0.cash = 10000; p1.cash = 500;
    const logs0 = g.log.length;
    assert.equal(A.trade(g, 0, 1, 1000, '玩家协商').ok, true);
    assert.equal(p0.cash, 9000); assert.equal(p1.cash, 1500);
    assert.equal(g.log.length, logs0 + 1);
    assert.equal(g.log[0].scope, 'shared');
    assert.deepEqual(Array.from(g.log[0].participants), [0, 1]);

    // 再次主动发起同额转账
    assert.equal(A.trade(g, 0, 1, 1000, '玩家协商').ok, true);
    assert.equal(p0.cash, 8000); assert.equal(p1.cash, 2500);

    // 转 ¥1
    assert.equal(A.trade(g, 0, 1, 1, '玩家协商').ok, true);
    assert.equal(p0.cash, 7999); assert.equal(p1.cash, 2501);

    // 转全部可用余额
    assert.equal(A.trade(g, 0, 1, 7999, '玩家协商').ok, true);
    assert.equal(p0.cash, 0); assert.equal(p1.cash, 10500);
    assert.equal(p0.cash + p1.cash, 10500);
  }
});

/* ==================== T2 · 06 暂停解除时点与多人合购 ==================== */
test('T2 暂停在轮到本人下一次正常行动时解除（含 skipTurns=2 / 三人 / 存档恢复 / 单人休养），不误拦强平与灾害', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;
  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');

  // skipTurns=2 三人轮转 + 暂停中保存恢复
  {
    const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
    const p1 = g.players[1];
    p1.skipTurns = 2;
    p1.assets.business = [{ nm:'测试企业', cost:10000, cf:300 }];
    p1.cash = 5000;
    g.cur = 0;

    // 第 1 轮甲行动：乙 skipTurns=2 不可卖
    assert.equal(E.isPaused(p1), true);
    // 甲 -> 乙（消耗第 1 次休养，skipTurns=1, pausedThisTurn=true）
    E.endTurn(g);
    assert.equal(g.cur, 1); assert.equal(p1.skipTurns, 1); assert.equal(p1.pausedThisTurn, true);
    // 乙 -> 丙 -> 甲（仍暂停）
    E.endTurn(g); assert.equal(g.cur, 2); assert.equal(E.isPaused(p1), true);
    E.endTurn(g); assert.equal(g.cur, 0); assert.equal(E.isPaused(p1), true);
    // 甲 -> 乙（消耗第 2 次休养，skipTurns=0, pausedThisTurn=true）
    E.endTurn(g); assert.equal(g.cur, 1); assert.equal(p1.skipTurns, 0); assert.equal(p1.pausedThisTurn, true);
    // 乙结束最后一次休养 -> 丙：乙仍保留 pausedThisTurn=true
    E.endTurn(g); assert.equal(g.cur, 2); assert.equal(p1.pausedThisTurn, true); assert.equal(E.isPaused(p1), true);

    // 暂停中存档恢复后仍保持 pausedThisTurn=true
    const restored = S.prepare(S.encode(g, { rolled:false, pendingDice:null }, false)).g;
    const rp1 = restored.players[1];
    assert.equal(restored.cur, 2);
    assert.equal(rp1.pausedThisTurn, true);
    assert.equal(E.isPaused(rp1), true);
    const Pm = E.setPending(restored, { type:'market', card:m36 });
    Pm.impact = A.marketImpact(restored, m36);
    assert.equal(A.marketOptions(restored, m36, Pm.impact).filter(o => o.pid === 1).length, 0);
    assert.equal(A.marketSell(restored, { pid:1, kind:'business', assetId:E.holdingId(restored, rp1.assets.business[0]), price:22000, marketId:Pm.impact.id, gameId:restored.gameId }).ok, false);
    assert.equal(rp1.cash, 5000);
    assert(E.clearPending(restored));

    // 丙 -> 甲（仍暂停）
    E.endTurn(restored); assert.equal(restored.cur, 0); assert.equal(E.isPaused(rp1), true);
    // 甲 -> 乙：轮到乙下一次正常行动，正式解除暂停，不再多跳一轮
    E.endTurn(restored);
    assert.equal(restored.cur, 1);
    assert.equal(rp1.pausedThisTurn, false);
    assert.equal(E.isPaused(rp1), false);
    const Pm2 = E.setPending(restored, { type:'market', card:m36 });
    Pm2.impact = A.marketImpact(restored, m36);
    const opts = A.marketOptions(restored, m36, Pm2.impact).filter(o => o.pid === 1);
    assert.equal(opts.length, 1);
    assert(A.marketSell(restored, opts[0]).ok);
    assert.equal(rp1.cash, 27000);
  }

  // 单人休养结束后下一轮立即解除暂停
  {
    const g = E.newGame({ rule:'101', mode:'solo', seed:42, names:['单人'] });
    const p = g.players[0];
    p.skipTurns = 1;
    E.endTurn(g); // 进入休养回合
    assert.equal(p.skipTurns, 0); assert.equal(p.pausedThisTurn, true);
    E.endTurn(g); // 结束休养回合 -> 立即轮回本人并解除暂停
    assert.equal(p.pausedThisTurn, false); assert.equal(E.isPaused(p), false);
  }

  // 暂停不误拦强制平仓补款 / 灾害必选
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    g.players.forEach(pl => { pl.assets.realEstate = []; });
    const p1 = g.players[1];
    p1.pausedThisTurn = true;
    p1.cash = 10000;
    p1.assets.realEstate = [{ nm:'受灾住宅', dp:50000, cost:100000, rent:500, cf:300, tier:'res' }];
    E.registerProperty(g, p1, E.stampAsset(g, p1.assets.realEstate[0]));
    const m34 = c.DECK_MARKET_202.find(x => x.id === 'm34');
    const P = E.setPending(g, { type:'market', card:m34 });
    P.impact = A.marketImpact(g, m34);
    const dOpts = A.marketOptions(g, m34, P.impact).filter(o => o.owners.includes(1));
    assert.equal(dOpts.length, 1);
    assert(A.marketSell(g, dOpts[0]).ok, '暂停玩家仍须允许完成必选灾害损失');
    assert(E.clearPending(g));
    E.queueCashDebt(g, { pid:1, amount:5000, totalLoss:5000, cashUsed:0, reason:'强平补款', title:'强平补款', source:'short-cover' });
    E.activatePendingDebt(g);
    assert(A.payCashDebt(g, g.pending.debtId).ok, '暂停玩家仍须允许本人清偿强平欠款');
  }
});

test('T2 202 多人合购集中于动作层：休养/失格/重复/缺钱/缺精力整笔拒扣不降级，合法合购金额与权益精确守恒', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  assert(cf1 && cf1.joint, 'CF1 必须是支持联合购买的房产卡');

  // 1) 乙正在休养 -> 重放出资 ¥100,000 整笔拒绝，绝不扣款也不降级甲独购
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    p0.cash = 999999; p1.cash = 765432; p0.energy = 100; p1.energy = 100;
    p1.pausedThisTurn = true;
    E.setPending(g, { type:'opportunity202', deal:cf1, choices:['capgain','cashflow'], flow:{ version:1, cards:{ cashflow:cf1 }, view:'deal', decision:null, marketDone:true } });
    const snap = JSON.stringify({ c0:p0.cash, c1:p1.cash, e0:p0.energy, e1:p1.energy, re0:p0.assets.realEstate.length, re1:p1.assets.realEstate.length });
    const r = A.buyDealJoint(g, cf1, [{ id:1, amt:100000 }]);
    assert.equal(r.ok, false);
    assert.equal(JSON.stringify({ c0:p0.cash, c1:p1.cash, e0:p0.energy, e1:p1.energy, re0:p0.assets.realEstate.length, re1:p1.assets.realEstate.length }), snap);
    assert.equal(p1.cash, 765432);
    assert.equal(g.pending.flow.decision, null);

    // 2) 重复参与者、三人中一人不合格（余额不足 / 精力不足）-> 其他人绝不先扣
    p1.pausedThisTurn = false;
    assert.equal(A.buyDealJoint(g, cf1, [{ id:1, amt:50000 }, { id:1, amt:50000 }]).ok, false);
    assert.equal(A.buyDealJoint(g, cf1, [{ id:0, amt:100000 }]).ok, false);
    assert.equal(A.buyDealJoint(g, cf1, [{ id:1, amt:0 }]).ok, false);
    assert.equal(A.buyDealJoint(g, cf1, [{ id:1, amt:100000.5 }]).ok, false);
    assert.equal(A.buyDealJoint(g, cf1, [{ id:1, amt:cf1.dp }]).ok, false, '合作方出资不可达到全部首付');
    assert.equal(p0.cash, 999999); assert.equal(p1.cash, 765432);

    // 3) 恢复后合法合购一次：乙余额 ¥665,432，首付/份额/总价/融资/租金/现金流精确守恒，同一 propertyId
    const beforeRe0 = p0.assets.realEstate.length, beforeRe1 = p1.assets.realEstate.length;
    const okR = A.buyDealJoint(g, cf1, [{ id:1, amt:100000 }]);
    assert.equal(okR.ok, true, okR.msg);
    assert.equal(p1.cash, 665432);
    assert.equal(p0.cash, 999999 - (cf1.dp - 100000));
    const h0 = p0.assets.realEstate[beforeRe0], h1 = p1.assets.realEstate[beforeRe1];
    assert.equal(h0.propertyId, h1.propertyId);
    assert.equal(h0.dp + h1.dp, cf1.dp);
    assert(Math.abs(h0.share + h1.share - 1) < 1e-12);
    assert.equal(h0.cost + h1.cost, cf1.cost);
    assert.equal(E.projectDebt(h0) + E.projectDebt(h1), cf1.cost - cf1.dp);
    assert.equal(h0.rent + h1.rent, cf1.capital ? 0 : (cf1.rent || 0));
    assert.equal(h0.cf + h1.cf, cf1.capital ? 0 : (cf1.cf || 0));
    // 不可重复买入
    assert.equal(A.buyDealJoint(g, cf1, [{ id:1, amt:100000 }]).ok, false);
  }

  // 三人合购中丙精力不足 -> 甲乙均零扣款；恢复精力后合法成交一次
  {
    const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
    g.players.forEach(p => { p.cash = 999999; p.energy = 100; });
    const P = E.setPending(g, { type:'opportunity202', p:0, choices:['capgain','cashflow'], deal:cf1, deckName:'cashflow' });
    A.opportunityState(g);
    P.flow.view = 'deal';
    g.players[2].energy = 1;
    const snap = g.players.map(p => [p.cash, p.energy, p.assets.realEstate.length]);
    const rLow = A.buyDealJoint(g, cf1, [{ id:1, amt:50000 }, { id:2, amt:50000 }]);
    assert.equal(rLow.ok, false);
    assert(rLow.msg.includes('精力'), `应因精力不足拒绝，而非缺少机会待办：${rLow.msg}`);
    assert.deepEqual(g.players.map(p => [p.cash, p.energy, p.assets.realEstate.length]), snap);
    // 补足精力后同场合法成交一次
    g.players[2].energy = 100;
    const rOk = A.buyDealJoint(g, cf1, [{ id:1, amt:50000 }, { id:2, amt:50000 }]);
    assert.equal(rOk.ok, true, rOk.msg);
    assert.equal(g.players[0].cash, 999999 - (cf1.dp - 100000));
    assert.equal(g.players[1].cash, 999999 - 50000);
    assert.equal(g.players[2].cash, 999999 - 50000);
  }
});

/* ==================== T3 · 06 Engine.prepay 终局只读 & Act.ftEvent 锁定校验 ==================== */
test('T3 Engine.prepay 终局/出局/暂停/终龄直调拒绝，正常回合合法成功；Act.ftEvent 严格绑定锁定待办不重复扣款', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;

  // 1) Engine.prepay 终局直调拒绝 vs 正常回合成功
  {
    const g = E.newGame({ rule:'101', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const p = g.players[0];
    p.cash = 10000; p.liabs.bank = 1000; E.ensureLoans(p);
    g.over = true;
    assert.equal(E.prepay(g, p, 'bank', 500).ok, false);
    assert.equal(p.cash, 10000); assert.equal(p.liabs.bank, 1000);

    g.over = false; p.pausedThisTurn = true;
    assert.equal(E.prepay(g, p, 'bank', 500).ok, false);
    p.pausedThisTurn = false; p.out = true;
    assert.equal(E.prepay(g, p, 'bank', 500).ok, false);
    p.out = false; p.age = 70; p.finished = true;
    assert.equal(E.prepay(g, p, 'bank', 500).ok, false);
    assert.equal(p.cash, 10000); assert.equal(p.liabs.bank, 1000);

    // 正常回合合法提前还款
    p.age = 25; p.finished = false;
    const okR = E.prepay(g, p, 'bank', 500);
    assert.equal(okR.ok, true);
    assert.equal(p.cash, 9500); assert.equal(p.liabs.bank, 500);
  }

  // 2) Act.ftEvent 严格校验锁定待办、拒绝篡改与清除后重放、允许补贷后重试与新事件
  {
    const g = E.newGame({ rule:'202', mode:'solo', seed:42, names:['甲'] });
    const p = g.players[0];
    p.inFT = true; p.cash = 10000;
    const ev = c.FT_EVENTS.taxaudit;
    E.setPending(g, { type:'ftEvent', key:'taxaudit', ev, amount:1000 });

    // 篡改金额 / 错误 key 必须拒绝
    assert.equal(A.ftEvent(g, 'taxaudit', 500).ok, false);
    assert.equal(A.ftEvent(g, 'divorce', 1000).ok, false);
    assert.equal(p.cash, 10000); assert.equal(p.stats.forcedCount, 0);

    // 合法支付一次
    assert.equal(A.ftEvent(g, 'taxaudit', 1000).ok, true);
    assert.equal(p.cash, 9000);
    assert.equal(p.stats.forcedCount, 1);
    assert.equal(p.stats.forcedTotal, 1000);

    // 同待办重放、读档后重放、清除后重放均拒绝
    assert.equal(A.ftEvent(g, 'taxaudit', 1000).ok, false);
    const restored = S.prepare(S.encode(g, { rolled:false, pendingDice:null }, false)).g;
    assert.equal(A.ftEvent(restored, 'taxaudit', 1000).ok, false);
    assert.equal(restored.players[0].cash, 9000);
    assert(E.clearPending(g));
    assert.equal(A.ftEvent(g, 'taxaudit', 1000).ok, false);
    assert.equal(p.cash, 9000);

    // 现金不足 -> 补贷后重试成功（携带新待办 pendingId 身份）
    p.cash = 200;
    const P2 = E.setPending(g, { type:'ftEvent', key:'taxaudit', ev, amount:1000 });
    const shortR = A.ftEvent(g, 'taxaudit', 1000, P2.pendingId);
    assert.equal(shortR.ok, false);
    assert.equal(shortR.shortfall, 800);
    assert.equal(p.cash, 200);
    assert(A.takeLoan(g, 800).ok);
    assert.equal(A.ftEvent(g, 'taxaudit', 1000, P2.pendingId).ok, true);
    assert.equal(p.cash, 0);
    assert.equal(p.stats.forcedCount, 2);
  }
});

/* ==================== T4 · 04/01 预览不跳过强平、M29 单次生效、旧档区分 ==================== */
test('T4 M12 预览零副作用且不可绕过强平；M29 同次行情只调一次租金（¥2,688→¥2,150），下次新抽才降至 ¥1,720', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState;

  // 1) M12 预览不改账、不造假完成态，正式强平前 canCompleteMarket / clearPending 拒绝
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const p0 = g.players[0];
    E.recordQuote(g, 'stocks', { symbol:'300999' }, 17, '测试');
    p0.cash = 4820; p0.energy = 100; p0.shorts = [{ symbol:'300999', shares:1000, price:17 }];
    const m12 = c.DECK_MARKET_202.find(x => x.id === 'm12');
    const P = E.setPending(g, { type:'market', card:m12 });

    const beforePreview = JSON.stringify({ cash:p0.cash, shorts:p0.shorts, debts:g.pendingDebts, impact:P.impact });
    A.marketOptions(g, m12); // 纯预览
    assert.equal(JSON.stringify({ cash:p0.cash, shorts:p0.shorts, debts:g.pendingDebts, impact:P.impact }), beforePreview, '预览不能改账或写入虚假 impact');
    assert.equal(A.canCompleteMarket(g, P).ok, false);
    assert.equal(E.clearPending(g), false);
    assert.equal(E.endTurn(g), null);

    // 正式执行强平一次
    const imp = A.marketImpact(g, m12);
    assert.equal(imp.applied, true);
    assert.equal(p0.cash, 0);
    assert.equal(p0.shorts.length, 0);
    assert.equal(E.pendingDebts(g).length, 1);
    assert.equal(E.pendingDebts(g)[0].amount, 53180);

    // 重复调用 marketImpact & 保存恢复不重复登记欠款
    A.marketImpact(g, m12);
    assert.equal(E.pendingDebts(g).length, 1);
    const restored = S.prepare(S.encode(g, { rolled:false, pendingDice:null }, false)).g;
    assert.equal(E.pendingDebts(restored).length, 1);
    assert.equal(E.pendingDebts(restored)[0].amount, 53180);
  }

  // 2) M29 租金波动同一次行情只调一次（2688 -> 2150），重入/预览/读档不变；下一次真实抽取降至 1720
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const [p0, p1] = g.players;
    g.players.forEach(pl => { pl.assets.realEstate = []; });
    const re0 = { nm:'共有测试房（共有）', dp:100000, cost:200000, rent:1344, cf:900, share:0.5, joint:true, financingRate:0.0041 };
    const re1 = { nm:'共有测试房（共有）', dp:100000, cost:200000, rent:1344, cf:900, share:0.5, joint:true, financingRate:0.0041 };
    p0.assets.realEstate.push(re0); p1.assets.realEstate.push(re1);
    const prop = E.registerProperty(g, p0, E.stampAsset(g, re0));
    E.registerProperty(g, p1, E.stampAsset(g, re1), prop.id);
    assert.equal(prop.rent, 2688);

    const m29 = c.DECK_MARKET_202.find(x => x.id === 'm29');
    const P1 = E.setPending(g, { type:'market', card:m29 });
    assert.equal(E.clearPending(g), false, 'M29 正式结算前不可清待办');
    const imp1 = A.marketImpact(g, m29);
    assert.equal(prop.rent, 2150);
    const idxAfter1 = g.market.realEstate;
    // 重复调用、预览、读档均保持 2150
    A.marketImpact(g, m29);
    A.marketOptions(g, m29, imp1);
    assert.equal(prop.rent, 2150);
    assert.equal(g.market.realEstate, idxAfter1);
    const r1 = S.prepare(S.encode(g, { rolled:false, pendingDice:null }, false)).g;
    A.marketImpact(r1, r1.pending.card);
    assert.equal(E.assetMarket(r1).properties[prop.id].rent, 2150);
    assert(E.clearPending(g));

    // 同卡下一次真实抽取（202 机会内行情）降至 1720
    const P2 = E.setPending(g, { type:'opportunity202', market:m29, choices:['capgain','cashflow'], flow:{ version:1, cards:{}, view:'choices', decision:null, marketDone:false } });
    A.marketImpact(g, m29);
    assert.equal(prop.rent, 1720);
    A.marketImpact(g, m29);
    assert.equal(prop.rent, 1720, '202 机会内重入不重复降租');
  }

  // 3) 旧存档无 applied 字段：区分已结算 vs 空壳未结算
  {
    const g = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const p0 = g.players[0];
    p0.shorts = [{ symbol:'300999', shares:100, price:17 }];
    const m12 = c.DECK_MARKET_202.find(x => x.id === 'm12');
    E.setPending(g, { type:'market', card:m12, impact:{ id:'mkt-legacy', forced:[], shortfalls:[], options:[], note:'' } });
    const d1 = S.prepare(S.encode(g, { rolled:false, pendingDice:null }, false)).g;
    assert.equal(d1.pending.impact.applied, false);
    assert.equal(d1.pending.impact.legacyInferred, 'unsettled');

    const g2 = E.newGame({ rule:'202', mode:'age', count:2, seed:42, names:['甲','乙'] });
    const m29 = c.DECK_MARKET_202.find(x => x.id === 'm29');
    E.setPending(g2, { type:'market', card:m29, impact:{ id:'mkt-legacy2', forced:[], shortfalls:[], options:[], note:'全体出租房产租金收入 -20%' } });
    const d2 = S.prepare(S.encode(g2, { rolled:false, pendingDice:null }, false)).g;
    assert.equal(d2.pending.impact.applied, true);
    assert.equal(d2.pending.impact.legacyInferred, 'settled');
  }
});

/* ==================== T5 · 04/12 行情与买断凭据必须属于本局 ==================== */
test('T5 同种子/独立JS环境/无gameId旧档的行情与买断凭据均严格隔离本局，不影响固定种子复现', () => {
  const c1 = loadEnv(), c2 = loadEnv();
  const m36 = c1.DECK_MARKET_202.find(x => x.id === 'm36');

  // 1) 同种子、同轮次、同持仓两局：M36 甲局报价不能拿到乙局成交
  {
    const gA = c1.Engine.newGame({ rule:'202', mode:'age', count:2, seed:144, names:['甲','乙'] });
    const gB = c2.Engine.newGame({ rule:'202', mode:'age', count:2, seed:144, names:['甲','乙'] });
    assert.notEqual(gA.gameId, gB.gameId, '两个独立 JS 环境同种子首局必须拥有不同 gameId');
    // 确认固定种子洗牌与开局结果完全一致（gameId 不扰动游戏 RNG）
    assert.equal(gA.players[0].job.name, gB.players[0].job.name);
    assert.equal(gA.decks.market.draw[0].id, gB.decks.market.draw[0].id);

    for (const [ctx, g] of [[c1, gA], [c2, gB]]) {
      g.players[0].cash = 10000;
      g.players[0].assets.business = [
        { nm:'店1', cost:258000, cf:1000 },
        { nm:'店2', cost:322500, cf:1200 }
      ];
      ctx.Engine.setPending(g, { type:'market', card:m36 });
      g.pending.impact = ctx.Act.marketImpact(g, m36);
    }
    const optsA = c1.Act.marketOptions(gA, m36, gA.pending.impact);
    assert.equal(optsA[0].price, 567600);
    // 跨局提交甲局报价到乙局必须拒绝
    assert.equal(c2.Act.marketSell(gB, optsA[0]).ok, false);
    assert.equal(gB.players[0].cash, 10000);
    assert.equal(gB.players[0].assets.business.length, 2);
    // 乙局本局新报价正常成交 ¥567,600
    const optsB = c2.Act.marketOptions(gB, m36, gB.pending.impact);
    assert.equal(c2.Act.marketSell(gB, optsB[0]).ok, true);
    assert.equal(gB.players[0].cash, 10000 + 567600);
    // 结束、换人、读档后旧第二笔不能再入账 ¥709,500
    assert(c2.Engine.clearPending(gB));
    c2.Engine.endTurn(gB);
    const restoredB = c2.SaveState.prepare(c2.SaveState.encode(gB, { rolled:false, pendingDice:null }, false)).g;
    assert.equal(c2.Act.marketSell(restoredB, optsB[1]).ok, false);
    assert.equal(restoredB.players[0].cash, 10000 + 567600);
  }

  // 2) 独立 JS 环境（种子 144 vs 255、144 vs 144）+ 两份缺 gameId 旧档迁移：跨局买断 ¥15,000 必须拒绝
  for (const [seedA, seedB, legacyMode] of [[144, 255, false], [144, 144, false], [144, 144, true]]) {
    const envA = loadEnv(), envB = loadEnv();
    const gA = envA.Engine.newGame({ rule:'202', mode:'age', count:3, seed:seedA, names:['甲','乙','丙'] });
    const gB = envB.Engine.newGame({ rule:'202', mode:'age', count:3, seed:seedB, names:['甲','乙','丙'] });
    if (legacyMode) {
      delete gA.gameId;
      delete gB.gameId;
      envA.Engine.migrateTime(gA);
      envB.Engine.migrateTime(gB);
    }
    assert.notEqual(gA.gameId, gB.gameId);
    for (const [env, g] of [[envA, gA], [envB, gB]]) {
      g.players.forEach(p => { Object.keys(p.assets).forEach(k => p.assets[k] = []); });
      g.players[0].inFT = true; g.players[0].cash = 1000000;
      g.players[1].cash = 0; g.players[1].assets.business = [{ nm:'同号小店', cost:10000, cf:300, holdingId:'h-fixed-1' }];
    }
    const qA = envA.Act.buyoutQuote(gA, 1);
    assert.equal(qA.ok, true); assert.equal(qA.price, 15000);
    // 跨局提交必须拒绝
    assert.equal(envB.Act.buyout(gB, 1, qA).ok, false);
    assert.equal(gB.players[0].cash, 1000000);
    assert.equal(gB.players[1].cash, 0);
    assert.equal(gB.players[1].out, false);
    // 本局新报价成交一次
    const qB = envB.Act.buyoutQuote(gB, 1);
    assert.equal(envB.Act.buyout(gB, 1, qB).ok, true);
    assert.equal(gB.players[0].cash, 985000);
    assert.equal(gB.players[1].cash, 15000);
    assert.equal(gB.players[1].out, true);
  }
});

/* ==================== T6 · 03 终龄排名与共有灾害分开核算 ==================== */
test('T6 终龄结算锁定排名净资产不受后续共有灾害改写，共有实体仍彻底损毁，覆盖恢复/平局/破产/旧档兼容', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act, S = c.SaveState, Su = c.UiSummary;
  const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
  const [p0, p1, p2] = g.players;
  g.players.forEach(pl => {
    Object.keys(pl.assets).forEach(k => pl.assets[k] = []);
    E.LOAN_KEYS.forEach(k => pl.liabs[k] = 0);
    E.ensureLoans(pl);
  });

  // 甲乙共有住宅：甲首付 ¥193,500，总价 ¥387,000（净权益 ¥193,500），另背负债使甲 70 岁净资产为 -¥43,182
  const b0 = { nm:'共有学区住宅（共有）', dp:193500, cost:387000, projectDebt:193500, rent:2000, cf:1200, share:0.5, joint:true, tier:'res' };
  const b1 = { nm:'共有学区住宅（共有）', dp:193500, cost:387000, projectDebt:193500, rent:2000, cf:1200, share:0.5, joint:true, tier:'res' };
  p0.assets.realEstate.push(b0); p1.assets.realEstate.push(b1);
  const prop = E.registerProperty(g, p0, E.stampAsset(g, b0));
  E.registerProperty(g, p1, E.stampAsset(g, b1), prop.id);
  p0.cash = 0; p0.liabs.home = 236682; E.ensureLoans(p0);
  assert.equal(E.netWorth(p0), -43182);

  // 丙终龄净资产 -¥120,000（介于 -43,182 与 -236,682 之间）；乙更低 -¥300,000
  p2.cash = 0; p2.liabs.home = 120000; E.ensureLoans(p2);
  p1.cash = 0; p1.liabs.home = 493500; E.ensureLoans(p1);
  assert.equal(E.netWorth(p2), -120000);
  assert.equal(E.netWorth(p1), -300000);

  // 甲到 70 岁正常结束回合 -> 锁定终龄排名净资产 -¥43,182
  p0.age = 70; p0.settledYears = 50; g.cur = 0;
  E.endTurn(g);
  assert.equal(p0.finished, true);
  assert.equal(p0.finalRankNetWorth, -43182);
  assert.equal(p0.finalRankSource, 'age-settlement');

  // 乙（cur=1）随后抽到 M34 损毁共有住宅
  const m34 = c.DECK_MARKET_202.find(x => x.id === 'm34');
  const P = E.setPending(g, { type:'market', card:m34 });
  P.impact = A.marketImpact(g, m34);
  const opts = A.marketOptions(g, m34, P.impact);
  assert.equal(opts.length, 1);
  assert(A.marketSell(g, opts[0]).ok);
  assert(E.clearPending(g));

  // 共有房产实体已彻底清理（甲乙均不再持有，不留虚假资产或发补偿）
  assert.equal(p0.assets.realEstate.length, 0);
  assert.equal(p1.assets.realEstate.length, 0);
  assert.equal(E.assetMarket(g).properties[prop.id].destroyed, true);
  assert.equal(E.netWorth(p0), -236682, '甲当前实际账面净资产如实变为 -¥236,682');
  assert.equal(p0.finalRankNetWorth, -43182, '甲终龄排名净资产不被后续市场改写');

  // 存档恢复 + 重复迁移不改写终龄排名值
  const restored = S.prepare(S.encode(g, { rolled:false, pendingDice:null }, false)).g;
  E.migrateTime(restored);
  assert.equal(restored.players[0].finalRankNetWorth, -43182);
  assert.equal(E.netWorth(restored.players[0]), -236682);

  // 乙、丙分别完成 70 岁终龄结算 -> 终局甲仍获胜
  restored.players[1].age = 70; restored.players[1].settledYears = 50;
  restored.players[2].age = 70; restored.players[2].settledYears = 50;
  E.endTurn(restored); // 乙完成
  E.endTurn(restored); // 丙完成 -> 触发 endByAge
  assert.equal(restored.over, true);
  assert.equal(restored.winner, 0, '按终龄锁定排名值 -43,182 > -120,000 > -493,500，甲获胜');
  assert(restored.winReason.includes('-¥43,182') && restored.winReason.includes('-¥236,682'));

  // 复盘、Markdown 与 JSON 导出排名一致且区分两套净资产
  const analyzed = Su.analyzeAll(restored);
  assert.equal(analyzed[0].rank, 1);
  assert.equal(analyzed[0].rankNetWorth, -43182);
  const md = Su.exportMarkdown(restored);
  assert(md.includes('终龄排名净资产') && md.includes('当前账面净资产'));
  const js = JSON.parse(Su.exportJSON(restored));
  assert.equal(js.players[0].rank.position, 1);
  assert.equal(js.players[0].metrics.rankNetWorth, -43182);
  assert.equal(js.players[0].metrics.netWorth, -236682);

  // 平局 & 零值 & 最后一年破产
  {
    const gt = E.newGame({ rule:'101', mode:'age', count:3, seed:7, names:['甲','乙','丙'] });
    gt.players.forEach(pl => {
      Object.keys(pl.assets).forEach(k => pl.assets[k] = []);
      E.LOAN_KEYS.forEach(k => pl.liabs[k] = 0);
      E.ensureLoans(pl);
      pl.cash = 0; pl.age = 70; pl.settledYears = 50;
    });
    gt.players[2].out = true; gt.players[2].outReason = '宣告破产'; // 最后一年破产不进胜者排名
    E.endTurn(gt); E.endTurn(gt);
    assert.equal(gt.over, true);
    assert.deepEqual(Array.from(gt.tiedWinners || []), [0, 1]);
    assert(gt.winReason.includes('并列第一'));
  }

  // 旧档无快照兼容迁移：已结束保留原 winner/winReason，未结束一次性迁移
  {
    const gOld = E.newGame({ rule:'101', mode:'age', count:2, seed:9, names:['甲','乙'] });
    gOld.players[0].age = 70; gOld.players[0].finished = true; gOld.players[0].finishRound = gOld.round;
    delete gOld.players[0].finalRankNetWorth;
    E.migrateTime(gOld);
    assert.equal(typeof gOld.players[0].finalRankNetWorth, 'number');
    assert(['legacy-track', 'legacy-compat'].includes(gOld.players[0].finalRankSource));
  }
});

/* ==================== T7 · 10 共享设备交接不持久化 & 隐私保护 ==================== */
test('T7 存档编解码剥离 _handoverConfirmed；disasterPlan 提供归属元数据；局中导出隐藏对手余额', () => {
  const c = loadEnv(), E = c.Engine, S = c.SaveState, Su = c.UiSummary;
  const g = E.newGame({ rule:'202', mode:'age', count:3, seed:42, names:['甲','乙','丙'] });
  g.players[1].cash = 87654;
  E.queueCashDebt(g, { pid:1, amount:53180, totalLoss:58000, cashUsed:4820, reason:'强平', title:'强制平仓补款', source:'short-cover' });
  E.activatePendingDebt(g);
  g.pending._handoverConfirmed = true;
  const raw = S.encode(g, { rolled:false, pendingDice:null }, false);
  assert(!raw.includes('_handoverConfirmed'), 'encode 不得持久化 _handoverConfirmed');

  // 即使手动构造含 _handoverConfirmed:true 的旧档 JSON，prepare 也必须剥离
  const legacyObj = JSON.parse(raw);
  legacyObj.g.pending._handoverConfirmed = true;
  const restored = S.prepare(JSON.stringify(legacyObj)).g;
  assert.equal(restored.pending._handoverConfirmed, undefined, 'prepare 必须剥离旧档中的 _handoverConfirmed');

  // 隐藏对手明细时，局中 Markdown / JSON / HTML 复盘不泄露乙余额 ¥87,654
  c.UI.Setup.showAll = false;
  assert(!Su.reportHTML(g, 1).includes('87,654'));
  assert(!Su.exportMarkdown(g).includes('87,654'));
  assert(!Su.exportJSON(g).includes('87654'));
  c.UI.Setup.showAll = true;
});

/* ==================== T8 · 09 贷款管家月供与未来一年实际还款口径 ==================== */
test('T8 101 双人种子 42 现有月还款 ¥1,990、未来一年实际还款 ¥23,880，且覆盖尾款不足整月与信用贷结清', () => {
  const c = loadEnv(), E = c.Engine, A = c.Act;
  const g = E.newGame({ rule:'101', mode:'age', count:2, seed:42, names:['甲','乙'] });
  const p = g.players[0];
  const cp = E.creditProfile(g, p);
  const monthlyDue = E.finance(p).loanTotal;
  const annualDue = E.settlementPlan(p).loanTotal;
  assert.equal(cp.monthlyIncome, 9500);
  assert.equal(monthlyDue, 1990);
  assert.equal(annualDue, 23880);
  assert.equal(monthlyDue, E.settlementPlan(p).months[0].loans);

  // 年内还清（房贷余额极小）：月供 ≠ 年还款 / 12
  p.liabs.home = 1000; E.ensureLoans(p);
  const m2 = E.finance(p).loanTotal;
  const y2 = E.settlementPlan(p).loanTotal;
  assert(y2 < m2 * 12, '年内还清时未来一年实际还款合计必须严格小于月供 × 12');

  // 信用贷新增 / 部分偿还 / 结清
  assert(A.takeLoan(g, 5000).ok);
  assert.equal(E.finance(p).loanTotal, m2 + 50);
  assert(A.prepayLoan(g, 'bank', 2000).ok);
  assert.equal(E.finance(p).loanTotal, m2 + 30);
  assert(A.prepayLoan(g, 'bank', 3000).ok);
  assert.equal(E.finance(p).loanTotal, m2);

  // 无贷款时两者均为 0
  E.LOAN_KEYS.forEach(k => p.liabs[k] = 0);
  assert.equal(E.finance(p).loanTotal, 0);
  assert.equal(E.settlementPlan(p).loanTotal, 0);
});

/* ==================== T9 · 13 202 低薪四职业逐局取证与文档一致性 ==================== */
test('T9 202 低薪四职业逐局统计与文档个案数据一致，杜绝误用职业中位数', () => {
  const dataPath = path.join(ROOT, 'docs', '游戏平衡核验数据.json');
  const docPath = path.join(ROOT, 'docs', '游戏平衡核验.md');
  const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  const doc = fs.readFileSync(docPath, 'utf8');

  const low = data.lowIncome202 || [];
  assert.equal(low.length, 4, '应包含 4 个 202 低薪职业汇总');
  const totalGames = low.reduce((s, x) => s + x.games, 0);
  const totalBankrupt = low.reduce((s, x) => s + x.bankrupt, 0);
  const totalNeverInvest = low.reduce((s, x) => s + x.neverInvested, 0);
  assert.equal(totalGames, 48);
  assert.equal(totalBankrupt, 48);
  assert.equal(totalNeverInvest, 46);

  // 逐局核对两条实际发生投资的个案，防止文档误用职业中位数
  const driverRow = data.rows.find(r => r.rule === '202' && r.policy === 'realize' && r.career === '货运司机' && r.seed === 20260948);
  const mechRow = data.rows.find(r => r.rule === '202' && r.policy === 'realize' && r.career === '汽修技师' && r.seed === 20261024);
  assert(driverRow && mechRow, '必须存在两条实证个案行');
  assert.equal(driverRow.firstInvestAge, 31);
  assert.equal(driverRow.firstInvestTurn, 25);
  assert.equal(driverRow.firstDeficitAge, 35);
  assert.equal(driverRow.firstDeficitTurn, 33);
  assert.equal(mechRow.firstInvestAge, 43);
  assert.equal(mechRow.firstInvestTurn, 52);
  assert.equal(mechRow.firstDeficitAge, 28);
  assert.equal(mechRow.firstDeficitTurn, 18);

  // 核验文档中明确写入逐局个案数字，不把职业中位数当作个案数据
  assert(doc.includes('20260948') && doc.includes('31 岁 / 第 25 回合') && doc.includes('35 岁 / 第 33 回合'), '文档须准确记载货运司机 20260948 个案');
  assert(doc.includes('20261024') && doc.includes('43 岁 / 第 52 回合') && doc.includes('28 岁 / 第 18 回合'), '文档须准确记载汽修技师 20261024 个案');
});

console.log(`\n🎉 第三轮专项回归全部通过（${passed} 组）`);
