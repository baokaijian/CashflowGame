/* 第一批专项回归（01—06）：
   01 强制平仓亏损补款与负现金阻断
   02 资产买入、估值、报价与正常行情退出一一对应 + 科创50代码统一
   03 灾害卡精确执行、按类别识别与共有实体一致性
   04 并购卡按卡面限次成交
   05 期权到期边界（不依赖首位轮转）
   06 终局只读、暂停与出局限制一致（保留到龄前最后缺口处理） */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const c = vm.createContext({ console });
c.window = c;
for (const f of ['data-careers','data-board','data-cards-101','data-cards-202','engine','engine-actions','save-state']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', f + '.js'), 'utf8'), c);
}
const E = c.Engine, A = c.Act, S = c.SaveState;
let n = 0;
function test(name, fn) { fn(); console.log('✅ ' + name); n++; }

/* ==================== 01 强制平仓亏损 ==================== */
test('01 强制平仓亏损：精确复现基线（¥58,000 损失、扣除 ¥4,820 现金后缺口 ¥53,180）并阻断推进', () => {
  const g = E.newGame({ rule:'202', mode:'solo', count:1, seed:26 });
  const p = g.players[0];
  assert.equal(p.job.name, '小区保安');
  assert.equal(p.cash, 740);
  // 固定牌序重放 M09 -> 做空 300999 1000 股 @ ¥17 -> M12 @ ¥75
  const m09 = c.DECK_MARKET_202.find(x => x.id === 'm09');
  const m12 = c.DECK_MARKET_202.find(x => x.id === 'm12');
  const r1 = E.movePlayer(g, p, 3);
  assert.equal(p.cash, 4820);
  E.setPending(g, { type:'opportunity202', market:m09, choices:['capgain','cashflow'], title:'投资机会格' });
  A.marketImpact(g, m09);
  E.clearPending(g);
  E.endTurn(g);
  assert(A.openShort(g, '300999', 1000).ok);
  assert.equal(p.shorts[0].price, 17);
  E.movePlayer(g, p, 3);
  E.setPending(g, { type:'opportunity202', market:m12, choices:['capgain','cashflow'], title:'投资机会格' });
  const imp = A.marketImpact(g, m12);
  g.pending.impact = imp;
  assert.equal(p.cash, 0, '可用现金 ¥4,820 已全部用于抵扣，现金绝不为负');
  assert.equal(imp.shortfalls.length, 1);
  assert.equal(imp.shortfalls[0].totalLoss, 58000);
  assert.equal(imp.shortfalls[0].cashUsed, 4820);
  assert.equal(imp.shortfalls[0].amount, 53180);
  assert(E.hasPendingDebts(g));
  // 尝试绕过：clearPending / endTurn / escapeRatRace 必须被拦下
  E.clearPending(g);
  assert.equal(g.pending.type, 'deficit');
  assert.equal(g.pending.amount, 53180);
  assert.equal(E.endTurn(g), null, '未清偿缺口时禁止结束回合');
  // 变卖初始黄金积存，按实际变现款减少缺口（逐笔对账）
  const sellItem = E.sellableAssets(p, g)[0];
  assert(sellItem && sellItem.value > 0);
  const liq = A.liquidate(g, p, sellItem.key, sellItem.i, sellItem.assetId);
  assert(liq.ok);
  assert.equal(p.cash, liq.value);
  assert.equal(g.pending.amount - p.cash, 53180 - liq.value, '实际变现款准确减少缺口');
  // 保存并刷新恢复：仍维持原缺口，不重复强平、不免债
  const raw = S.encode(g, { rolled:true }, true);
  const restored = S.prepare(raw).g;
  assert.equal(restored.players[0].cash, liq.value);
  assert.equal(restored.pending.type, 'deficit');
  assert.equal(restored.pending.amount, 53180);
  assert.equal(restored.players[0].shorts.length, 0);
  // 仍无力偿付时不能靠正月净额放行
  assert(E.finance(restored.players[0]).cashflow > 0);
  assert.equal(E.endTurn(restored), null);
  // 宣告破产后清算退出，不再残留负现金或未结缺口
  assert(E.declareBankruptcy(restored, restored.players[0]).ok);
  assert(restored.players[0].out);
  assert(restored.over);
  assert.equal(restored.players[0].cash, 0);
  assert(!E.hasPendingDebts(restored));
});

