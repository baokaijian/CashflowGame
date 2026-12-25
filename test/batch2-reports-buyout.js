/* 第二批专项回归（07—12）：
   07 出圈后所有页面使用自由圈账本（101 单人种子 1 复现 ¥4,065/月）
   08 战绩区分月净额、年度预期与年度实结（含年中清贷、亏损、提前结束与旧档）
   09 贷款补足金额按最小单位恰好覆盖支付，不超授信、明示剩余差额
   10 隐藏对手财务明细时统一展示与导出范围（不删除原账或日志）
   12 202 多人自由圈买断规则（资格、零价拦截、报价明细、资产与融资转移、防过期/重复） */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const c = vm.createContext({ console });
c.window = c;
for (const f of ['data-careers','data-board','data-cards-101','data-cards-202','engine','engine-actions']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', f + '.js'), 'utf8'), c);
}
c.UI = {
  esc: s => String(s == null ? '' : s).replace(/[&<>"]/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[ch])),
  money: c.Engine.money,
  Setup: { showAll: true },
  $: () => null, $$: () => []
};
for (const f of ['ui-cash-report','ui-summary']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js', f + '.js'), 'utf8'), c);
}
const E = c.Engine, A = c.Act, R = c.UiCashReport, Su = c.UiSummary;
let n = 0;
function test(name, fn) { fn(); console.log('✅ ' + name); n++; }

/* ==================== 07 出圈后统一自由圈账本 ==================== */
test('07 101 单人种子 1 公司文员增加 ¥6,000 经营收入出圈后，所有账本口径均为 ¥4,065/月', () => {
  const g = E.newGame({ rule:'101', mode:'solo', count:1, seed:1 });
  const p = g.players[0];
  assert.equal(p.job.name, '公司文员');
  p.assets.business.push({ nm:'自由圈核验门店', cost:100000, cf:6000 });
  E.refreshLife(g, p);
  assert(E.escapeProgress(g, p).canEscape, '满足出圈门槛');
  const esc = A.escapeRatRace(g);
  assert(esc.ok);
  assert.equal(E.finance(p).cashflow, 6363, '原内圈账本（含工资）为 ¥6,363/月');
  assert.equal(E.ftFinance(p).cashflow, 4065, '自由圈月净额应为 ¥4,065/月');
  assert.equal(E.settleCashflow(p), 4065, 'settleCashflow 为 ¥4,065/月');
  assert.equal(E.settlementPlan(p).months[0].net, 4065, 'settlementPlan 首月净额为 ¥4,065/月');
  assert.equal(R.collect(g, p).month.net, 4065, '现金报表为 ¥4,065/月');
  assert.equal(Su.collect(g, p).f.cashflow, 4065, '复盘账本为 ¥4,065/月');
  assert.equal(E.playerResultSummary(g, p).monthly, 4065, '战绩月净额为 ¥4,065/月');
  // 满 61 岁后自由圈仍不计入养老金
  p.age = 61;
  E.refreshLife(g, p);
  assert(p.retired);
  assert.equal(R.collect(g, p).income.find(x => x.key === 'salary').monthly, 0);
  assert.equal(E.ftFinance(p).income, 6000);
});

/* ==================== 08 战绩区分月净额、年度预期与年度实结 ==================== */
test('08 战绩明确区分最近年度实结、当前月净额与含尾款未来年度预期', () => {
  // 1) 正常结算后：有最近年度实结凭据（含期间），且与内圈/自由圈月净额明确分离
  const g = E.newGame({ rule:'101', mode:'age', count:2, names:['甲','乙'], seed:3 });
  const [p0, p1] = g.players;
  // 提前结束未结算场景（乙尚未经过发薪日）
  const beforeSettle = E.playerResultSummary(g, p1);
  assert.equal(beforeSettle.lastSettled, null);
  assert.equal(beforeSettle.lastSettledLabel, '尚未结算');

  // 给甲配置年中结清贷款（最后 3 期尾款），使未来年度预计 !== 月净额 * 12
  p0.liabs.car = 1000;
  p0.loans.car = { base:10000, due:400, periods:20 };
  const planMid = E.settlementPlan(p0);
  const monthlyMid = E.settleCashflow(p0);
  assert.notEqual(planMid.amount, monthlyMid * 12, '年中清贷时未来年度预计不等于月净额×12');
  const sumMid = E.playerResultSummary(g, p0);
  assert.equal(sumMid.monthly, monthlyMid);
  assert.equal(sumMid.expectedAnnual, planMid.amount);

  // 经过一次发薪日（20→21 岁）后记录真实实结凭据
  p0.pos = 1;
  const landed = E.movePlayer(g, p0, 1);
  assert.equal(p0.age, 21);
  const sumAfter = E.playerResultSummary(g, p0);
  assert(sumAfter.lastSettled);
  assert.equal(sumAfter.lastSettled.amount, landed.settled.amount);
  assert.equal(sumAfter.lastSettled.period, '20→21 岁');
  assert(sumAfter.lastSettledLabel.includes('20→21 岁'));

  // 年度亏损场景
  p1.liabs.bank = 200000;
  p1.pos = 1;
  const lossLanded = E.movePlayer(g, p1, 1);
  assert(lossLanded.deficit > 0);
  const lossSum = E.playerResultSummary(g, p1);
  assert.equal(lossSum.lastSettled.amount, -lossLanded.deficit);

  // 旧档缺少实结凭据（settledYears > 0 但无 lastCashflowStatement）
  delete p1.lastCashflowStatement;
  p1.settledYears = 12;
  const legacySum = E.playerResultSummary(g, p1);
  assert.equal(legacySum.lastSettled, null);
  assert.equal(legacySum.lastSettledLabel, '缺少历史实结凭据');
});

/* ==================== 09 贷款补足金额足以支付 ==================== */
test('09 贷款补足：现金 ¥1,000 应付 ¥2,234 精确预填 ¥1,234，覆盖 <¥100、整百、刚好够、差 ¥1', () => {
  const g = E.newGame({ rule:'101', mode:'solo', count:1, seed:5 });
  const p = g.players[0];
  p.cash = 1000;
  const cp = E.creditProfile(g, p);
  assert(cp.available >= 1234);

  // 现金 ¥1,000，应付 ¥2,234 -> 缺口 ¥1,234 -> 预填 ¥1,234
  const fill1 = E.loanFillPlan(g, p, 2234 - p.cash);
  assert.equal(fill1.need, 1234);
  assert.equal(fill1.suggested, 1234);
  assert.equal(fill1.coversGap, true);
  assert.equal(fill1.remainingShortfall, 0);
  assert(A.takeLoan(g, fill1.suggested).ok);
  assert.equal(p.cash, 2234, '借款一次后现金恰好足以支付 ¥2,234');

  // 小于 ¥100 缺口（例如 ¥34）
  const fillSmall = E.loanFillPlan(g, p, 34);
  assert.equal(fillSmall.suggested, 34);
  assert.equal(fillSmall.coversGap, true);
  assert(A.takeLoan(g, 34).ok);

  // 整百缺口（例如 ¥1,200）
  const fillHundred = E.loanFillPlan(g, p, 1200);
  assert.equal(fillHundred.suggested, 1200);
  assert.equal(fillHundred.coversGap, true);

  // 刚好够与差 ¥1（授信不足时不超额度并明确剩余差额）
  const cpNow = E.creditProfile(g, p);
  const fillExact = E.loanFillPlan(g, p, cpNow.available);
  assert.equal(fillExact.suggested, cpNow.available);
  assert.equal(fillExact.coversGap, true);
  assert.equal(fillExact.remainingShortfall, 0);

  const fillShort1 = E.loanFillPlan(g, p, cpNow.available + 1);
  assert.equal(fillShort1.suggested, cpNow.available, '不超过可贷额度');
  assert.equal(fillShort1.coversGap, false);
  assert.equal(fillShort1.remainingShortfall, 1, '明确提示还差 ¥1');
});

/* ==================== 10 隐藏对手财务明细 ==================== */
test('10 关闭显示对手财务明细时统一隐藏复盘与导出中的对手私有信息，不删原账', () => {
  const g = E.newGame({ rule:'202', mode:'age', count:2, names:['甲','乙'], seed:11 });
  const [p0, p1] = g.players;
  p0.cash = 100000; p1.cash = 100000; p1.energy = 100;
  g.cur = 1;
  assert(A.buyDeal(g, { id:'secret-biz', kind:'business', nm:'乙的秘密私募咖啡馆', cost:25000, cf:500 }).ok);
  assert(A.takeLoan(g, 3333).ok);
  g.cur = 0; // 轮到甲

  c.UI.Setup.showAll = false;
  const htmlB = Su.reportHTML(g, 1);
  assert(htmlB.includes('data-masked-summary'));
  assert(!htmlB.includes('乙的秘密私募咖啡馆'), '对手复盘隐藏具体私有项目');
  assert(!htmlB.includes('3,333'), '对手复盘隐藏私有借款金额');

  const md = Su.exportMarkdown(g);
  assert(!md.includes('乙的秘密私募咖啡馆'), '局中 Markdown 导出隐藏对手私有项目');
  assert(!md.includes('3,333'), '局中 Markdown 导出隐藏对手私有借款');

  const json = JSON.parse(Su.exportJSON(g));
  assert.equal(json.players[0].masked, undefined);
  assert.equal(json.players[1].masked, true);
  assert.equal(json.players[1].milestones, undefined);

  // 切换至乙或重新开启 showAll 后原数据完整可见
  g.cur = 1;
  assert(Su.reportHTML(g, 1).includes('乙的秘密私募咖啡馆'));
  assert(Su.exportMarkdown(g).includes('乙的秘密私募咖啡馆'));
  g.cur = 0;
  c.UI.Setup.showAll = true;
  assert(Su.exportMarkdown(g).includes('乙的秘密私募咖啡馆'));
  assert(p1.milestones.some(m => m.text.includes('乙的秘密私募咖啡馆')), '原历史记录未被删除');
});

/* ==================== 12 202 多人自由圈买断 ==================== */
test('12 买断底层限制：101 / 单人 / 非自由圈 / 零价无资产 / 本人 / 出局 / 终龄 / 现金不足 / 过期报价均拒绝', () => {
  // 101 拒绝
  const g101 = E.newGame({ rule:'101', mode:'age', count:2, names:['甲','乙'], seed:1 });
  g101.players[0].inFT = true; g101.players[0].cash = 1e7;
  g101.players[1].assets.business = [{ nm:'店', cost:10000, cf:100 }];
  assert.equal(A.buyoutQuote(g101, 1).ok, false);
  assert.equal(A.buyout(g101, 1).ok, false);

  // 单人 202 拒绝
  const gSolo = E.newGame({ rule:'202', mode:'solo', count:1, seed:1 });
  gSolo.players[0].inFT = true; gSolo.players[0].cash = 1e7;
  assert.equal(A.buyoutQuote(gSolo, 0).ok, false);
  assert.equal(A.buyout(gSolo, 0).ok, false);

  // 202 多人：非自由圈 / 本人 / 无可计价资产（零价）/ 已出局 / 已到终龄 / 现金不足
  const g = E.newGame({ rule:'202', mode:'age', count:3, names:['甲','乙','丙'], seed:2 });
  const [p0, p1, p2] = g.players;
  g.players.forEach(x => { Object.keys(x.assets).forEach(k => x.assets[k] = []); x.cash = 5000000; });
  assert.equal(A.buyout(g, 1).ok, false, '未进入自由圈不可买断');
  p0.inFT = true;
  assert.equal(A.buyout(g, 0).ok, false, '不能买断本人');
  // 乙只有股票、理财与个人债务，无可计价企业/房产 -> 零价不可买断
  p1.assets.stocks = [{ symbol:'600666', shares:500, cost:20 }];
  p1.assets.savings = [{ nm:'存单', cost:5000, interest:13 }];
  assert.equal(A.buyoutQuote(g, 1).ok, false, '无可计价资产（零价）不可买断');
  assert.equal(A.buyout(g, 1).ok, false);
  assert.equal(p1.out, false, '不能零元淘汰对手');
  // 丙已到终龄 -> 不可买断
  p2.assets.business = [{ nm:'丙企业', cost:100000, cf:1000 }];
  p2.age = 70; p2.finished = true;
  assert.equal(A.buyout(g, 2).ok, false, '已完成终龄目标不可买断');
  p2.age = 30; p2.finished = false;
  // 资金不足 -> 拒绝且不改账
  p0.cash = 100000;
  const snap = JSON.stringify(g);
  assert.equal(A.buyout(g, 2).ok, false);
  assert.equal(JSON.stringify(g), snap);
});

test('12 202 多人自由圈买断完整成交：1.5 倍报价、房产份额与融资转移、股票与个人债务保留、防过期重复', () => {
  const g = E.newGame({ rule:'202', mode:'age', count:3, names:['甲','乙','丙'], seed:5 });
  const [p0, p1] = g.players;
  g.players.forEach(x => { Object.keys(x.assets).forEach(k => x.assets[k] = []); x.cash = 5000000; });
  p0.inFT = true;
  // 乙拥有：内圈企业 100,000 + 自由圈企业 200,000 + 共有房产(dp 150,000, cost 500,000, debt 350,000, share 0.5) + 股票 + 个人贷款
  p1.assets.business = [{ nm:'乙内圈店', cost:100000, cf:1000 }];
  p1.assets.ftBusiness = [{ nm:'乙自由圈企', cost:200000, cf:2000, bizId:'b1' }];
  const re = { nm:'乙共有商铺（共有）', dp:150000, cost:500000, projectDebt:350000, financingRate:0.0041, cf:1500, rent:2935, share:0.5, joint:true };
  p1.assets.realEstate = [re]; E.registerProperty(g, p1, re);
  p1.assets.stocks = [{ symbol:'600666', shares:200, cost:20 }];
  p1.liabs.bank = 12000;
  const origPropId = re.propertyId, origReHoldId = re.holdingId;

  const q = A.buyoutQuote(g, 1);
  assert(q.ok);
  assert.equal(q.baseTotal, 450000);
  assert.equal(q.price, 675000); // 450,000 * 1.5
  assert.equal(q.reDebt, 350000);

  // 资产变化后旧报价必须被拒绝
  const stale = Object.assign({}, q);
  p1.assets.business.push({ nm:'新增小店', cost:10000, cf:100 });
  assert.equal(A.buyout(g, 1, stale).ok, false, '过期报价必须拒绝');
  p1.assets.business.pop();

  const p0Cash0 = p0.cash, p1Cash0 = p1.cash, p0Ft0 = E.ftMonthly(p0);
  const res = A.buyout(g, 1, q);
  assert(res.ok);
  assert.equal(res.price, 675000);
  assert.equal(p0.cash, p0Cash0 - 675000);
  assert.equal(p1.cash, p1Cash0 + 675000);
  assert.equal(p1.out, true);
  assert.equal(p1.outReason, '资产被买断');
  // 经营资产与房产份额及项目融资转移到甲（新 holdingId、原 propertyId）
  assert.equal(p0.assets.business.length, 1);
  assert.equal(p0.assets.ftBusiness.length, 1);
  assert.equal(p0.assets.realEstate.length, 1);
  assert.equal(p0.assets.realEstate[0].propertyId, origPropId);
  assert.notEqual(p0.assets.realEstate[0].holdingId, origReHoldId);
  assert.equal(E.projectDebt(p0.assets.realEstate[0]), 350000);
  assert.equal(p0.assets.realEstate[0].share, 0.5);
  assert.equal(p0.ftGain, 2000, 'ftGain 只累加自由圈企业现金流');
  assert.equal(E.ftMonthly(p0), p0Ft0 + 4500, '自由圈月分红增加 1000+2000+1500');
  // 股票与个人债务不在买断范围内，留在乙名下
  assert.equal(p1.assets.business.length, 0);
  assert.equal(p1.assets.ftBusiness.length, 0);
  assert.equal(p1.assets.realEstate.length, 0);
  assert.equal(p1.assets.stocks.length, 1);
  assert.equal(p1.liabs.bank, 12000);
  // 重复买断同一目标被拒绝
  assert.equal(A.buyout(g, 1, q).ok, false);
});

console.log(`\n🎉 第二批专项回归全部通过（${n} 组）`);
