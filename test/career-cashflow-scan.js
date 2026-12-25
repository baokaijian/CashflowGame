/* 全职业 × 50 年实际发薪推进扫描（101 年龄模式，12 职业 × 50 次年度结算 = 600 次）
   核心校验：
   1. 固定覆盖全部 12 个职业，保留职业原始负债，隔离随机事件与新投资；
   2. 严格通过 Engine.movePlayer 经过发薪日推进 50 年（20→70 岁），逐年摊还贷款、更新年龄与收支；
   3. 核对全部 600 次年度结算、贷款摊还、现金余额及月净现金流；
   4. 核对 56 岁对照值（汽修技师 ¥660/月、公司文员 ¥891/月）；
   5. 另附「静态未摊还压力对照」（仅作信息参考，不作为真实路径误报）；
   6. 任一必检项失败或职业覆盖不足，返回非零退出码。 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'js') + '/';
global.window = {};
for (const f of ['data-careers.js','data-board.js','data-cards-101.js','data-cards-202.js','engine.js','engine-actions.js'])
  eval(fs.readFileSync(DIR + f, 'utf8'));
for (const k of Object.keys(window)) if (!(k in global)) global[k] = window[k];

const E = window.Engine;
const money = v => (v < 0 ? '-¥' : '¥') + Math.abs(Math.round(v)).toLocaleString('en-US');

/* 为全部 12 个职业构造固定、可复现的 101 年龄模式单职业样本 */
function sampleForCareer(career) {
  for (let seed = 1; seed < 5000; seed++) {
    const g = E.newGame({ rule:'101', mode:'age', count:1, names:[career.name], seed });
    if (g.players[0].job.id === career.id) return { g, seed };
  }
  throw new Error('未能为职业生成固定样本：' + career.name);
}

const results = [];
const failures = [];
let totalSettlements = 0;

for (const career of CAREERS) {
  const { g, seed } = sampleForCareer(career);
  const p = g.players[0];
  let minCf = E.finance(p).cashflow;
  let minAge = p.age;
  let cfAt56 = null;
  const negAges = [];
  let deficits = 0;
  let yearsCleared = 0;

  // 隔离随机事件与新投资，仅按实际发薪日推进 50 年（20→70 岁）
  for (let yr = 1; yr <= 50; yr++) {
    const expectedAge = 20 + yr - 1;
    if (p.age !== expectedAge) failures.push(`${career.name} 第 ${yr} 次发薪前年龄应为 ${expectedAge}，实际 ${p.age}`);
    const cfBefore = E.finance(p).cashflow;
    if (p.age === 56) cfAt56 = cfBefore;
    if (cfBefore < minCf) { minCf = cfBefore; minAge = p.age; }
    if (cfBefore < 0) negAges.push(p.age);

    const cashBefore = p.cash;
    const plan = E.settlementPlan(p);
    p.pos = 1; // 下一格即发薪日（RAT_RACE[2]）
    const res = E.movePlayer(g, p, 1);
    totalSettlements++;

    if (!res.settled || res.settled.yearsPaid !== 1) {
      failures.push(`${career.name} 第 ${yr} 次发薪未按 1 年结算`);
    }
    if (p.age !== expectedAge + 1 || p.settledYears !== yr) {
      failures.push(`${career.name} 第 ${yr} 次发薪后年龄/年数异常（age=${p.age}, settledYears=${p.settledYears}）`);
    }
    if (res.deficit > 0) {
      deficits++;
      failures.push(`${career.name} ${expectedAge}→${expectedAge + 1} 岁出现年度缺口 ${money(res.deficit)}`);
    } else if (p.cash !== cashBefore + plan.amount) {
      failures.push(`${career.name} 第 ${yr} 次发薪余额对账不符（${p.cash} !== ${cashBefore + plan.amount}）`);
    }
    if (!Number.isFinite(p.cash) || p.cash < 0) {
      failures.push(`${career.name} 第 ${yr} 次发薪后现金异常：${p.cash}`);
    }
    for (const k of E.LOAN_KEYS) {
      if (!Number.isFinite(p.liabs[k]) || p.liabs[k] < 0) {
        failures.push(`${career.name} 贷款 ${k} 余额异常：${p.liabs[k]}`);
      }
    }
    yearsCleared++;
  }

  // 70 岁最终状态检查
  const cf70 = E.finance(p).cashflow;
  if (cf70 < minCf) { minCf = cf70; minAge = p.age; }
  if (cf70 < 0) negAges.push(p.age);
  const remainingDebt = E.LOAN_KEYS.reduce((s, k) => s + p.liabs[k], 0);

  results.push({
    id: career.id, name: career.name, seed, base: career.salary,
    minCf, minAge, cfAt56, endCash: p.cash, remainingDebt, negAges, deficits, yearsCleared
  });
}