test('01 多人同时强平与非当前玩家补款、借款、破产及返回原行情', () => {
  const g = E.newGame({ rule:'202', mode:'age', count:3, names:['甲','乙','丙'], seed:10 });
  const [p0, p1, p2] = g.players;
  p0.cash = 100000; p1.cash = 1000; p2.cash = 500;
  p1.assets.stocks = [{ symbol:'600666', shares:100, cost:10 }];
  E.recordQuote(g, 'stocks', { symbol:'300999' }, 20, '行情报价');
  p1.shorts = [{ symbol:'300999', shares:200, price:20 }]; // 价涨至 75 亏 11,000，扣 1,000 现金欠 10,000
  p2.shorts = [{ symbol:'300999', shares:1000, price:20 }]; // 亏 55,000，扣 500 欠 54,500（借不到）
  const m12 = c.DECK_MARKET_202.find(x => x.id === 'm12'); // 300999 @ 75
  E.setPending(g, { type:'market', card:m12, title:'市场行情' });
  g.pending.impact = A.marketImpact(g, m12);
  E.activatePendingDebt(g);
  // 当前行动者是甲（p0），第一个待处理缺口属于非当前玩家乙（p1）
  assert.equal(g.cur, 0);
  assert.equal(g.pending.type, 'deficit');
  assert.equal(g.pending.p, 1);
  assert.equal(g.pending.amount, 10000);
  assert(!A.escapeRatRace(g).ok, '存在缺口时禁止出圈');
  assert.equal(E.endTurn(g), null, '存在缺口时禁止换人');
  // 乙（非当前玩家）可为自己借款补足并支付
  const loanRes = A.takeLoan(g, 10000, 1);
  assert(loanRes.ok, '非当前待补款玩家可借款补足');
  const pay1 = A.payCashDebt(g, g.pending.debtId);
  assert(pay1.ok);
  assert.equal(p1.cash, 0);
  // 自动推进到丙（p2）的缺口
  assert.equal(g.pending.type, 'deficit');
  assert.equal(g.pending.p, 2);
  assert.equal(g.pending.amount, 54500);
  // 丙无力偿付宣告破产 → 回到原市场行情（m12）
  assert(E.declareBankruptcy(g, p2).ok);
  assert(p2.out);
  assert(!E.hasPendingDebts(g));
  assert.equal(g.pending.type, 'market', '全部缺口处理完毕后返回原行情事项');
  assert.equal(g.pending.card.id, 'm12');
});

test('01 兼容已保存负现金的未结束旧档：转为待处理缺口且不重复强平', () => {
  const g = E.newGame({ rule:'202', mode:'solo', count:1, seed:26 });
  g.players[0].cash = -51470;
  g.players[0].shorts = [];
  const raw = JSON.stringify({ format:'cashflow-save', v:2, at:Date.now(), rolled:true, pendingDice:null, g });
  const restored = S.prepare(raw).g;
  assert.equal(restored.players[0].cash, 0);
  assert(E.hasPendingDebts(restored));
  assert.equal(restored.pending.type, 'deficit');
  assert.equal(restored.pending.amount, 51470);
  // 重复迁移幂等
  E.migrateTime(restored);
  assert.equal(E.pendingDebts(restored).length, 1);
  assert.equal(restored.pending.amount, 51470);
});

test('01 主动平仓亏损超过现金时拒绝，不产生负现金', () => {
  const g = E.newGame({ rule:'202', mode:'solo', count:1, seed:1 });
  const p = g.players[0]; p.cash = 500;
  E.recordQuote(g, 'stocks', { symbol:'300999' }, 50, '行情');
  p.shorts = [{ symbol:'300999', shares:100, price:10 }];
  const r = A.coverShort(g, '300999');
  assert.equal(r.ok, false);
  assert.equal(p.cash, 500);
  assert.equal(p.shorts.length, 1);
});

/* ==================== 02 资产退出清单与代码统一 ==================== */
test('02 101 与 202 每张投资卡及 202 初始组合均有正常行情退出且无孤立报价卡', () => {
  const normalMarkets = deck => deck.filter(m => !['disaster','rentDelta','doodadLink'].includes(m.kind));

  // 101 全部小额/大额投资卡
  for (const deal of [...c.DECK_SMALL, ...c.DECK_BIG]) {
    const g = E.newGame({ rule:'101', mode:'solo', count:1, seed:7 });
    const p = g.players[0];
    Object.keys(p.assets).forEach(k => p.assets[k] = []);
    p.cash = 1e8; p.energy = 100;
    assert(A.buyDeal(g, deal, { qty: deal.min || 1 }).ok, '101 买入 ' + deal.id);
    let exited = false;
    for (const m of normalMarkets(c.DECK_MARKET_101)) {
      E.setPending(g, { type:'market', card:m });
      const imp = A.marketImpact(g, m);
      g.pending.impact = imp;
      const opts = A.marketOptions(g, m, imp).filter(o => o.pid === 0);
      if (opts.length) {
        const cashBefore = p.cash;
        const r = A.marketSell(g, opts[0]);
        assert(r.ok, `101 ${deal.id} 经 ${m.id} 退出失败: ${r.msg}`);
        assert(p.cash > cashBefore || r.proceeds >= 0, `101 ${deal.id} 成交收款`);
        const remain = Object.values(p.assets).reduce((s, a) => s + a.length, 0);
        assert.equal(remain, 0, `101 ${deal.id} 卖出后移除持仓`);
        exited = true;
        break;
      }
    }
    assert(exited, `101 投资卡 ${deal.id} (${deal.nm}) 缺少正常行情退出`);
  }

  // 202 全部投资卡（含期权对应标的报价）
  for (const deal of [...c.DECK_CAPGAIN, ...c.DECK_CASHFLOW]) {
    const g = E.newGame({ rule:'202', mode:'solo', count:1, seed:7 });
    const p = g.players[0];
    Object.keys(p.assets).forEach(k => p.assets[k] = []);
    p.options = []; p.cash = 1e8; p.energy = 100;
    assert(A.buyDeal(g, deal, { qty: deal.min || 1 }).ok, '202 买入 ' + deal.id);
    let exited = false;
    for (const m of normalMarkets(c.DECK_MARKET_202)) {
      E.setPending(g, { type:'market', card:m });
      const imp = A.marketImpact(g, m);
      g.pending.impact = imp;
      const opts = A.marketOptions(g, m, imp).filter(o => o.pid === 0);
      if (opts.length) {
        for (const o of opts) {
          const r = A.marketSell(g, o);
          assert(r.ok, `202 ${deal.id} 经 ${m.id} 退出失败: ${r.msg}`);
          if (m.kind === 'business') break;
        }
        const remain = Object.values(p.assets).reduce((s, a) => s + a.length, 0) + p.options.length;
        assert.equal(remain, 0, `202 ${deal.id} 卖出/行权后移除持仓`);
        exited = true;
        break;
      }
    }
    assert(exited, `202 投资卡 ${deal.id} (${deal.nm}) 缺少正常行情退出`);
  }

  // 202 初始组合全部有资产组合卡
  for (const pf of c.PORTFOLIOS) {
    const g = E.newGame({ rule:'202', mode:'solo', count:1, seed:7 });
    const p = g.players[0];
    Object.keys(p.assets).forEach(k => p.assets[k] = []);
    p.cash = 1e8; p.energy = 100;
    E.applyPortfolio(p, pf);
    E.migrateAssets(g);
    const totalAssets = Object.values(p.assets).reduce((s, a) => s + a.length, 0);
    if (totalAssets === 0) continue; // 代步车+车贷无资产
    let exited = false;
    for (const m of normalMarkets(c.DECK_MARKET_202)) {
      E.setPending(g, { type:'market', card:m });
      const imp = A.marketImpact(g, m);
      g.pending.impact = imp;
      const opts = A.marketOptions(g, m, imp).filter(o => o.pid === 0);
      if (opts.length) {
        const cashBefore = p.cash;
        assert(A.marketSell(g, opts[0]).ok, `202 初始组合 ${pf.nm} 经 ${m.id} 退出失败`);
        assert(p.cash > cashBefore);
        assert.equal(Object.values(p.assets).reduce((s, a) => s + a.length, 0), 0);
        assert.equal(E.finance(p).inc.interest + E.finance(p).inc.dividend, 0);
        exited = true;
        break;
      }
    }
    assert(exited, `202 初始组合 ${pf.nm} 缺少正常行情退出`);
  }

  // 检查两版没有“有报价却没有对应资产”的孤立行情卡
  const stockSyms101 = new Set([...c.DECK_SMALL, ...c.DECK_BIG].filter(d => d.kind === 'stock').map(d => E.canonicalSymbol(d.symbol)));
  for (const m of c.DECK_MARKET_101.filter(x => x.kind === 'stock')) {
    assert(stockSyms101.has(E.canonicalSymbol(m.symbol)), `101 孤立股票行情卡: ${m.id} (${m.symbol})`);
  }
  const stockSyms202 = new Set([
    ...[...c.DECK_CAPGAIN, ...c.DECK_CASHFLOW].filter(d => ['stock','option','straddle'].includes(d.kind)).map(d => E.canonicalSymbol(d.symbol)),
    ...c.PORTFOLIOS.flatMap(pf => Object.keys(pf.stocks || {})).map(s => E.canonicalSymbol(s))
  ]);
  for (const m of c.DECK_MARKET_202.filter(x => x.kind === 'stock')) {
    assert(stockSyms202.has(E.canonicalSymbol(m.symbol)), `202 孤立股票行情卡: ${m.id} (${m.symbol})`);
  }
});