// 必须覆盖全部 12 职业 × 50 年 = 600 次结算
if (results.length !== CAREERS.length) failures.push(`职业覆盖不足：${results.length}/${CAREERS.length}`);
if (totalSettlements !== CAREERS.length * 50) failures.push(`结算次数不足：${totalSettlements}/${CAREERS.length * 50}`);

// 校验 56 岁汽修技师（¥660/月）与公司文员（¥891/月）
const mechanic = results.find(r => r.name === '汽修技师');
const secretary = results.find(r => r.name === '公司文员');
if (!mechanic || mechanic.cfAt56 !== 660) failures.push(`56 岁汽修技师预期 ¥660/月，实际 ${mechanic && money(mechanic.cfAt56)}`);
if (!secretary || secretary.cfAt56 !== 891) failures.push(`56 岁公司文员预期 ¥891/月，实际 ${secretary && money(secretary.cfAt56)}`);

console.log(`职业覆盖 ${results.length}/${CAREERS.length} · 实际发薪推进共 ${totalSettlements} 次年度结算（每职业 50 年）\n`);
console.log('职业'.padEnd(14) + '基础工资'.padStart(10) + '56岁月净额'.padStart(12) + '最低月净额'.padStart(12) + ' 最低年龄' + '70岁现金'.padStart(14) + '  70岁剩余负债');
console.log('-'.repeat(92));
results.slice().sort((a, b) => a.minCf - b.minCf).forEach(r => {
  console.log(
    r.name.padEnd(14) +
    money(r.base).padStart(10) +
    money(r.cfAt56).padStart(12) +
    money(r.minCf).padStart(12) +
    String(r.minAge + ' 岁').padStart(9) +
    money(r.endCash).padStart(14) + '  ' +
    money(r.remainingDebt)
  );
});

/* 单列静态压力对照（仅改年龄不摊还旧负债）：用于区分“未还贷压力”与“真实发薪轨迹” */
console.log('\n[静态未摊还压力对照（仅改年龄不摊还负债，不计作必检失败）]');
const staticNeg = [];
for (const career of CAREERS) {
  const { g } = sampleForCareer(career);
  const p = g.players[0];
  const neg = [];
  for (let age = 20; age <= 70; age++) {
    p.age = age;
    E.refreshLife(g, p);
    if (E.finance(p).cashflow < 0) neg.push(age);
  }
  if (neg.length) staticNeg.push(`${career.name}(${neg[0]}–${neg[neg.length - 1]}岁)`);
}
console.log('  · 静态未摊还下会转负的职业：' + (staticNeg.length ? staticNeg.join('、') : '无'));

const bad = results.filter(r => r.negAges.length > 0);
if (bad.length) failures.push(`${bad.length}/${results.length} 个职业在真实发薪轨迹上出现转负：${bad.map(r => r.name).join('、')}`);

console.log('');
if (failures.length) {
  console.log(`❌ 基础年度结算验证失败（${failures.length} 项）：\n   - ` + failures.join('\n   - '));
  process.exit(1);
}
console.log(`✅ 全部 ${results.length} 个职业共 ${totalSettlements} 次基础年度结算验证通过（56 岁汽修技师 ${money(mechanic.cfAt56)}/月、公司文员 ${money(secretary.cfAt56)}/月，全程现金流为正）`);