test('02 科创50ETF 统一证券身份（588000 / 旧 588888），兼容旧持仓、旧报价与旧卡且不合并不同成本', () => {
  const g = E.newGame({ rule:'202', mode:'solo', count:1, seed:3 });
  const p = g.players[0];
  p.assets.stocks = [
    { symbol:'588888', shares:100, cost:30, holdingId:'old-lot-1' },
    { symbol:'588000', shares:200, cost:6, holdingId:'old-lot-2' }
  ];
  g.assetMarket = { version:1, quotes:{ 'stocks:588888':{ price:52, source:'旧行情', round:1, turnNo:0, index:1, revision:1 } }, properties:{}, listings:[], trades:[], next:5, feeRate:0 };
  E.migrateAssets(g);
  // 两个不同成本批次绝不合并
  assert.equal(p.assets.stocks.length, 2);
  assert.equal(p.assets.stocks[0].cost, 30);
  assert.equal(p.assets.stocks[1].cost, 6);
  assert.equal(E.stockPrice(g, '588000'), 52);
  assert.equal(E.stockPrice(g, '588888'), 52);
  // 旧卡（symbol:'588888'）仍能匹配新代码持仓并各自卖出
  const legacyCard = { id:'m20', kind:'stock', symbol:'588888', price:118 };
  E.setPending(g, { type:'market', card:legacyCard });
  g.pending.impact = A.marketImpact(g, legacyCard);
  const opts = A.marketOptions(g, legacyCard, g.pending.impact);
  assert.equal(opts.length, 2);
  const cashBefore = p.cash;
  assert(A.marketSell(g, opts[0]).ok);
  assert(A.marketSell(g, opts[1]).ok);
  E.clearPending(g);
  assert.equal(p.cash - cashBefore, 300 * 118);
  assert.equal(p.assets.stocks.length, 0);
});

/* ==================== 03 灾害卡精确执行 ==================== */
test('03 M33 双公寓必须选一套，选完不能再损毁第二套；无匹配允许直接完成', () => {
  const g = E.newGame({ rule:'202', mode:'solo', count:1, seed:5 });
  const p = g.players[0];
  p.assets.realEstate = []; p.cash = 5e6; p.energy = 100;
  const cf1 = c.DECK_CASHFLOW.find(x => x.id === 'cf1');
  assert(A.buyDeal(g, cf1).ok);
  assert(A.buyDeal(g, cf1).ok);
  assert.equal(p.assets.realEstate.length, 2);
  const m33 = c.DECK_MARKET_202.find(x => x.id === 'm33');
  E.setPending(g, { type:'market', card:m33 });
  g.pending.impact = A.marketImpact(g, m33);
  // 未选不能完成
  assert.equal(A.canCompleteMarket(g, g.pending).ok, false);
  const opts = A.marketOptions(g, m33, g.pending.impact);
  assert.equal(opts.length, 2);
  // 选一套后剩余 1 套，不能再损毁第二套
  assert(A.marketSell(g, opts[0]).ok);
  assert.equal(p.assets.realEstate.length, 1);
  assert.equal(A.marketSell(g, opts[1]).ok, false, '不能损毁第二套公寓');
  assert.equal(p.assets.realEstate.length, 1);
  assert.equal(A.marketOptions(g, m33, g.pending.impact).length, 0);
  assert.equal(A.canCompleteMarket(g, g.pending).ok, true);
  // 刷新恢复后已解决状态保留
  const restored = S.prepare(S.encode(g, { rolled:true }, true)).g;
  assert.equal(A.canCompleteMarket(restored, restored.pending).ok, true);
  assert.equal(A.marketOptions(restored, m33, restored.pending.impact).length, 0);
  // 下一次重新抽到 M33 时是新实例，须再次选择剩余那套
  E.clearPending(restored);
  E.setPending(restored, { type:'market', card:m33 });
  restored.pending.impact = A.marketImpact(restored, m33);
  assert.equal(A.canCompleteMarket(restored, restored.pending).ok, false);
  assert.equal(A.marketOptions(restored, m33, restored.pending.impact).length, 1);
  assert(A.marketSell(restored, A.marketOptions(restored, m33, restored.pending.impact)[0]).ok);
  assert.equal(restored.players[0].assets.realEstate.length, 0);
  assert.equal(A.canCompleteMarket(restored, restored.pending).ok, true);
  // 没有匹配资产时允许直接完成
  E.clearPending(restored);
  E.setPending(restored, { type:'market', card:m33 });
  restored.pending.impact = A.marketImpact(restored, m33);
  assert.equal(A.canCompleteMarket(restored, restored.pending).ok, true);
});

test('03 M34 住宅与 M35 土地按类别识别 + 多人共有同一实体损毁保持完全一致', () => {
  const g = E.newGame({ rule:'202', mode:'age', count:2, names:['甲','乙'], seed:8 });
  const [p0, p1] = g.players;
  Object.keys(p0.assets).forEach(k => p0.assets[k] = []);
  Object.keys(p1.assets).forEach(k => p1.assets[k] = []);
  p0.cash = 5e6; p1.cash = 5e6; p0.energy = 100; p1.energy = 100;
  // 构造共有住宅（长租公寓整栋）+ 商业写字楼 + 法拍房 + 郊区小地块
  const r0 = { nm:'长租公寓整栋（共有）', tier:'res', opProfile:'housing', dp:193500, cost:645000, cf:837, rent:2688, share:0.5, joint:true };
  const r1 = { nm:'长租公寓整栋（共有）', tier:'res', opProfile:'housing', dp:193500, cost:645000, cf:837, rent:2688, share:0.5, joint:true };
  p0.assets.realEstate.push(r0); const prop = E.registerProperty(g, p0, r0);
  p1.assets.realEstate.push(r1); E.registerProperty(g, p1, r1, prop.id);
  // 同时放入一笔该实体的挂牌（模拟第三方曾卖出份额）
  g.assetMarket.listings.push({ id:'listing-test', propertyId:prop.id, share:0.1, heldYears:0, listedAge:0, soldBy:0, availableTurn:0, status:'listed' });
  // 写入商业写字楼（不应被 M34 住宅命中）与郊区小地块（应被 M35 土地命中）
  assert(A.buyDeal(g, c.DECK_CASHFLOW.find(x => x.id === 'cf2')).ok); // 写字楼整层
  assert(A.buyDeal(g, c.DECK_CAPGAIN.find(x => x.id === 'cg15')).ok); // 郊区小地块
  const m34 = c.DECK_MARKET_202.find(x => x.id === 'm34');
  E.setPending(g, { type:'market', card:m34 });
  g.pending.impact = A.marketImpact(g, m34);
  const opts34 = A.marketOptions(g, m34, g.pending.impact);
  assert(opts34.every(o => o.label.includes('长租公寓整栋')), 'M34 仅匹配住宅类，不误伤写字楼或小地块');
  assert.equal(opts34.length, 1, '共有同一实体按实体生成 1 项受灾选项并覆盖全部共有人');
  assert.equal(opts34[0].owners.join(','), '0,1');
  // 损毁该共有实体 → 甲乙名下份额同步清除、租金归零、挂牌撤销、不能重复损毁
  assert(A.marketSell(g, opts34[0]).ok);
  assert.equal(p0.assets.realEstate.some(x => x.propertyId === prop.id), false);
  assert.equal(p1.assets.realEstate.some(x => x.propertyId === prop.id), false);
  assert.equal(E.propertyListings(g).filter(x => x.propertyId === prop.id).length, 0);
  assert.equal(E.finance(p1).inc.realEstate, 0);
  assert.equal(E.appraiseAll(g, p1).collateral, 0);
  assert.equal(A.marketSell(g, opts34[0]).ok, false, '不能重复损毁同一实体');
  assert.equal(A.marketSell(g, { ...opts34[0], pid:1, assetId:r1.holdingId }).ok, false, '另一共有人也不能重复损毁同一实体');
  assert.equal(A.canCompleteMarket(g, g.pending).ok, true);
  // 检查 M35 命中郊区小地块（realEstate 土地类）
  E.clearPending(g);
  const m35 = c.DECK_MARKET_202.find(x => x.id === 'm35');
  E.setPending(g, { type:'market', card:m35 });
  g.pending.impact = A.marketImpact(g, m35);
  const opts35 = A.marketOptions(g, m35, g.pending.impact);
  assert.equal(opts35.length, 1);
  assert(opts35[0].label.includes('郊区小地块'));
  assert(A.marketSell(g, opts35[0]).ok);
  assert.equal(A.canCompleteMarket(g, g.pending).ok, true);
});

/* ==================== 04 并购卡限次 ==================== */
test('04 202 M36 / M37 与 101 MK11 按玩家限售 1 家，不误伤其他玩家或理财兑付', () => {
  const g = E.newGame({ rule:'202', mode:'age', count:2, names:['甲','乙'], seed:9 });
  const [p0, p1] = g.players;
  p0.cash = 2e6; p1.cash = 2e6; p0.energy = 100; p1.energy = 100;
  p0.assets.business = []; p1.assets.business = [];
  const cf4 = c.DECK_CASHFLOW.find(x => x.id === 'cf4'); // 连锁餐饮集团 322,500
  const cf5 = c.DECK_CASHFLOW.find(x => x.id === 'cf5'); // 汽车经销店 258,000
  assert(A.buyDeal(g, cf4).ok);
  assert(A.buyDeal(g, cf5).ok);
  g.cur = 1;
  assert(A.buyDeal(g, cf5).ok);
  g.cur = 0;

  const m36 = c.DECK_MARKET_202.find(x => x.id === 'm36');
  E.setPending(g, { type:'market', card:m36 });
  g.pending.impact = A.marketImpact(g, m36);
  const opts = A.marketOptions(g, m36, g.pending.impact);
  const p0Car = opts.find(o => o.pid === 0 && o.label === '汽车经销店');
  const p0Food = opts.find(o => o.pid === 0 && o.label === '连锁餐饮集团');
  const p1Car = opts.find(o => o.pid === 1 && o.label === '汽车经销店');
  const cash0 = p0.cash;
  assert(A.marketSell(g, p0Car).ok);
  assert.equal(p0.cash - cash0, 567600, '选汽车经销店到账 ¥567,600');
  assert.equal(p0.assets.business.length, 1);
  assert.equal(p0.assets.business[0].nm, '连锁餐饮集团');
  // 同一玩家不能卖第二家
  assert.equal(A.marketSell(g, p0Food).ok, false);
  assert.equal(A.marketOptions(g, m36, g.pending.impact).filter(o => o.pid === 0).length, 0);
  // 不误伤其他玩家（乙仍可卖 1 家）
  const cash1 = p1.cash;
  assert(A.marketSell(g, p1Car).ok);
  assert.equal(p1.cash - cash1, 567600);
  // 刷新后名额记录保留
  const restored = S.prepare(S.encode(g, { rolled:true }, true)).g;
  assert.equal(A.marketOptions(restored, m36, restored.pending.impact).length, 0);

  // 同样验证 101 MK11 与 202 M37
  for (const [rule, id] of [['101','mk11'], ['202','m37']]) {
    const g2 = E.newGame({ rule, mode:'solo', count:1, seed:2 });
    const q = g2.players[0]; q.cash = 2e6; q.energy = 100;
    q.assets.business = [{ nm:'店A', cost:10000, cf:100 }, { nm:'店B', cost:20000, cf:200 }];
    const card = (rule === '101' ? c.DECK_MARKET_101 : c.DECK_MARKET_202).find(x => x.id === id);
    E.setPending(g2, { type:'market', card });
    g2.pending.impact = A.marketImpact(g2, card);
    const os = A.marketOptions(g2, card, g2.pending.impact);
    assert.equal(os.length, 2);
    assert(A.marketSell(g2, os[0]).ok);
    assert.equal(A.marketSell(g2, os[1]).ok, false, `${rule} ${id} 限售 1 家`);
  }
});

/* ==================== 05 期权到期边界 ==================== */
test('05 2/4/6 人局第 0 回合买 CG7，第 2 回合仍可行权，第 3 回合立即失效不可误得 ¥11,900', () => {
  const cg7 = c.DECK_CAPGAIN.find(x => x.id === 'cg7');
  const cg11 = c.DECK_CAPGAIN.find(x => x.id === 'cg11');
  const m07 = c.DECK_MARKET_202.find(x => x.id === 'm07'); // 600666 @ 151
  for (const count of [2, 4, 6]) {
    const g = E.newGame({ rule:'202', mode:'age', count, seed:1 });
    g.players[0].cash = 20000; g.players[0].energy = 100;
    assert(A.buyDeal(g, cg7).ok);
    assert(A.buyDeal(g, cg11).ok);
    assert.equal(g.players[0].options.length, 3);
    assert.equal(g.players[0].options[0].expiresAt, 3);
    // 推到 turnNo = 2（到期前）：仍可行权
    E.endTurn(g); E.endTurn(g);
    assert.equal(g.turnNo, 2);
    const staleOptBefore = A.marketOptions(g, m07).find(o => o.kind === 'option');
    assert(staleOptBefore && staleOptBefore.intrinsic * 100 === 11900, `${count}人局第2回合仍可行权`);
    // 再推 1 步到 turnNo = 3（到期瞬间，即使未轮回首位）：全部作废，不可领取 ¥11,900
    const cashBefore = g.players[0].cash;
    E.endTurn(g);
    assert.equal(g.turnNo, 3);
    assert.equal(g.players[0].options.length, 0, `${count}人局第3回合 CG7 与跨式双腿同步作废`);
    assert.equal(A.marketOptions(g, m07).filter(o => o.kind === 'option').length, 0);
    assert.equal(A.marketSell(g, staleOptBefore).ok, false, '过期旧按钮不能行权');
    assert.equal(A.exerciseOption(g, staleOptBefore.optionId).ok, false);
    assert.equal(g.players[0].cash, cashBefore, '到期不重复扣权利金也不误发收益');
  }
  // 存档恢复带有过期期权的旧档：自动清理且不重复扣权利金
  const g2 = E.newGame({ rule:'202', mode:'solo', count:1, seed:2 });
  g2.players[0].cash = 5000;
  g2.turnNo = 3;
  g2.players[0].options = [{ id:'opt-old', symbol:'600666', dir:'call', strike:32, premium:4.3, shares:100, expiresAt:3, label:'旧期权' }];
  const restored = S.prepare(S.encode(g2, { rolled:false }, true)).g;
  assert.equal(restored.players[0].options.length, 0);
  assert.equal(restored.players[0].cash, 5000);
});

/* ==================== 06 终局只读与暂停/出局限制 ==================== */
test('06 终局只读、暂停与出局限制一致；到龄前最后缺口仍可筹资补款或破产', () => {
  // 69 岁有授信与经营收益的单人玩家 → 经过最后发薪日到 70 岁并终局
  const g = E.newGame({ rule:'202', mode:'solo', count:1, seed:4 });
  const p = g.players[0];
  p.age = 69; p.pos = 1; p.cash = 50000; p.energy = 100;
  p.assets.business = [{ nm:'稳健门店', cost:100000, cf:5000 }];
  E.refreshLife(g, p);
  const landed = E.movePlayer(g, p, 1); // 经过发薪日 → 70 岁
  assert.equal(p.age, 70);
  assert(landed.lifeComplete);
  // 到龄且无缺口时禁止主动借还、交易、做空、出圈
  assert.equal(A.takeLoan(g, 1000).ok, false);
  assert.equal(A.prepayLoan(g, 'home', 1000, 'shorten').ok, false);
  assert.equal(A.openShort(g, '600666', 100).ok, false);
  assert.equal(A.escapeRatRace(g).ok, false);
  // 结束回合 → 本局结束（终局只读）
  E.endTurn(g);
  assert(g.over);
  const cashAfterOver = p.cash;
  assert.equal(A.takeLoan(g, 1000).ok, false, '终局后不能借 ¥1,000');
  assert.equal(A.prepayLoan(g, 'home', 1000, 'shorten').ok, false);
  assert.equal(A.escapeRatRace(g).ok, false);
  assert.equal(A.openShort(g, '600666', 100).ok, false);
  assert.equal(E.surrender(g, p).ok, false);
  assert.equal(p.cash, cashAfterOver);

  // 到龄时最后一笔年度结算为负缺口：允许筹资补款避免卡死
  const gDef = E.newGame({ rule:'101', mode:'solo', count:1, seed:4 });
  const pd = gDef.players[0];
  pd.age = 69; pd.pos = 1; pd.cash = 0; pd.liabs.bank = 200000;
  pd.assets.realEstate = [{ nm:'抵押房', dp:200000, cost:400000, cf:0, rent:0, share:1 }];
  E.registerProperty(gDef, pd, pd.assets.realEstate[0]);
  E.refreshLife(gDef, pd);
  const resDef = E.movePlayer(gDef, pd, 1);
  assert.equal(pd.age, 70);
  assert(resDef.deficit > 0);
  E.resolveSpace(gDef, pd, resDef);
  assert.equal(gDef.pending.type, 'deficit');
  // 有待处理缺口时允许借款或急售，避免卡死
  assert(A.liquidate(gDef, pd, 'realEstate', 0, pd.assets.realEstate[0].holdingId).ok);

  // 多人暂停（健康危机休养）不能绕过规则借还或交易
  const gm = E.newGame({ rule:'202', mode:'age', count:2, names:['甲','乙'], seed:12 });
  const pm = gm.players[0];
  pm.cash = 50000; pm.pausedThisTurn = true;
  E.recordQuote(gm, 'stocks', { symbol:'600666' }, 30, '行情');
  assert.equal(A.takeLoan(gm, 1000).ok, false, '暂停回合禁止借款');
  assert.equal(A.trade(gm, 0, 1, 1000, '测试').ok, false, '暂停回合禁止交易');
  assert.equal(A.openShort(gm, '600666', 100).ok, false, '暂停回合禁止做空');
  assert.equal(A.escapeRatRace(gm).ok, false, '暂停回合禁止出圈');
});

console.log(`\n🎉 第一批专项回归全部通过（${n} 组）`);
