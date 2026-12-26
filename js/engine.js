/* ==========================================================================
   engine.js — 游戏核心引擎（纯逻辑，无 DOM 依赖）
   规则依据：《富爸爸穷爸爸》现金流游戏完整规则文档（101 + 202 整合版）
   ========================================================================== */
(function(){
'use strict';

/* ------------------------------ 工具 ------------------------------ */
const money = n => (n<0?'-¥':'¥') + Math.abs(Math.round(n)).toLocaleString('en-US');
const moneyK = n => '¥' + Math.round(n).toLocaleString('en-US');
function shuffle(a, rnd){
  const arr = a.slice();
  for(let i=arr.length-1;i>0;i--){ const j = Math.floor((rnd?rnd():Math.random())*(i+1)); [arr[i],arr[j]]=[arr[j],arr[i]]; }
  return arr;
}
function pick(arr, rnd){ return arr[Math.floor((rnd?rnd():Math.random())*arr.length)]; }
/* 保留原有种子算法和开局顺序；状态本身可序列化，闭包在恢复时重新绑定。 */
function randomState(seed){
  return {version:1,state:seed==null?Math.floor(Math.random()*0x80000000):(Number(seed)&0x7fffffff)};
}
function randomSource(state){
  return function(){
    state.state=(state.state*1103515245+12345)&0x7fffffff;
    return state.state/0x80000000;
  };
}
function restoreRandom(g){
  if(!g.rngState){
    // 同一旧备份每次迁移到同一未来序列；不依赖导入时间、对象键序或新随机数。
    const stable=x=>Array.isArray(x)?x.map(stable):x && typeof x==='object'
      ? Object.fromEntries(Object.keys(x).sort().filter(k=>typeof x[k]!=='function').map(k=>[k,stable(x[k])])):x;
    const source=JSON.stringify(stable({rule:g.rule,mode:g.mode,round:g.round,turnNo:g.turnNo,
      cur:g.cur,players:g.players,decks:g.decks,market:g.market,lastDice:g.lastDice}));
    let seed=2166136261;
    for(let i=0;i<source.length;i++)seed=Math.imul(seed^source.charCodeAt(i),16777619)>>>0;
    g.rngState=randomState(seed);g.rngMigrated=true;g.rngMigrationMethod='saved-content-v1';
    log(g,'旧存档没有随机历史：按备份内容固定后续随机进度，同一份旧档再次导入不会换序列；这不是过去的种子。','info');
  }
  const s=g.rngState;
  if(s.version!==1 || !Number.isInteger(s.state) || s.state<0 || s.state>0x7fffffff)
    throw new Error('随机状态无效或版本不支持');
  g.rng=randomSource(s);
  Object.values(g.decks).forEach(deck=>{deck.rnd=g.rng;});
  return g;
}

/* ------------------------------ 卡组 ------------------------------ */
/* ★ 牌堆必须记住自己的随机源：牌抽完重洗时若退回 Math.random()，
   同一个 seed 下「前一轮可复现、重洗之后不可复现」—— 确定性会从中间断掉。 */
function makeDeck(cards, rnd){
  return { draw: shuffle(cards, rnd), disc: [], total: cards.length, rnd: rnd || null };
}
function drawCard(deck, onReshuffle){
  if(deck.draw.length === 0){
    deck.draw = shuffle(deck.disc, deck.rnd); deck.disc = [];
    if(onReshuffle) onReshuffle();
  }
  return deck.draw.pop() || null;
}
function deckLeft(deck){ return deck.draw.length; }

/* ------------------------------ 贷款计划 ------------------------------ */
/* 统一口径：六类负债都是「等额本息」，每笔贷款都有明确的
   剩余本金 / 合同月供 / 月利率 / 剩余期数 / 剩余利息，且全部支持提前还款。
   ★ 期数不写死，而是由 (剩余本金, 月利率, 合同月供) 反推 ——
     这样职业卡上的月供与现有现金流一分不变，只是把原本缺失的
     「还了多少期、还剩几期、还剩多少利息」补齐。
   ★ liabs.* 仍然只存【剩余本金】这一个数字：净资产、破产清算、存档格式零改动。 */
const LOAN_KEYS = ['home','school','car','credit','other','bank'];
const numOr = v => (typeof v === 'number' && isFinite(v)) ? v : 0;
const numOrDef = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : d;
function loanType(key){
  const t = (window.LOAN_TYPES || {})[key];
  return t || { nm:key, rate:0.004, prepayRate:0, minPeriod:0, kind:'annuity', note:'' };
}
/* 等额本息：由 (本金, 月利率, 期数) 求月供 */
function dueOf(balance, rate, n){
  const b = numOr(balance);
  if(b <= 0) return 0;
  if(rate <= 0) return Math.ceil(b / Math.max(1, n));
  if(!n || n <= 0) return Math.ceil(b * (1 + rate));
  const f = Math.pow(1 + rate, n);
  return Math.ceil(b * rate * f / (f - 1));
}
/* ------------------------------ 时间口径 ------------------------------ */
/* 每经过一个发薪日 / 分红日结算 1 年，并让该玩家长 1 岁。
   回合只表示行动顺序，不推进年龄；没有积欠或额外补结。 */

function monthsPerPayday(){
  return (window.TIME && window.TIME.monthsPerPayday) || 12;
}
/* 一年有多少个月 —— 目前与 monthsPerPayday 相等，但概念不同：
   前者是「利率年化的分母」，后者是「一次发薪日结算的月数」。
   分开定义，将来若要改成「半年结算一次」，只需改 monthsPerPayday。 */
function monthsPerYear(){
  return (window.TIME && window.TIME.monthsPerYear) || 12;
}
/* 期数（月）→ 年。向上取整：还剩 1 期也要说「还剩 1 年」，
   说「还剩 0 年」会让玩家以为已经还清了。 */
function toYears(periods){
  if(periods == null || !isFinite(periods)) return periods;   /* Infinity（还不完）原样透传 */
  return Math.ceil(numOr(periods) / monthsPerPayday());
}
/* 已还期数 → 已还年数（向下取整：不满一年不算一年） */
function toYearsFloor(periods){
  if(periods == null || !isFinite(periods)) return periods;
  return Math.floor(numOr(periods) / monthsPerPayday());
}
/* 月度金额 → 年度金额。界面统一读它，不要各处自己 ×12 */
function annual(v){ return Math.round(numOr(v) * monthsPerPayday()); }

/* 等额本息：由 (本金, 月利率, 月供) 反推剩余期数；月供不足以覆盖利息时返回 Infinity */
function periodsOf(balance, rate, due){
  const b = numOr(balance), d = numOr(due);
  if(b <= 0) return 0;
  if(d <= 0) return Infinity;
  if(rate <= 0) return Math.ceil(b / d);
  const cover = b * rate;
  if(d <= cover) return Infinity;
  return Math.ceil(-Math.log(1 - cover / d) / Math.log(1 + rate));
}
/* 职业卡上的月供（旧存档没有贷款计划时回落用） */
function cardDue(p, key){
  const job = p.job || {};
  if(key === 'home')   return numOr(job.home);
  if(key === 'school') return numOr(job.school);
  if(key === 'car')    return numOr(job.car) || Math.round(numOr(p.liabs && p.liabs.car) * 0.025);
  if(key === 'credit') return numOr(job.credit);
  return 0;
}
/* 建立 / 补齐贷款计划。旧存档（没有 p.loans）在首次访问时自动补出来 */
function ensureLoans(p){
  if(!p) return p;
  if(!p.liabs) p.liabs = { home:0, school:0, car:0, credit:0, bank:0, other:0, extraPay:0 };
  if(!p.loans || typeof p.loans !== 'object') p.loans = {};
  /* 旧存档兼容：早期组合卡把负债写在 extra 上；它的月供记在 extraPay 里，建计划时并进去 */
  const legacy = numOr(p.liabs.extra) > 0;
  if(legacy){
    p.liabs.other = numOr(p.liabs.other) + numOr(p.liabs.extra);
    p.liabs.extra = 0;
  }
  const extra = p._pfExtra || null;          /* 202 组合卡附带的月供，并入对应贷款 */
  LOAN_KEYS.forEach(key=>{
    const bal = numOr(p.liabs[key]);
    let m = p.loans[key];
    const fresh = !m || typeof m !== 'object';
    if(fresh) m = p.loans[key] = { base:bal, due:cardDue(p, key), periods:0 };
    if(typeof m.base !== 'number')    m.base = bal;
    if(typeof m.due !== 'number')     m.due = cardDue(p, key);
    if(typeof m.periods !== 'number') m.periods = 0;
    if(bal > m.base) m.base = bal;                    /* 中途又借了 → 原本金跟进 */
    if(extra && extra[key]) m.due += numOr(extra[key]);
    if(fresh && legacy && key === 'other' && numOr(p.liabs.extraPay) > 0){
      m.due = numOr(p.liabs.extraPay);                /* 旧档把这笔月供记在 extraPay 上，迁移过来 */
      p.liabs.extraPay = 0;
    }
  });
  if(extra) delete p._pfExtra;
  return p;
}
/* 当前月供：信用贷按余额计息，其余用合同月供 */
function loanDue(p, key){
  ensureLoans(p);
  const bal = numOr(p.liabs[key]);
  if(bal <= 0) return 0;
  const t = loanType(key);
  if(t.kind === 'revolving') return Math.round(bal * t.rate);
  const m = p.loans[key];
  const due = numOr(m && m.due) || cardDue(p, key) || Math.round(bal * t.rate);
  return Math.min(due, bal + Math.round(bal * t.rate));
}
/* 单笔贷款的全貌：贷款管家面板与复盘报告都用它 */
function loanInfo(p, key){
  ensureLoans(p);
  const t = loanType(key), bal = numOr(p.liabs[key]);
  const m = p.loans[key] || { base:bal, due:0, periods:0 };
  const due = loanDue(p, key);
  const revolving = t.kind === 'revolving';
  const remaining = (bal <= 0) ? 0 : (revolving ? null : periodsOf(bal, t.rate, due));
  const interestLeft = (remaining === null || !isFinite(remaining)) ? null : Math.max(0, due * remaining - bal);
  const M = monthsPerPayday(), per = numOr(m.periods);
  return {
    key, nm:t.nm, note:t.note, kind:t.kind,
    rate:t.rate, rateAnnual:t.rate * monthsPerYear(), prepayRate:t.prepayRate, minPeriod:t.minPeriod,
    balance:bal, due, dueYear:loanSchedule(p).loans[key].total,          /* 月供与年供，界面按「年」展示 */
    base:numOr(m.base), periods:per,
    /* ★ 期限一律以【年】对外：remainingYears 才是给玩家看的那个数，
       remaining（月）只留给提前还款的计算用 —— 两者不要混着放进界面。 */
    remaining, remainingYears: toYears(remaining),
    paidYears: toYearsFloor(per),
    interestLeft, interestLeftYear: interestLeft == null ? null : Math.round(interestLeft),
    revolving,
    canPrepay: bal > 0 && per >= t.minPeriod,
    canPrepayYears: Math.floor(t.minPeriod / M)
  };
}
/* 预演未来一年的逐月本息。预览和实结共用，尾期仅付剩余本息，结清后停扣。
   信用贷保持只付息规则；生活费用不随贷款余额或月供变化。 */
function loanSchedule(p){
  ensureLoans(p);
  const months=Array.from({length:monthsPerPayday()},()=>0), loans={};
  LOAN_KEYS.forEach(key=>{
    const t=loanType(key), start=numOr(p.liabs[key]), due=loanDue(p,key);
    let balance=start, periods=0, total=0;
    const payments=months.map((_,i)=>{
      if(balance<=0) return 0;
      const interest=Math.round(balance*t.rate);
      const payment=t.kind==='revolving'?due:Math.min(due,balance+interest);
      if(t.kind!=='revolving'){
        balance=Math.max(0,balance-Math.max(0,payment-interest));
        periods++;
      }
      months[i]+=payment; total+=payment;
      return payment;
    });
    loans[key]={start,balance,periods,total,payments};
  });
  return {months,loans,total:months.reduce((s,n)=>s+n,0)};
}
function amortize(g,p,schedule){
  if(!p || p.out) return;
  const plan=schedule || loanSchedule(p);
  LOAN_KEYS.forEach(key=>{
    const row=plan.loans[key];
    p.liabs[key]=row.balance;
    p.loans[key].periods+=row.periods;
    if(row.start>0 && row.balance===0){
      const n=p.loans[key].periods;
      log(g,`${p.name} 的${loanType(key).nm}已还清（共摊还 ${n} 期 ≈ ${toYears(n)} 年），后续月份不再扣该笔月供`,'good',p.name,{pid:p.id,scope:'private'});
    }
  });
}
/* 提前还款「预演」：只计算不落账。
   ★ 界面上的预览与真正扣款共用这一个函数，杜绝「算一套、扣另一套」的偏差。
   amount = 本次还本额；mode = 'shorten'（月供不变·缩短期限，默认）| 'reduce'（期限不变·减少月供）
   应还现金 = 还本额 + 违约金；违约金 = 还本额 × 该类贷款的 prepayRate（房贷/助学/信用贷/其他为 0） */
function prepayPlan(p, key, amount, mode){
  ensureLoans(p);
  const t = loanType(key), info = loanInfo(p, key);
  const plan = { ok:false, msg:'', key, nm:t.nm, t, info, mode:'shorten' };
  if(info.balance <= 0){ plan.msg = `${t.nm}已经结清，无需还款。`; return plan; }
  if(!info.canPrepay){ plan.msg = `${t.nm}需还满 ${t.minPeriod} 期后才能提前还款（目前已还 ${info.periods} 期）。`; return plan; }
  let amt = Math.round(numOr(amount));
  if(amt <= 0){ plan.msg = '提前还款金额需大于 0。'; return plan; }
  amt = Math.min(amt, info.balance);
  const cleared = amt >= info.balance;
  if(!cleared && !info.revolving && info.due > 0 && amt < info.due){
    plan.msg = `部分提前还款不得低于 1 期月供（${money(info.due)}）；想一次还清请直接选「结清全部」。`;
    return plan;
  }
  const fee = Math.round(amt * t.prepayRate);
  const need = amt + fee;
  if(p.cash < need){
    plan.msg = `现金不足：本次需支付 ${money(need)}（还本 ${money(amt)}${fee ? ` + 违约金 ${money(fee)}` : ''}）。`;
    return plan;
  }
  const newBal = info.balance - amt;
  let newDue = info.due, newRem = info.remaining;
  if(cleared){ newDue = 0; newRem = 0; }
  else if(info.revolving){ newDue = Math.round(newBal * t.rate); newRem = null; }
  else if(mode === 'reduce'){
    /* 期限不变·减少月供：按「原剩余期数」重算月供 */
    const n = (isFinite(info.remaining) && info.remaining > 0) ? info.remaining : periodsOf(info.balance, t.rate, info.due);
    newDue = dueOf(newBal, t.rate, n);
  } else {
    /* 月供不变·缩短期限 */
    newRem = periodsOf(newBal, t.rate, info.due);
  }
  const newInt = (newRem === null || !isFinite(newRem)) ? null : Math.max(0, newDue * newRem - newBal);
  const projected=Object.assign({},p,{liabs:Object.assign({},p.liabs,{[key]:newBal}),
    loans:Object.fromEntries(Object.entries(p.loans||{}).map(([k,v])=>[k,Object.assign({},v)]))});
  if(projected.loans[key]) projected.loans[key].due=newDue;
  const expenseBefore=p.inFT?ftExpenseOf(p):finance(p).totalExpenses;
  const expenseAfter=p.inFT?ftExpenseOf(projected):finance(projected).totalExpenses;
  return Object.assign(plan, {
    budget:{before:expenseBefore,after:expenseAfter,saving:expenseBefore-expenseAfter,
      yearBefore:settlementPlan(p).expense,yearAfter:settlementPlan(projected).expense,
      yearSaving:settlementPlan(p).expense-settlementPlan(projected).expense},
    ok:true, amt, fee, need, cleared,
    mode: cleared ? 'settle' : (mode === 'reduce' ? 'reduce' : 'shorten'),
    before:{ due:info.due, remaining:info.remaining, interestLeft:info.interestLeft, balance:info.balance },
    after:{ due:newDue, remaining:newRem, interestLeft:newInt, balance:newBal },
    savedInterest:(info.interestLeft != null && newInt != null) ? Math.max(0, info.interestLeft - newInt) : null
  });
}
/* 提前还款：预演通过后落账 —— 扣现金、减本金、按所选方式更新还款计划 */
function prepay(g, p, key, amount, mode){
  const blocked = actionBlockReason(g, p, 'prepay');
  if(blocked) return { ok:false, msg:blocked };
  if(typeof amount !== 'number' || !Number.isFinite(amount)) return { ok:false, msg:'提前还款金额无效。' };
  const plan = prepayPlan(p, key, amount, mode);
  if(!plan.ok) return plan;
  const t = plan.t;
  p.cash -= plan.need;
  p.liabs[key] = Math.max(0, plan.after.balance);
  if(plan.after.balance > 0 && !plan.info.revolving && plan.mode === 'reduce'){
    p.loans[key].due = plan.after.due;
  }
  const cleared = plan.after.balance <= 0;
  log(g, `${p.name} 提前偿还${t.nm} ${money(plan.amt)}${plan.fee ? `（违约金 ${money(plan.fee)}）` : ''}${cleared ? '，该笔贷款已结清' : `，剩余本金 ${money(plan.after.balance)}`}`, cleared ? 'good' : 'info', p.name, {pid:p.id,scope:'private'});
  milestone(g, p, `第 ${g.round} 轮提前偿还${t.nm} ${money(plan.amt)}${plan.fee ? `（违约金 ${money(plan.fee)}）` : ''}${cleared ? '，贷款结清' : `，剩余 ${money(plan.after.balance)}`}`, 'info');
  return { ok:true, paid:plan.need, fee:plan.fee, principal:plan.amt, cleared, mode:plan.mode,
    before:plan.before, after:plan.after, savedInterest:plan.savedInterest };
}

/* ------------------------------ 人生阶段与精力 ------------------------------ */
/* 借鉴「财富流沙盘」的三层人生结构与精力机制，并结合中国现实标定。
   设计前提：下面这些量【全部推导自年龄】，而不是散落在各处手写常数 ——
   于是「年龄推进 → 收入与支出结构随之变化」成为一条可验证的因果链。 */
function curveAt(curve, age, key){
  for(let i=0;i<curve.length;i++) if(age <= curve[i].age) return curve[i][key];
  return curve[curve.length-1][key];
}
function salaryStageOf(g, p){
  const age = ageOf(g, p), C = window.SALARY_CURVE;
  for(let i=0;i<C.length;i++) if(age <= C[i].to) return C[i];
  return C[C.length-1];
}
function lifeStageOf(g, p){
  const age = ageOf(g, p), L = window.LIFE_STAGES;
  for(let i=0;i<L.length;i++) if(age <= L[i].to) return L[i];
  return L[L.length-1];
}
/* 精力上限：随年龄衰减（40 岁后体力与恢复力明显下降） */
function energyMax(g, p){ return curveAt(window.ENERGY.maxCurve, ageOf(g, p), 'max'); }
/* 每回合自然恢复；健康危机期间打对折 —— 身体处在恢复期，休息效率本身就低 */
function energyRecover(g, p){
  let v = curveAt(window.ENERGY.recoverCurve, ageOf(g, p), 'v');
  if(numOr(p.crisisTurns) > 0) v = Math.round(v / 2);
  return v;
}
/* 每回合「持有」维护精力：金融资产几乎不需要打理，房产 / 企业 / 持仓期权才持续占用时间。
   这正是「长期持有指数基金」与「自己开店」在真实世界里最本质的差别之一。 */
/* 参数随持仓保存；旧档从原卡名称 / tier 恢复，无法识别时使用一般经营。
   不使用随机数，反复渲染、恢复和交易不会重抽经营属性。 */
function operationProfile(kind,item){
  if(item.operating) return item.operating;
  const cfg=window.OPERATIONS, profiles=cfg.profiles;
  const cards=[...(window.DECK_SMALL||[]),...(window.DECK_BIG||[]),...(window.DECK_CAPGAIN||[]),
    ...(window.DECK_CASHFLOW||[]),...(window.FT_BUSINESSES||[])];
  const name=assetName(item).replace(/ · 特许经营$/, '');
  const source=cards.find(c=>c.nm===name && (kind==='ftBusiness' ? c.id===item.bizId : c.kind===(kind==='realEstate'?'realestate':kind)));
  const id=item.opProfile || (source && source.opProfile) || (kind==='realEstate'
    ? (item.tier==='park'?'parking':item.tier==='com'?'commercial':name.includes('老破小')?'agingHousing':'housing')
    : (['self','brand','equity'].includes(item.tier)?item.tier:'standard'));
  return Object.assign({id},profiles[id]||profiles.standard);
}
function stampOperation(kind,item){
  if(['realEstate','business','ftBusiness'].includes(kind) && !item.operating)
    item.operating=operationProfile(kind,item);
  return item;
}
function managementFee(item){
  return Math.round(Math.max(0,numOr(item.cf))*numOr(item.orgContract && item.orgContract.fee));
}
function assetCashflow(item){ return numOr(item.cf)-managementFee(item); }
/* 同一物理房产的多笔份额只算一个项目；规模优惠限于同类经营。
   按平均工作量计算，数组顺序不影响精力；第六项起另加协调负担。 */
function operatingSummary(p){
  const cfg=window.OPERATIONS, projects=new Map();
  ['realEstate','business','ftBusiness'].forEach(kind=>(p.assets[kind]||[]).forEach((item,i)=>{
    const op=operationProfile(kind,item), share=kind==='realEstate'?holdingShare(item):1;
    const key=kind+':'+(kind==='realEstate'&&item.propertyId?item.propertyId:i);
    const row=projects.get(key)||{kind,group:op.group,label:op.label,share:0,work:0};
    row.share+=share;
    row.work+=share*op.upkeep*numOrDef(item.orgContract && item.orgContract.upkeep,1);
    projects.set(key,row);
  }));
  const groups=new Map();
  projects.forEach(row=>{
    if(row.share<=0) return;
    const work=row.work/row.share*(row.kind==='realEstate'?0.25+0.75*Math.min(1,row.share):1);
    const key=row.kind+':'+row.group, group=groups.get(key)||{label:row.label,count:0,base:0};
    group.count++;group.base+=work;groups.set(key,group);
  });
  const rows=[...groups.values()].map(row=>{
    const scaled=row.base/row.count*(1+cfg.scaleDiscount*(row.count-1));
    return Object.assign(row,{saving:row.base-scaled,upkeep:scaled});
  });
  const count=projects.size, overload=cfg.overload*Math.pow(Math.max(0,count-cfg.capacity),2);
  const trading=(p.options||[]).length*window.ENERGY.upkeep.option+(p.shorts||[]).length*window.ENERGY.upkeep.short;
  return {rows,count,base:rows.reduce((s,r)=>s+r.base,0),saving:rows.reduce((s,r)=>s+r.saving,0),
    overload,trading,total:Math.ceil(rows.reduce((s,r)=>s+r.upkeep,0)+overload+trading-1e-9)};
}
function energyUpkeep(p){ return operatingSummary(p).total; }

function isJobless(p){ return numOr(p.joblessNeed) > 0 && numOr(p.joblessProgress) < numOr(p.joblessNeed); }
/* 旧档没有出生年份：保留原人数与支出，从迁移年龄起计龄，不猜测过去。
   旧档缴费历史同样缺失，以已度过的退休前年数作兼容估计并明确标记。 */
function ensureFamily(p){
  const age=numOrDef(p.age,AGE_START),retireAge=window.SOLO.retireAge;
  if(!p.family){
    const prior=Math.max(0,Math.min(age,retireAge)-AGE_START);
    p.family={version:1,children:[],contributionYears:prior,estimatedContributionYears:prior,lastYearAge:age-1};
  }
  const family=p.family;
  while(family.children.length<numOr(p.children)) family.children.push({
    id:'child-'+(family.children.length+1),birthAge:age,ageUnknown:true
  });
  p.children=family.children.length;
  return family;
}
function childStage(age){
  const F=window.FAMILY;
  return age<F.childAdultAge?{label:'未成年',ratio:1}:age<F.childIndependentAge?
    {label:'成年过渡期',ratio:F.adultSupportRatio}:{label:'已独立',ratio:0};
}
function familySummary(p){
  const f=ensureFamily(p),F=window.FAMILY,age=numOrDef(p.age,AGE_START);
  const children=f.children.map(child=>{
    const years=Math.max(0,age-child.birthAge),stage=childStage(years);
    return {...child,age:years,stage:stage.label,expense:Math.round(numOr(p.job.perChild)*stage.ratio)};
  });
  const contributionYears=Math.max(0,numOr(f.contributionYears));
  const pensionRatio=window.SOLO.pensionRatio*Math.min(1,contributionYears/F.pensionFullYears);
  const base=numOrDef(p.baseSalary,numOr(p.job.salary));
  const medicalRate=p.retired?Math.min(F.medicalMaxRate,F.medicalBaseRate+
    Math.max(0,age-window.SOLO.retireAge)*F.medicalAnnualStep):0;
  return {children,childExpense:children.reduce((sum,c)=>sum+c.expense,0),
    dependentCount:children.filter(c=>c.expense>0).length,contributionYears,
    estimatedContributionYears:numOr(f.estimatedContributionYears),pensionRatio,pension:Math.round(base*pensionRatio),
    medicalBase:Math.round(base*medicalRate),medicalRate,crisisMedical:numOr(p.medicalExp)};
}
function addChild(g,p){
  const f=ensureFamily(p);
  if(f.children.length>=3) return false;
  f.children.push({id:'child-'+(f.children.length+1),birthAge:ageOf(g,p),ageUnknown:false});
  p.children=f.children.length;
  return true;
}
/* 只在真实年度结算中调用；同龄重复回调不能重复增加缴费年数。 */
function settleFamilyYear(g,p,since){
  const f=ensureFamily(p);
  if(since<=f.lastYearAge) return;
  if(!p.inFT && !p.retired && !isJobless(p) && numOr(p.salary)>0) f.contributionYears++;
  f.lastYearAge=since;
  f.children.forEach(child=>{
    const before=childStage(Math.max(0,since-child.birthAge)),after=childStage(Math.max(0,since+1-child.birthAge));
    if(before.ratio===after.ratio) return;
    const expense=Math.round(numOr(p.job.perChild)*after.ratio);
    const text=`${p.name} 的第 ${f.children.indexOf(child)+1} 个孩子${child.ageUnknown?'按更新后记录年数':''}进入${after.label}，下一年月养育支出调整为 ${money(expense)}`;
    log(g,text,'good',p.name);milestone(g,p,text,'good');
  });
}
/* 按年龄与就业状态重算：工资、个税、生活支出系数、赡养支出、精力上限。
   ★ 之所以把结果【写回玩家字段】而不是改 finance 的签名，是为了让 finance(p) 保持原样 ——
     否则几十处调用点都要改成 finance(g,p)，风险远大于收益。 */
function refreshLife(g, p){
  if(!p || !g) return p;
  ensureFamily(p);
  const sc = salaryStageOf(g, p), ls = lifeStageOf(g, p);
  if(typeof p.baseSalary !== 'number') p.baseSalary = numOrDef(p.job && p.job.salary, 0);
  p.salaryMult  = sc.mult;
  p.salaryPhase = sc.phase;
  p.lifeStage   = ls.nm;
  /* 失业期间生活支出下调：失业后家庭会砍掉非必要消费（见 UNEMPLOYMENT.lifeCut）。
     ⚠️ 必须用【折减后】的系数写回 p.lifeCoef，让 finance / 界面 / 复盘读同一个值 ——
        若只在这里算一次而 let finance 自己再乘，就会出现两套口径。 */
  p.lifeCoef    = ls.coef * (isJobless(p) ? numOrDef(window.UNEMPLOYMENT.lifeCut, 1) : 1);
  p.elderRatio  = ls.elderRatio || 0;
  /* 退休断崖（仅单人模式）：到了退休年龄，工资停发，改领养老金。
     现实依据：我国城镇职工养老金替代率约 40%—50%，即退休后收入只有在职时的
     一半上下 —— 这正是「只靠劳动收入」的人生在 61 岁会遇到的那道台阶。
     多人模式保留原工资规则，各自到 70 岁后结束行动。 */
  const S = window.SOLO;
  p.retired = isSolo(g) && ageOf(g, p) >= S.retireAge;
  /* ★ 到了退休年龄就不再「求职」了：被裁后没能在退休前找到工作，
     结果就是直接退休领养老金 —— 而不是永远停在求职期。
     不清理会出现荒谬状态：65 岁还在「投递简历」，且因为求职期工资归零，
     连养老金都领不到，最后以「失业」之名破产。 */
  if(p.retired && numOr(p.joblessNeed) > 0){
    p.joblessNeed = 0; p.joblessProgress = 0;
  }
  /* 失业期间主动收入归零；低精力则绩效打折（现实里状态差会直接影响产出与奖金）。
     注：退休后不再进入求职期（见 startJobless），所以这里三者不会同时成立。 */
  let salary = p.retired ? familySummary(p).pension : p.baseSalary * sc.mult;
  if(isJobless(p)) salary = 0;
  else if(!p.retired && numOr(p.energy) < window.ENERGY.lowAt) salary = salary * window.ENERGY.lowSalaryMult;
  p.salary   = Math.round(salary);
  /* 赡养支出 = 实发工资 × 阶段比例。用【实发工资】而不是基础工资，
     这样失业（工资归零）时赡养负担也随之暂停 —— 现实中失去收入后，
     赡养通常由其他兄弟姐妹分担或降到最低限度，不会照旧全额支出。 */
  p.elderCare = Math.round(p.salary * p.elderRatio);
  /* 养老金免征个人所得税（《个人所得税法》第四条）；失业期间没有工资薪金所得，
     工资薪金个税同样不该计 —— 旧版只在退休时归零、失业时仍照扣，
     于是出现「没有收入却还在交税」，并且把失业期的缺口整体放大了。 */
  p.taxesCur  = (p.retired || isJobless(p))
    ? 0 : Math.round(numOrDef(p.job && p.job.taxes, 0) * sc.mult);
  return p;
}
function refreshAllLife(g){ g.players.forEach(p=>refreshLife(g, p)); }
function refreshAllEnergy(g){ g.players.forEach(p=>{ p.energy = Math.min(numOr(p.energy), energyMax(g, p)); }); }
/* 一次性精力投入：不足时拒绝，而不是把精力扣成负数 */
function spendEnergy(p, n){
  const need = Math.max(0, Math.round(n || 0));
  const cur  = numOr(p.energy);
  if(cur < need) return { ok:false, need, lack:need - cur };
  p.energy = cur - need;
  bump(p, 'energySpent', need);
  return { ok:true, need, lack:0 };
}
/* 回合结束时的精力结算：自然恢复 − 持有维护。归零即触发健康危机。 */
function tickEnergy(g, p){
  if(!p || p.out) return null;
  p.energy = Math.max(0, Math.min(energyMax(g, p), numOr(p.energy) + energyRecover(g, p) - energyUpkeep(p)));
  if(numOr(p.crisisTurns) > 0){
    p.crisisTurns--;
    if(p.crisisTurns <= 0){
      p.medicalExp = 0;
      log(g, `${p.name} 身体康复，医疗支出恢复正常`, 'good', p.name);
    }
  }
  // 已被禁止行动的休养回合不能再次续上休养期，否则高维护组合会永久无法掷骰。
  // 维护照扣、精力最低为零；恢复行动后仍可能再次过劳，不豁免经营负担。
  if(p.energy <= 0 && !p.pausedThisTurn) return healthCrisis(g, p);
  return null;
}
/* 健康危机：强制休养 + 持续医疗支出 + 精力只恢复一半。
   现实依据：长期过劳的代价不是「扣一笔罚款」，而是此后很长一段时间状态与现金流都被拖住。 */
function healthCrisis(g, p){
  const EN = window.ENERGY, f = finance(p);
  p.crisisTurns = EN.crisisTurns;                              /* 康复期：期间持续支付医疗支出 */
  p.medicalExp  = Math.round(f.totalExpenses * EN.crisisMedicalMult);  /* 每月医疗支出 ≈ 半个月开销 */
  p.skipTurns   = Math.max(numOr(p.skipTurns), EN.crisisRestTurns);
  p.energy      = Math.round(energyMax(g, p) * EN.crisisRecoverRatio);
  bump(p, 'crises');
  milestone(g, p, `第 ${g.round} 轮精力耗尽引发健康危机：强制休养 ${EN.crisisRestTurns} 个回合，此后每月新增医疗支出 ${money(p.medicalExp)}`, 'bad');
  log(g, `${p.name} 精力耗尽、健康亮红灯：强制休养 ${EN.crisisRestTurns} 个回合，每月新增医疗支出 ${money(p.medicalExp)}`, 'bad', p.name, {pid:p.id,scope:'private'});
  return { type:'health', by:p.id, name:p.name, medical:p.medicalExp, rest:EN.crisisRestTurns, energy:Math.round(p.energy) };
}
/* 失业：不再是「付一笔钱就结束」，而是进入求职期 —— 工资归零、支出照付。
   求职所需回合数随年龄上升（40 岁 / 50 岁两道门槛），
   这正是现实中「年龄越大越难再就业」的建模。 */
/* 保留旧接口供存档 / 调用方兼容。收入变化不补发、也不扣除未经过的年份。 */
function settleAtBreak(g, p){ return null; }

/* 退休只切换下一年的收入口径，刚结束的一年已在发薪日结清。 */
function retireBreakOf(g){
  if(!isSolo(g)) return null;
  const p = g.players[0];
  if(!p || p.out || p.retireSettled || ageOf(g, p) < window.SOLO.retireAge) return null;
  p.retireSettled = true;
  p.retireRound = g.round;
  const age = ageOf(g, p);
  const family=familySummary(p);
  milestone(g, p, `${age} 岁退休：已记录缴费 ${family.contributionYears} 年，此后养老金 ${money(family.pension)}/月（基础工资的 ${(family.pensionRatio*100).toFixed(1)}%），不额外补结`, 'info');
  return { by:p.id, age, years:0, amount:0, deficit:0 };
}

/* 终局只评档 / 排名，不产生第二笔收入或贷款摊还。 */
function finalSettle(g){
  g.finalSettled = [];
  return g.finalSettled;
}

function startJobless(g, p, severance){
  const U = window.UNEMPLOYMENT, age = ageOf(g, p);
  /* 退休之后不该再有「求职期」—— 这个年龄已经不会有人来招了。
     语义改成「退休返聘结束」：一次性少发一个月养老金，然后照常领。
     否则会出现「61 岁被裁 → 投简历 → 63 岁重新就业」这种明显不真实的流程。 */
  if(isSolo(g) && age >= window.SOLO.retireAge){
    refreshLife(g, p);
    const hit = Math.round(p.salary * (window.SOLO.retireShockMult || 1));
    const r = payCash(p, hit);           /* 已退休：没有离职补偿，只有退休金少发一个月 */
    bump(p, 'downsized'); bump(p, 'forcedCount');
    if(r.ok) bump(p, 'forcedTotal', r.paid);
    const paid = r.ok ? r.paid : 0;
    milestone(g, p, `第 ${g.round} 轮退休返聘结束（${age} 岁）：不进入求职期，退休金一次性少发 ${money(paid)}`, 'bad');
    log(g, `${p.name} 退休返聘结束（${age} 岁）：不再求职，退休金一次性少发 ${money(paid)}`, 'bad', p.name);
    return { ok:true, retired:true, hit:paid, shortfall:r.ok ? 0 : r.shortfall, need:0, severance:0 };
  }
  const need = U.effortBase + (age > 40 ? U.over40Extra : 0) + (age > 50 ? U.over50Extra : 0);
  /* 就业变化只影响下一个发薪日；离职补偿仍按事件即时支付。 */
  p.joblessProgress = 0;
  p.joblessNeed = need;
  if(severance) p.cash += severance;
  refreshLife(g, p);
  bump(p, 'downsized');
  milestone(g, p, `第 ${g.round} 轮被裁员失业，进入求职期（预计 ${need} 个回合），期间工资归零`, 'bad');
  log(g, `${p.name} 被裁员失业：工资归零，需要投入时间求职（预计 ${need} 个回合）${severance ? `，领取离职补偿 ${money(severance)}` : ''}`, 'bad', p.name);
  return { ok:true, need, severance:severance||0, brk:null };
}
/* 求职：消耗精力推进进度。精力不足时只能先休息，求职期相应拉长 ——
   越疲惫越难找到工作，这在现实中完全成立。 */
function jobHunt(g, p){
  if(!isJobless(p)) return { ok:false, msg:'当前有工作，无需求职。' };
  const U = window.UNEMPLOYMENT;
  const r = spendEnergy(p, U.huntEnergy);
  if(!r.ok) return { ok:false, msg:`精力不足：求职需要 ${U.huntEnergy} 点精力（当前 ${Math.round(numOr(p.energy))}）。先休息一回合更实际。` };
  p.joblessProgress = numOr(p.joblessProgress) + 1;
  const done = p.joblessProgress >= numOr(p.joblessNeed);
  if(done){
    p.joblessProgress = 0; p.joblessNeed = 0;
    refreshLife(g, p);
    bump(p, 'rehired');
    milestone(g, p, `第 ${g.round} 轮重新就业，工资恢复为 ${money(p.salary)}`, 'good');
    log(g, `${p.name} 重新就业成功，工资恢复为 ${money(p.salary)}`, 'good', p.name);
  } else {
    log(g, `${p.name} 投递简历、参加面试（求职进度 ${p.joblessProgress}/${p.joblessNeed}）`, 'info', p.name);
  }
  return { ok:true, done, progress:p.joblessProgress, need:p.joblessNeed, energy:U.huntEnergy, salary:p.salary };
}
/* 公益捐赠税前扣除的节税额估算（法规依据见 data-careers.js 的 DONATION 注释） */
function donationRefund(p, amount){
  const D = window.DONATION, f = finance(p);
  const taxable = Math.max(0, Math.round(f.inc.salary * D.taxableRatio));
  const deductible = Math.min(numOr(amount), Math.round(taxable * D.limit));
  return Math.round(deductible * D.marginalRate);
}
/* 银翅膀：做慈善获得的一次「掷 2 粒骰子」机会 */
function useWing(p){
  if(numOr(p.wings) > 0){ p.wings--; return true; }
  return false;
}

/* ------------------------------ 人生阶段（单人模式） ------------------------------ */
/* 阶段只是「把三张曲线讲成一个人这一生」的叙事层，本身不含任何数值 ——
   收入看 SALARY_CURVE、支出看 LIFE_STAGES、精力看 ENERGY，各有各的边界。
   这么做是为了避免「阶段说 ×1.35、工资表说 ×1.20」这类两套口径：
   界面上这两处是同时显示的，一旦对不上，玩家第一反应就是「系统算错了」。 */
function soloStageOf(g){
  const age = ageOf(g), S = window.SOLO_STAGES;
  for(let i=0;i<S.length;i++) if(age <= S[i].to) return i;
  return S.length-1;
}
function soloStage(g){ return window.SOLO_STAGES[soloStageOf(g)]; }
/* 年龄跨过阶段边界时播报一次。返回 null 表示没有发生切换（同一年内重复调用不会重复播报）。 */
function checkSoloStage(g){
  if(!isSolo(g)) return null;
  const i = soloStageOf(g);
  if(g.soloStage === i) return null;
  const prev = g.soloStage;
  g.soloStage = i;
  const st = window.SOLO_STAGES[i], p = current(g);
  log(g, `【人生阶段 ${i+1}/${window.SOLO_STAGES.length}】${st.nm} · ${st.range} · ${st.tag} —— 本期核心：${st.tension}`, 'info', p.name);
  if(p && !p.out) milestone(g, p, `第 ${g.round} 轮进入「${st.nm}」（${st.range} · ${st.tag}）：${st.tension}`, 'info');
  return { index:i, prev, stage:st };
}

/* ------------------------------ 生活基线 ------------------------------ */
/* 持续生活费用独立于偿债：还清贷款不再用新增生活补足抵消月供收益。 */
function lifeBaseHousing(p){
  const LB = window.LIFEBASE || {};
  const base = numOrDef(p.baseSalary, numOrDef(p.job && p.job.salary, 0));
  return Math.max(0, Math.round(base * numOrDef(LB.housingRate, 0) * numOrDef(p.lifeCoef, 1)));
}

/* 职业卡固定生活基准，只抵扣已计入的消费，绝不抵扣月供。
   gap 保留旧字段名以兼容界面，含义为尚未在 retail 中列示的生活费用。 */
function livingBudget(p,mult=1){
  ensureLoans(p);
  const cfg=window.LIFEBASE,j=p.job||{},coef=numOrDef(p.lifeCoef,1);
  const retail=Math.round(numOr(j.retail)*coef);
  const specs=[
    {key:'home',name:'住房',base:lifeBaseHousing(p),spending:0},
    {key:'car',name:'用车',base:Math.round(numOr(j.car)*cfg.carBudgetRatio*coef),spending:0},
    {key:'credit',name:'日常消费',base:retail+Math.round(numOr(j.credit)*cfg.consumptionBudgetRatio*coef),spending:retail}
  ];
  return specs.map(row=>{
    const base=Math.round(row.base*mult),spending=Math.round(row.spending*mult);
    const due=numOr(p.liabs[row.key])>0?loanDue(p,row.key):0;
    const covered=spending,gap=Math.max(0,base-covered);
    return {key:row.key,name:row.name,base,spending,due,covered,gap,total:covered+gap+due};
  });
}

/* ------------------------------ 财务计算 ------------------------------ */
/* 收入支出表 + 资产负债表（实时推导，任何操作后立即生效） */
function finance(p){
  ensureLoans(p);
  const family=familySummary(p);
  const inc = {
    salary:      p.salary || 0,
    interest:    (p.assets.savings||[]).reduce((s,x)=>s+x.interest,0),
    dividend:    (p.assets.funds||[]).reduce((s,x)=>s+x.interest,0),
    realEstate:  (p.assets.realEstate||[]).reduce((s,x)=>s+assetCashflow(x),0),   /* 联合购买时 cf 已按出资比例切分 */
    business:    (p.assets.business||[]).reduce((s,x)=>s+x.cf,0),
    ftBusiness:  (p.assets.ftBusiness||[]).reduce((s,x)=>s+x.cf,0)
  };
  /* 生活性支出随人生阶段浮动（35—55 岁是「三明治一代」的支出高峰）；
     赡养父母与医疗支出为阶段性的新增科目 */
  const lifeCoef = numOrDef(p.lifeCoef, 1);
  /* 生活费用与当前月供分列相加，不因还贷自动增加其他支出。 */
  const homeDue     = numOr(p.liabs.home) > 0 ? loanDue(p, 'home') : 0;
  const budgets=livingBudget(p);
  const housingBase=budgets[0].base,housingGap=budgets[0].gap;
  const carGap=budgets[1].gap,consumptionGap=budgets[2].gap;
  const exp = {
    taxes:  numOrDef(p.taxesCur, numOrDef(p.job.taxes, 0)),
    home:   homeDue,
    housingGap, carGap, consumptionGap,
    school: numOr(p.liabs.school) > 0 ? loanDue(p, 'school') : 0,
    car:    numOr(p.liabs.car)    > 0 ? loanDue(p, 'car')    : 0,
    credit: numOr(p.liabs.credit) > 0 ? loanDue(p, 'credit') : 0,
    otherLoan: numOr(p.liabs.other) > 0 ? loanDue(p, 'other') : 0,
    retail: Math.round(numOrDef(p.job.retail, 0) * lifeCoef),
    other:  Math.round(numOrDef(p.job.other, 0)  * lifeCoef),
    elder:  numOr(p.elderCare),
    medical:family.medicalBase+family.crisisMedical,
    extra:  p.liabs.extraPay || 0,
    children: family.childExpense,
    bank:   loanDue(p, 'bank')
  };
  const totalIncome   = inc.salary + inc.interest + inc.dividend + inc.realEstate + inc.business + inc.ftBusiness;
  const totalExpenses = exp.taxes+exp.home+exp.housingGap+exp.carGap+exp.consumptionGap+exp.school+exp.car+exp.credit+exp.retail+exp.other
    +exp.elder+exp.medical+exp.otherLoan+exp.extra+exp.children+exp.bank;
  const passive = inc.interest + inc.dividend + inc.realEstate + inc.business + inc.ftBusiness;
  const loanTotal = exp.home + exp.school + exp.car + exp.credit + exp.otherLoan + exp.bank;
  return { inc, exp, totalIncome, totalExpenses, cashflow: totalIncome - totalExpenses, passive,
           bankLoanPay: exp.bank, loanTotal, housingBase, housingGap, budgets };
}

/* 跳出老鼠赛跑的门槛 */
/* 出圈门槛的安全边际：被动收入 > 总支出 × 边际
   ★ 不再是「刚好覆盖」—— 真实财务自由留有缓冲（4% 法则隐含 25 倍年支出）。
     支出会波动（医疗、通胀、家庭变故），零缓冲意味着任何一次意外都会击穿，
     所以真实规划里没有人会在「被动收入 = 支出」那一刻辞职。 */
function escapeMargin(g){
  const Y = window.YIELD || {};
  return g && g.rule === '202'
    ? numOrDef(Y.safetyMargin202, 2.5)
    : numOrDef(Y.safetyMargin, 1.5);
}
/* 财务自由圈的企业达标线 —— 单一真源。
   ⚠️ 原先这个数字在 5 处硬编码（3 处胜利判定 + 2 处里程碑文案 + 1 处界面），
      改收益口径时必然漏改，所以收敛到这里。 */
function empireTarget(){
  return numOrDef((window.YIELD || {}).empireTarget, 20000);
}
function escapeTarget(g, p){
  const f = finance(p);
  return Math.round(f.totalExpenses * escapeMargin(g));
}
/* 出圈进度：完成度 = 被动收入 / 门槛。finance() 每次调用都重新推导，
   所以任何操作（买资产、还款、添丁）之后进度立即反映 —— 这就是「实时」的来源。

   ★ 门槛口径是【严格大于】，所以恰好等于门槛时仍需再涨 1 元。
     pctText 因此做了一件特殊处理：只有真的能出圈时才显示 100%，
     否则最多显示 99%。不然会出现「100% 却还不能出圈」这种自相矛盾的读法。 */
function escapeProgress(g, p){
  const f = finance(p), t = escapeTarget(g,p);
  const passive = f.passive;
  const canEscape = passive > t;
  const rawPct = t > 0 ? passive / t : 1;
  return {
    passive, target:t,
    pct: Math.min(1, rawPct),                                  /* 进度条填充比例 */
    pctText: canEscape ? 100 : Math.min(99, Math.floor(rawPct * 100)),
    gap: canEscape ? 0 : Math.round(t - passive) + 1,           /* 还差多少被动收入 */
    canEscape,
    escaped: !!p.inFT,
    status: p.inFT ? 'escaped' : (canEscape ? 'ready' : 'progress')
  };
}
/* 自由圈收入只来自当前持仓。finance.passive 已含自由圈企业并扣除机构管理费，
   不能再叠加企业收入，也不能使用旧档的 ftBase 出圈快照。 */
function ftMonthly(p){
  return finance(p).passive;
}
/* 资产总账面价值（用于净资产统计） */
function netWorth(p){
  let a = p.cash;
  a += p.assets.stocks.reduce((s,x)=>s+x.shares*x.cost,0);
  a += p.assets.realEstate.reduce((s,x)=>s+assetBookOf('realEstate',x)-projectDebt(x),0);
  a += p.assets.business.reduce((s,x)=>s+x.cost,0);
  a += p.assets.ftBusiness.reduce((s,x)=>s+x.cost,0);
  a += p.assets.savings.reduce((s,x)=>s+x.cost,0);
  a += p.assets.funds.reduce((s,x)=>s+x.cost,0);
  a += p.assets.lands.reduce((s,x)=>s+x.cost,0);
  a += p.assets.collectibles.reduce((s,x)=>s+x.cost,0);
  ensureLoans(p);
  let debt = 0;
  LOAN_KEYS.forEach(k=> debt += numOr(p.liabs[k]));
  return a - debt;
}
function valuedNetWorth(g,p){
  ensureLoans(p);
  return p.cash+appraiseAll(g,p).value-p.assets.realEstate.reduce((s,r)=>s+projectDebt(r),0)
    -LOAN_KEYS.reduce((s,k)=>s+numOr(p.liabs[k]),0);
}

/* ------------------------------ 财务自由圈的收支 ------------------------------ */
/* 旧版顺流层【只发钱、不扣支出】：分红日按毛被动收入入账，于是现金无上限增长
   （实测期末中位 ¥100 万+），「财务自由」变成了一个绝对安全的区。
   现实里并不是这样：财务自由之后生活方式会升级（换更好的房子、请人打理、
   更高标准的医疗与出行），这些同样是固定支出，而且几乎没有上限。
   所以顺流层也要有账本，也一样会破产。 */
function ftExpenseOf(p, f){
  f = f || finance(p);
  const LB = window.LIFEBASE || {};
  /* 只放大【生活性】支出 —— 贷款月供按实际金额计，不随生活档次膨胀 */
  const life  = f.exp.retail + f.exp.other + f.exp.elder + f.exp.medical
              + f.exp.children + f.exp.extra;
  /* ★ 工资薪金个税不再计 —— 出圈意味着主动收入退出生活，工资既然不入账，
     与工资绑定的个税与五险一金也一并停征（现实里财务自由后改按资产收益计税，
     本作简化为不计）。若只停收入不停税，会出现「为不存在的工资交税」的荒谬口径。
     但贷款月供照旧：负债不会因为你财务自由就消失。 */
  const mult=numOrDef(LB.freeTrackMult,1);
  return Math.round(life*mult)+livingBudget(p,mult).reduce((s,row)=>s+row.gap,0)+f.loanTotal;
}
function ftFinance(p){
  const f = finance(p);
  const income = f.passive;                       /* 当前资产分红，不含工资或养老金 */
  const expense = ftExpenseOf(p, f);
  return { income, expense, cashflow: income - expense,
           incomeSources:{interest:f.inc.interest,dividend:f.inc.dividend,realEstate:f.inc.realEstate,
             business:f.inc.business,ftBusiness:f.inc.ftBusiness},
           loans: f.loanTotal, payrollTax: 0, living: expense - f.loanTotal };
}

/* ------------------------------ 资产估值（抵押物动态估值） ------------------------------ */
/* 抵押物估值不能是静态的：银行放贷时看的是【当前市价】。市价会随行情涨跌，
   资产本身还会折旧 —— 这两件事在现实中天天发生，静态估值等于把它们抹掉了。
   估值 = 账面成本 × 市场指数（周期 × 行情冲击） × 折旧因子(持有年数)。
   标定依据见 data-careers.js 的 MARKET 注释。 */

/* 行情卡冲击（可累乘，带上下限防止漂移到荒谬区间） */
function marketShockOf(g, kind){
  if(!g || !g.market) return 1;
  return numOrDef(g.market[kind], 1);
}
/* 价格周期：确定性正弦，不引入随机数 —— 同一存档重放必须得到同样的估值，
   否则存档、复盘与回归都会失去可复现性。各类资产相位错开，避免同涨同跌。 */
function marketCycleOf(g, kind, atAge){
  const cy = (window.MARKET && window.MARKET.cycle) || {};
  /* 不参与周期的资产（存款 / 理财）：本金是约定金额，不随行情涨跌 */
  if((cy.flat || []).indexOf(kind) >= 0) return 1;
  const years = Math.max(1, numOrDef(cy.years, 8));
  const amp   = numOrDef(cy.amp, 0.15);
  /* ⚠️ phase 里找不到该类资产时默认 0 —— 那会让它与房产同相、同步涨跌。
     所以相位表的键名必须与 ASSET_KINDS 对齐（见 MARKET 注释与回归断言）。 */
  const ph    = numOrDef((cy.phase || {})[kind], 0);
  const elapsed = !g ? 0 : atAge==null ? marketAge(g) : Math.max(0,atAge-g.startAge);
  const t = elapsed / years * Math.PI * 2 + ph;
  return 1 + amp * Math.sin(t);
}
function marketIndex(g, kind){ return marketCycleOf(g, kind) * marketShockOf(g, kind); }
/* 行情冲击的累乘（带 clamp） */
function bumpMarket(g, kind, mult){
  if(!g) return 1;
  if(!g.market) g.market = {};
  const cl = (window.MARKET && window.MARKET.shockClamp) || [0.4, 2.5];
  const next = numOrDef(g.market[kind], 1) * numOrDef(mult, 1);
  g.market[kind] = Math.max(numOrDef(cl[0], 0.4), Math.min(numOrDef(cl[1], 2.5), next));
  return g.market[kind];
}
/* 资产类别清单 —— 只此一份，估值 / 抵押 / 汇总都从这里遍历，
   避免「新增了一类资产但某个函数忘了算」这种漏项。 */
const ASSET_KINDS = ['savings','funds','stocks','collectibles','lands','realEstate','business','ftBusiness'];

/* 证券代码标准化：统一旧代码 588888 与标准代码 588000，不合并不同成本持仓。 */
function canonicalSymbol(symbol){
  if(typeof symbol !== 'string') return symbol;
  return (window.SYMBOL_ALIAS && window.SYMBOL_ALIAS[symbol]) || symbol;
}
function symbolInfo(symbol){
  const sym = canonicalSymbol(symbol);
  return (window.SYMBOLS && window.SYMBOLS[sym]) || null;
}

/* 价格、房产与交易记录随存档保存。默认沿用无交易手续费的游戏规则。 */
function assetMarket(g){
  if(!g.assetMarket) g.assetMarket = {version:1, quotes:{}, properties:{}, listings:[], trades:[], next:0, feeRate:0};
  return g.assetMarket;
}
function assetName(item){ return (item.nm || canonicalSymbol(item.symbol) || '').replace(/（(?:与机构共有|共有)）$/, ''); }
function assetKey(kind, item){
  if(kind === 'stocks') return kind + ':' + canonicalSymbol(item.symbol || assetName(item));
  return kind + ':' + (item.symbol || assetName(item));
}
function quoteOf(g, kind, item){
  if(!g || !g.assetMarket) return undefined;
  const q = g.assetMarket.quotes[assetKey(kind, item)];
  if(q || kind !== 'stocks') return q;
  // 兼容旧档直接存下的别名报价键（如 stocks:588888）
  const raw = item && item.symbol;
  if(raw && g.assetMarket.quotes['stocks:' + raw]) return g.assetMarket.quotes['stocks:' + raw];
  for(const [alias, target] of Object.entries(window.SYMBOL_ALIAS || {})){
    if(target === canonicalSymbol(raw) && g.assetMarket.quotes['stocks:' + alias])
      return g.assetMarket.quotes['stocks:' + alias];
  }
  return undefined;
}
function stockPrice(g,symbol){
  const sym = canonicalSymbol(symbol);
  const q=quoteOf(g,'stocks',{symbol:sym});
  if(q) return q.price;
  const holding=g && g.players.flatMap(p=>p.assets.stocks).find(s=>canonicalSymbol(s.symbol)===sym);
  return holding ? holding.cost : undefined;
}
function recordQuote(g, kind, item, price, source){
  if(!Number.isFinite(price) || price < 0) return;
  const m=assetMarket(g);
  const q = {price, source:source || '行情报价', round:g.round, turnNo:g.turnNo, index:marketIndex(g,kind), revision:++m.next};
  assetMarket(g).quotes[assetKey(kind,item)] = q;
  return q;
}
function holdingId(g,item){
  if(!item.holdingId) item.holdingId='holding-'+(++assetMarket(g).next);
  return item.holdingId;
}
function marketAge(g){ return Math.max(0,...g.players.map(p=>ageOf(g,p)-g.startAge)); }
function projectDebt(item){ return Math.max(0, numOrDef(item.projectDebt, assetBookOf('realEstate',item) - numOr(item.dp))); }
function holdingShare(item){ return Math.max(0, Math.min(1, numOrDef(item.share,1))); }
/* 纯资本利得房产沿用零持有现金流规则；旧档仅按可识别原卡恢复此属性。 */
function capitalProperty(item){
  if(typeof item.capital==='boolean') return item.capital;
  return [...(window.DECK_CAPGAIN||[]),...(window.DECK_CASHFLOW||[])].some(c=>c.capital && c.nm===assetName(item));
}
function splitInt(totalInt, weights){
  const sumW = weights.reduce((s, w)=>s + w, 0);
  if(!sumW || totalInt === 0) return weights.map(()=>0);
  const sign = totalInt < 0 ? -1 : 1;
  const absTotal = Math.abs(Math.round(totalInt));
  const items = weights.map((w, i)=>{
    const raw = absTotal * w / sumW;
    const fl = Math.floor(raw);
    return { i, fl, rem: raw - fl };
  });
  let rem = absTotal - items.reduce((s, x)=>s + x.fl, 0);
  items.slice().sort((a, b)=>(b.rem - a.rem) || (a.i - b.i)).forEach(x=>{
    if(rem > 0){ x.fl++; rem--; }
  });
  return items.map(x=>sign * x.fl);
}
function registerProperty(g, p, item, propertyId, wholeSpec){
  stampOperation('realEstate',item);
  const m=assetMarket(g), share=holdingShare(item);
  if(!item.propertyId){
    const used=new Set(g.players.flatMap(player=>player.assets.realEstate.map(r=>r.propertyId)));
    do{ item.propertyId='property-'+(++m.next); }while(m.properties[item.propertyId]||used.has(item.propertyId));
  }
  if(propertyId) item.propertyId=propertyId;
  holdingId(g,item);
  if(item.projectDebt == null) item.projectDebt=projectDebt(item);
  if(item.financingRate == null) item.financingRate=numOrDef(window.YIELD && window.YIELD.mortgageRate,0.0041);
  const restoredCapital=item.capital==null && capitalProperty(item);
  if(restoredCapital && (numOr(item.rent)!==0 || numOr(item.cf)!==0))
    log(g,`${p.name} 的「${assetName(item)}」已恢复为纯资本利得房产：未来租金及持有现金流为零，历史现金和已发生结算不改写。`,'info',p.name);
  item.capital=capitalProperty(item);
  if(item.capital){item.rent=0;item.cf=0;}
  if(!m.properties[item.propertyId]){
    let whole, wholeRent, downRate, legacyIncomplete = false, inferredFromPartial = false;
    if(wholeSpec && Number.isFinite(wholeSpec.wholeCost)){
      whole = Math.round(wholeSpec.wholeCost);
      wholeRent = (item.capital || wholeSpec.capital) ? 0 : Math.max(0, Math.round(numOr(wholeSpec.rent)));
      downRate = whole > 0 && Number.isFinite(wholeSpec.wholeDp) ? Math.max(0, Math.min(1, wholeSpec.wholeDp / whole)) : 1;
    } else {
      const sameHoldings = g.players.flatMap(pl=>(pl.assets.realEstate||[]).filter(r=>r.propertyId===item.propertyId));
      const shareSum = sameHoldings.reduce((s, r)=>s + holdingShare(r), 0);
      if(sameHoldings.length > 1 && Math.abs(shareSum - 1) < 1e-6){
        whole = Math.round(sameHoldings.reduce((s, r)=>s + assetBookOf('realEstate', r), 0));
        wholeRent = item.capital ? 0 : Math.max(0, Math.round(sameHoldings.reduce((s, r)=>s + numOrDef(r.rent, numOr(r.cf) + projectDebt(r) * numOrDef(r.financingRate, item.financingRate)), 0)));
        const dpSum = sameHoldings.reduce((s, r)=>s + numOr(r.dp), 0);
        downRate = whole > 0 ? Math.max(0, Math.min(1, dpSum / whole)) : 1;
      } else if(Math.abs(share - 1) < 1e-6 || (item.orgContract && share >= 0.1)){
        whole = share > 0 ? Math.round(assetBookOf('realEstate', item) / share) : 0;
        wholeRent = item.capital ? 0 : (share > 0 ? Math.round(numOrDef(item.rent, numOr(item.cf) + item.projectDebt * item.financingRate) / share) : 0);
        downRate = whole > 0 && share > 0 ? Math.max(0, Math.min(1, numOr(item.dp) / (whole * share))) : 1;
      } else if(!item.legacyAsset && share >= 0.05 && (item.capital || numOrDef(item.rent, numOr(item.cf) + item.projectDebt * item.financingRate) > 0)){
        inferredFromPartial = true;
        whole = Math.round(assetBookOf('realEstate', item) / share);
        wholeRent = item.capital ? 0 : Math.round(numOrDef(item.rent, numOr(item.cf) + item.projectDebt * item.financingRate) / share);
        downRate = whole > 0 ? Math.max(0, Math.min(1, numOr(item.dp) / (whole * share))) : 1;
      } else {
        /* 信息不足的旧档不完整份额：不从已取整的小份额盲推整套价与租金 */
        legacyIncomplete = true;
        whole = null;
        wholeRent = null;
        downRate = assetBookOf('realEstate', item) > 0 ? Math.max(0, Math.min(1, numOr(item.dp) / assetBookOf('realEstate', item))) : 1;
      }
    }
    m.properties[item.propertyId]={id:item.propertyId,nm:assetName(item),referencePrice:whole,
      wholeCost:whole, wholeDp:whole!=null ? Math.round(whole * downRate) : null,
      referenceIndex:item.legacyAsset ? 1 : marketIndex(g,'realEstate'),
      referenceRevision:m.next,
      rent:wholeRent,
      downRate,
      legacyIncomplete,
      inferredFromPartial,
      operating:Object.assign({},item.operating),createdAge:ageOf(g,p)-numOr(item.heldYears),history:[]};
  } else {
    const existing = m.properties[item.propertyId];
    if(existing && (existing.legacyIncomplete || existing.inferredFromPartial)){
      const sameHoldings = g.players.flatMap(pl=>(pl.assets.realEstate||[]).filter(r=>r.propertyId===existing.id));
      const shareSum = sameHoldings.reduce((s, r)=>s + holdingShare(r), 0);
      if(sameHoldings.length > 1 && Math.abs(shareSum - 1) < 1e-6){
        const whole = Math.round(sameHoldings.reduce((s, r)=>s + assetBookOf('realEstate', r), 0));
        const wholeRent = item.capital ? 0 : Math.max(0, Math.round(sameHoldings.reduce((s, r)=>s + numOrDef(r.rent, numOr(r.cf) + projectDebt(r) * numOrDef(r.financingRate, item.financingRate)), 0)));
        const dpSum = sameHoldings.reduce((s, r)=>s + numOr(r.dp), 0);
        existing.referencePrice = whole;
        existing.wholeCost = whole;
        existing.wholeDp = dpSum;
        existing.rent = wholeRent;
        existing.downRate = whole > 0 ? Math.max(0, Math.min(1, dpSum / whole)) : 1;
        existing.legacyIncomplete = false;
        existing.inferredFromPartial = false;
      }
    }
  }
  const prop=m.properties[item.propertyId];
  prop.capital=item.capital;
  if(prop.capital)prop.rent=0;
  if(!prop.operating) prop.operating=Object.assign({},item.operating);
  if(!prop.history.some(h=>h.holdingId===item.holdingId)){
    const record={type:item.legacyAsset?'存档登记':'买入',propertyId:prop.id,
      holdingId:item.holdingId,player:p.id,round:g.round,age:ageOf(g,p),share,cost:item.cost,
      debt:item.projectDebt,fee:numOr(item.acquisitionFee)};
    prop.history.push(record);m.trades.push(record);
  }
  return prop;
}
function allocatePropertySlice(g, item, wholePrice){
  if(!Number.isFinite(wholePrice) || wholePrice < 0) return 0;
  const share = holdingShare(item);
  if(!g || !item || !item.propertyId || !Array.isArray(g.players)){
    return Math.max(0, Math.round(wholePrice * share));
  }
  const m = g.assetMarket;
  const slots = [];
  for(let i = 0; i < g.players.length; i++){
    const pl = g.players[i];
    if(!pl || !pl.assets || !Array.isArray(pl.assets.realEstate)) continue;
    for(let j = 0; j < pl.assets.realEstate.length; j++){
      const r = pl.assets.realEstate[j];
      if(r && r.propertyId === item.propertyId){
        slots.push({
          kind: 'held',
          owner: pl.id,
          hid: String(r.holdingId || `h-${pl.id}-${j}`),
          share: holdingShare(r),
          ref: r
        });
      }
    }
  }
  if(m && Array.isArray(m.listings)){
    m.listings.forEach((l, li)=>{
      if(l && l.status === 'listed' && l.propertyId === item.propertyId && l.share > 0){
        slots.push({
          kind: 'listed',
          owner: l.soldBy != null ? l.soldBy : 999999,
          hid: String(l.sourceHoldingId || l.id || `l-${li}`),
          share: numOr(l.share),
          ref: l
        });
      }
    });
  }
  slots.sort((a, b)=>(a.owner - b.owner) || (a.hid < b.hid ? -1 : a.hid > b.hid ? 1 : 0));
  let idx = slots.findIndex(s=>s.kind === 'held' && s.ref === item);
  if(idx < 0 && item._listingId){
    idx = slots.findIndex(s=>s.kind === 'listed' && s.ref && s.ref.id === item._listingId);
  }
  if(idx < 0){
    return Math.max(0, Math.round(wholePrice * share));
  }
  const totalShare = slots.reduce((s, x)=>s + x.share, 0);
  if(totalShare < 1 - 1e-6){
    slots.push({ kind:'rem', owner:1e9, hid:'~rem', share:1 - totalShare, ref:null });
  }
  const shares = slots.map(s=>s.share);
  const weightSum = shares.reduce((s, v)=>s + v, 0);
  const allocTotal = Math.max(0, Math.round(wholePrice * (weightSum > 1 + 1e-6 ? 1 : weightSum)));
  return splitInt(allocTotal, shares)[idx];
}
function propertyValue(g, item){
  const prop=g && g.assetMarket && g.assetMarket.properties[item.propertyId];
  const latest=quoteOf(g,'realEstate',item);
  const quote=latest && (!prop || latest.revision>prop.referenceRevision) ? latest : null;
  if(prop && prop.legacyIncomplete && !quote){
    return Math.max(0, Math.round(assetBookOf('realEstate',item) * marketIndex(g,'realEstate') / Math.max(prop.referenceIndex || 1, 0.01)));
  }
  // 同类型行情更新参考估值；实际成交报价另行锁定，刷新面板不会改价。
  const price=quote ? quote.price : (prop && prop.referencePrice!=null) ? prop.referencePrice : assetBookOf('realEstate',item)/Math.max(holdingShare(item),1e-9);
  const base=quote ? quote.index : prop ? prop.referenceIndex : 1;
  const wholeVal=Math.max(0, Math.round(price * marketIndex(g,'realEstate') / Math.max(base,0.01)));
  return allocatePropertySlice(g, item, wholeVal);
}
function propertySettlement(g,item,wholePrice){
  if(!Number.isFinite(wholePrice)||wholePrice<0) return null;
  const share=holdingShare(item), price=allocatePropertySlice(g, item, wholePrice), debt=projectDebt(item);
  const fee=Math.round(price*Math.max(0,numOr(assetMarket(g).feeRate)));
  return {share,price,debt,fee,gain:price-assetBookOf('realEstate',item)-fee,proceeds:price-debt-fee};
}
function recordPropertySale(g,p,item,plan,wholePrice,reason,relist=true){
  const prop=registerProperty(g,p,item), m=assetMarket(g);
  const record={type:reason||'卖出',propertyId:prop.id,holdingId:item.holdingId,player:p.id,round:g.round,
    age:ageOf(g,p),share:plan.share,price:plan.price,debt:plan.debt,fee:plan.fee,proceeds:plan.proceeds};
  prop.history.push(record);m.trades.push(record);
  prop.referencePrice=wholePrice;prop.referenceIndex=marketIndex(g,'realEstate');
  prop.referenceRevision=++m.next;
  if(relist) m.listings.push({id:'listing-'+(++m.next),propertyId:prop.id,sourceHoldingId:item.holdingId||null,share:plan.share,
    heldYears:numOr(item.heldYears),listedAge:marketAge(g),soldBy:p.id,availableTurn:numOr(g.turnNo)+1,status:'listed'});
}
/* 挂牌只分配整租中尚未记入持仓的部分，不能因买回顺序改变其他业主的租金。 */
function listingRent(g, prop, listing){
  const held = g.players.flatMap(p=>p.assets.realEstate.filter(r=>r.propertyId===prop.id));
  const listed = g.assetMarket.listings.filter(l=>l.propertyId===prop.id && l.status==='listed')
    .sort((a,b)=>a.soldBy-b.soldBy || String(a.id).localeCompare(String(b.id)));
  const index = listed.indexOf(listing);
  const share = [...held,...listed].reduce((n,x)=>n+holdingShare(x),0);
  // 机构及已退出者的份额不参与在场玩家尾差再分配。
  if(index<0 || Math.abs(share-1)>1e-6 || g.players.some(p=>(p.out || p.finished) &&
     p.assets.realEstate.some(r=>r.propertyId===prop.id))){
    return Math.round(prop.rent*listing.share);
  }
  const remaining = Math.max(0,prop.rent-held.reduce((n,r)=>n+numOr(r.rent),0));
  return splitInt(remaining,listed.map(holdingShare))[index];
}
function listingPlan(g,listing){
  const prop=assetMarket(g).properties[listing.propertyId];
  if(!prop || prop.legacyIncomplete || listing.status!=='listed' || numOr(g.turnNo)<listing.availableTurn) return null;
  const sample={nm:prop.nm,propertyId:prop.id,_listingId:listing.id,share:listing.share,cost:prop.referencePrice*listing.share};
  const cost=propertyValue(g,sample), down=Math.max(0,Math.min(1,prop.downRate));
  const dp=Math.round(cost*down),debt=cost-dp,fee=Math.round(cost*Math.max(0,numOr(assetMarket(g).feeRate)));
  const capital=capitalProperty(prop);
  const rent=capital?0:listingRent(g,prop,listing),rate=numOrDef(window.YIELD && window.YIELD.mortgageRate,0.0041);
  return {listingId:listing.id,propertyId:prop.id,nm:prop.nm,share:listing.share,cost,dp,debt,fee,
    need:dp+fee,rent,cf:capital?0:rent-Math.round(debt*rate),rate,capital,
    operating:prop.operating,heldYears:listing.heldYears+Math.max(0,marketAge(g)-numOr(listing.listedAge)),history:prop.history};
}
function propertyListings(g){ return assetMarket(g).listings.map(l=>listingPlan(g,l)).filter(Boolean); }
/* D1：旧初始出租房把同一融资记进 other 和 projectDebt。
   只迁移可识别的独立贷款；历史现金、已锁定结算和成本不改写。
   混合债务或无售房凭据时留待核对，绝不按名字直接减掉 12 万。 */
function migratePortfolioFinancing(g){
  const name='老破小出租房', original=120000, cost=170000;
  g.players.forEach(p=>{
    const pf=p.portfolio;
    if(!pf || pf.nm!==name || pf.financingVersion===1 || p.portfolioFinancingMigration) return;
    const review=reason=>{
      p.portfolioFinancingMigration={version:1,status:'review',reason};
      log(g,`${p.name} 的旧组合融资需核对：${reason}。保留原账，未自动减债；缺少可靠凭据的部分不自动调整。`,'bad',p.name);
    };
    const source=pf.realEstate && pf.realEstate[0];
    if(!source || source.cost!==cost || source.dp!==50000 ||
       !pf.liabs || pf.liabs.other!==original || pf.extraPay!==492){
      review('组合的历史融资来源不完整');return;
    }
    ensureLoans(p);
    const balance=p.liabs.other, loan=p.loans.other;
    if(!Number.isFinite(balance) || balance<0 || balance>original ||
       numOr(p.job && p.job.liab && p.job.liab.other)!==0 ||
       loan.base!==original || !Number.isFinite(loan.due) || loan.due<0 || loan.due>492){
      review('其他负债可能混有新增借款，无法可靠拆分');return;
    }
    const props=Object.values((g.assetMarket && g.assetMarket.properties)||{});
    const matches=props.filter(prop=>{
      const h=(prop.history||[])[0];
      return prop.nm===name && h && ['买入','存档登记'].includes(h.type) &&
        h.player===p.id && h.cost===cost && h.debt===original && h.share===1;
    });
    let prop=matches[0], owned, closed=false;
    if(matches.length>1){review('存在多套同名房产，无法唯一定位初始融资');return;}
    if(prop){
      const history=prop.history.slice(1);
      // 有明确还本的出售凭据：只清理原借款人的重复余额，不碰再次买入的新融资。
      closed=history.some(h=>['卖出','急售','破产清算'].includes(h.type) && h.share===1 && h.debt===original);
      if(!closed){
        if(history.some(h=>!['协议转让（融资随资产转移）','买入'].includes(h.type) || h.debt!==original || h.share!==1)){
          review('房产历史不足以确认融资当前归属');return;
        }
        const holdings=g.players.flatMap(owner=>owner.assets.realEstate.filter(r=>r.propertyId===prop.id).map(item=>({owner,item})));
        if(holdings.length!==1){review('当前产权无法唯一对应初始融资');return;}
        owned=holdings[0];
        const last=prop.history[prop.history.length-1];
        if(owned.item.holdingId!==last.holdingId || owned.owner.id!==last.player){review('当前持仓编号或所有者不一致');return;}
      }
    }else{
      // 更早的存档没有实体历史，只接受仍由开局玩家持有的唯一开局房产。
      const holdings=p.assets.realEstate.filter(r=>assetName(r)===name && r.cost===cost && r.dp===50000 && r.buyRound===1);
      if(holdings.length!==1 || holdings[0].propertyId){review('缺少初始房产或已售房还本记录');return;}
      owned={owner:p,item:holdings[0]};
    }
    if(owned && (holdingShare(owned.item)!==1 || projectDebt(owned.item)!==original ||
       !Number.isFinite(owned.item.cf))){review('持仓份额或融资余额已发生无法识别的变更');return;}
    const record={version:1,status:closed?'released':'converted',balance,oldLoan:Object.assign({},loan)};
    if(owned){
      const r=owned.item, rate=numOrDef(r.financingRate,window.YIELD.mortgageRate);
      const gross=r.cf, interest=Math.round(balance*rate);
      // 旧 cf（及 baseCf）为毛租金；旧 rent 可能被行情路径加过一次利息，不能再拿它推导毛租金。
      r.projectDebt=balance;r.financingRate=rate;r.rent=gross;r.cf=gross-interest;
      if(r.baseCf!=null) r.baseCf-=interest;
      if(prop) prop.rent=gross;
      record.owner=owned.owner.id;record.propertyId=r.propertyId||null;
    }
    p.liabs.other=0;
    p.loans.other={base:0,due:0,periods:0};
    p.portfolioFinancingMigration=record;
    log(g,closed
      ? `${p.name} 的旧组合融资已核对售房还本记录，移除重复其他负债 ${money(balance)}；不追溯调整现金。`
      : `${p.name} 的旧组合融资已迁入房产，保留剩余本金 ${money(balance)}，未来租金扣项目利息、出售时还本；历史现金不变。`,'info',p.name);
  });
  return g;
}
function migrateAssets(g){
  const isLegacy=!g.assetMarket;
  migratePortfolioFinancing(g);
  const m = assetMarket(g);
  // 统一历史证券代码别名报价（如 stocks:588888 → stocks:588000），保留较新的修订版本
  Object.entries(window.SYMBOL_ALIAS || {}).forEach(([alias, target])=>{
    const oldKey = 'stocks:' + alias, newKey = 'stocks:' + target;
    if(m.quotes[oldKey]){
      if(!m.quotes[newKey] || numOr(m.quotes[oldKey].revision) > numOr(m.quotes[newKey].revision)){
        m.quotes[newKey] = Object.assign({}, m.quotes[oldKey]);
      }
      delete m.quotes[oldKey];
    }
  });
  g.players.forEach(p=>{
    ASSET_KINDS.forEach(kind=>(p.assets[kind]||[]).forEach(item=>stampOperation(kind,item)));
    // 统一持仓、期权和空头的证券代码；逐笔保留原有成本与持仓身份，绝不合并不同成本批次
    (p.assets.stocks||[]).forEach(s=>{ s.symbol = canonicalSymbol(s.symbol); });
    (p.options||[]).forEach(o=>{ o.symbol = canonicalSymbol(o.symbol); });
    (p.shorts||[]).forEach(s=>{ s.symbol = canonicalSymbol(s.symbol); });
    if(p.stockPrice){
      Object.entries(window.SYMBOL_ALIAS || {}).forEach(([alias, target])=>{
        if(p.stockPrice[alias] !== undefined){
          if(p.stockPrice[target] === undefined) p.stockPrice[target] = p.stockPrice[alias];
          delete p.stockPrice[alias];
        }
      });
    }
    p.assets.realEstate.forEach(item=>{
      if(isLegacy) item.legacyAsset=true;
      registerProperty(g,p,item);
    });
    // 旧档只能恢复已有的最近股票报价，不猜测历史交易、不改现金。
    if(isLegacy) Object.entries(p.stockPrice||{}).forEach(([symbol,price])=>{
      if(!quoteOf(g,'stocks',{symbol})) recordQuote(g,'stocks',{symbol},price,'存档报价');
    });
  });
  g.players.forEach(p=>p.assets.stocks.forEach(item=>{
    if(!quoteOf(g,'stocks',item)) recordQuote(g,'stocks',item,item.cost,isLegacy?'存档取得价参考':'开局取得价参考');
  }));
  // 无持有人但仍在挂牌池的旧实体也保留无租金属性，不能等待买回后才修正预览。
  Object.values(assetMarket(g).properties).forEach(prop=>{
    prop.capital=capitalProperty(prop);if(prop.capital)prop.rent=0;
  });
  repairLegacyJointProperties(g);
  dedupeHoldingIds(g);
  return g;
}
function dedupeHoldingIds(g){
  if(!g || !Array.isArray(g.players)) return g;
  const m = assetMarket(g);
  const allExisting = new Set();
  const scan = fn => g.players.forEach(p=>{
    if(!p || !p.assets) return;
    ASSET_KINDS.forEach(kind=>{
      (p.assets[kind] || []).forEach(item=>{
        if(item && typeof item === 'object') fn(p, kind, item);
      });
    });
  });
  scan((p, kind, item)=>{
    if(typeof item.holdingId === 'string' && item.holdingId.trim()){
      allExisting.add(item.holdingId);
      const match = /^holding-(\d+)$/.exec(item.holdingId);
      if(match){
        const n = Number(match[1]);
        if(Number.isSafeInteger(n) && n > m.next) m.next = n;
      }
    }
  });
  const seen = new Set();
  scan((p, kind, item)=>{
    const cur = (typeof item.holdingId === 'string' && item.holdingId.trim()) ? item.holdingId : null;
    if(!cur || seen.has(cur)){
      let nextId;
      do{ nextId = 'holding-' + (++m.next); }while(allExisting.has(nextId) || seen.has(nextId));
      const oldId = cur;
      item.holdingId = nextId;
      allExisting.add(nextId);
      seen.add(nextId);
      if(kind === 'realEstate' && item.propertyId && m.properties && m.properties[item.propertyId] && oldId){
        const prop = m.properties[item.propertyId];
        if(Array.isArray(prop.history)){
          const rec = prop.history.find(h=>h && h.holdingId === oldId && h.player === p.id && ['买入','存档登记'].includes(h.type));
          if(rec) rec.holdingId = nextId;
        }
      }
    } else {
      seen.add(cur);
    }
  });
  return g;
}
function findRealEstateCardSpec(nm, sumCost, sumDp){
  const decks = [window.DECK_CASHFLOW, window.DECK_BIG, window.DECK_SMALL];
  const matches = [];
  decks.forEach(deck=>{
    if(!Array.isArray(deck)) return;
    deck.forEach(c=>{
      if(c && c.kind === 'realestate' && !c.capital && c.nm === nm && c.cost === sumCost && c.dp === sumDp && c.rent > 0){
        matches.push(c);
      }
    });
  });
  return matches.length === 1 ? matches[0] : null;
}
function matchRentDeltaChain(ratio){
  if(!Number.isFinite(ratio) || ratio <= 0) return null;
  const k = (window.MARKET && window.MARKET.rentToValue) || 0.8;
  const pcts = Array.isArray(window.DECK_MARKET_202)
    ? [...new Set(window.DECK_MARKET_202.filter(c=>c && c.kind === 'rentDelta' && Number.isFinite(c.pct)).map(c=>c.pct))]
    : [-0.20, -0.10, 0.15, 0.30];
  if(Math.abs(ratio - 1) < 1e-9) return [];
  const hits1 = pcts.filter(pct=>Math.abs((1 + pct * k) - ratio) < 1e-6);
  if(hits1.length === 1) return [hits1[0]];
  if(hits1.length > 1) return null;
  const hits2 = [];
  for(let i = 0; i < pcts.length; i++){
    for(let j = i; j < pcts.length; j++){
      const prod = (1 + pcts[i] * k) * (1 + pcts[j] * k);
      if(Math.abs(prod - ratio) < 1e-6) hits2.push([pcts[i], pcts[j]]);
    }
  }
  return hits2.length === 1 ? hits2[0] : null;
}
/* 每次调租按有效持仓总份额分配整元，利息按同一利率的融资合计取整。
   旧档修复与新行情共用计算，已出局或终龄的历史持仓不传入。 */
function applyPropertyRent(holders, rent){
  const shares = holders.map(holdingShare);
  const rents = splitInt(Math.round(rent * shares.reduce((s,v)=>s+v,0)),shares);
  const byRate = new Map();
  holders.forEach((r,i)=>{
    r.rent = rents[i];
    const rate = numOrDef(r.financingRate,0.0041);
    if(!byRate.has(rate)) byRate.set(rate,[]);
    byRate.get(rate).push(r);
  });
  byRate.forEach((items,rate)=>{
    const debts = items.map(projectDebt);
    const interest = splitInt(Math.round(debts.reduce((s,d)=>s+d,0)*rate),debts);
    items.forEach((r,i)=>{ r.cf = r.rent-interest[i]; });
  });
}
/* 旧档只保留购入时的综合指数。用买入时的年龄剥离房价周期，
   不把后来过发薪日产生的估值变化当作调租。两次调租顺序不明时须核对取整。 */
function legacyRentEvidence(g, prop, card){
  if(!card || !(prop.referenceIndex>0)) return null;
  const age = Math.max(prop.createdAge || g.startAge, ...(prop.history || []).map(h=>h && h.age || g.startAge));
  const shockAtPurchase = prop.referenceIndex / marketCycleOf(g,'realEstate',age);
  const chain = matchRentDeltaChain(marketShockOf(g,'realEstate') / shockAtPurchase);
  if(!chain) return null;
  const replay = steps=>steps.reduce((value,pct)=>Math.round(value*(1+pct)),card.rent);
  const rent = replay(chain);
  if(chain.length>1 && replay(chain.slice().reverse())!==rent) return null;
  return {baseRent:card.rent,chain,adoptedRent:rent};
}
function repairLegacyJointProperties(g){
  const m = g && g.assetMarket;
  if(!m || !m.properties) return g;
  const listings = Array.isArray(m.listings) ? m.listings : [];
  // 老版本的修复日志没有产权编号，同名房无法安全补认参与人。
  for(const row of g.log || []){
    if(row.pid==null && !row.participants && /^旧档共有房产「.*」整套毛租金/.test(row.text)){
      row.scope='private';
    }
    if(row.cashflowSummary && row.text && row.text.includes('触发：旧档共有房产「')){
      row.text=row.text.split('触发：旧档共有房产「')[0]+'触发：旧档账本核对';
    }
  }
  Object.values(m.properties).forEach(prop=>{
    if(!prop || prop.destroyed || prop.capital || prop.jointRentVersion===2) return;
    const hist = Array.isArray(prop.history) ? prop.history : [];

    const holderRows = [];
    (g.players || []).forEach(pl=>{
      if(!pl || !pl.assets || !Array.isArray(pl.assets.realEstate)) return;
      pl.assets.realEstate.forEach(r=>{ if(r && r.propertyId === prop.id) holderRows.push({ pl, r }); });
    });
    if(holderRows.length < 2) return;
    const shareSum = holderRows.reduce((s, x)=>s + holdingShare(x.r), 0);
    if(Math.abs(shareSum - 1) >= 1e-6) return;
    const sumCost = Math.round(holderRows.reduce((s, x)=>s + assetBookOf('realEstate', x.r), 0));
    const sumDp = Math.round(holderRows.reduce((s, x)=>s + numOr(x.r.dp), 0));
    if(sumCost <= 0) return;

    const active = holderRows.filter(x=>!x.pl.out && !x.pl.finished).map(x=>x.r);
    const allActive = active.length===holderRows.length;
    const sumRent = holderRows.reduce((sum,x)=>sum+numOr(x.r.rent),0);
    const relisted = listings.some(l=>l && l.propertyId===prop.id);
    if(relisted || hist.some(h=>h && !['买入','存档登记'].includes(h.type))){
      // 旧版买回时逐笔取整可能多/少一元。只校正完整且在场的已回购份额。
      if(relisted && allActive && prop.rent>0 && sumRent!==prop.rent &&
          holderRows.every(({r})=>Math.abs(r.rent-prop.rent*holdingShare(r))<=1)){
        const rents = splitInt(prop.rent,active.map(holdingShare));
        active.forEach((r,i)=>{r.cf+=rents[i]-r.rent; r.rent=rents[i];});
      }
      return;
    }
    if(prop.wholeCost!=null && !prop.legacyJointRepaired && !prop.legacyRentUncertain &&
       prop.rent!==0 && !(allActive && sumRent!==prop.rent)) return;
    const card = findRealEstateCardSpec(prop.nm,sumCost,sumDp);
    const evidence = legacyRentEvidence(g,prop,card);
    const participants = holderRows.map(x=>x.pl.id);
    const meta = {scope:'shared',participants};
    const previous = prop.rent;
    if(prop.referencePrice!==sumCost){
      prop.referencePrice=sumCost;
      prop.legacyJointRepaired=true;
    }
    // 完整在场的原始持仓保留原卡的尾差。遇调租时不把退出者旧租金加回来。
    const original = allActive && sumRent>0 && (!card || sumRent===card.rent);
    const noChange = evidence && !evidence.chain.length;
    if(original && (noChange || !evidence)){
      prop.rent=sumRent;
    }else if(evidence && evidence.chain.length && active.length){
      const target=evidence.adoptedRent;
      const matches=active.every(r=>Math.abs(r.rent-target*holdingShare(r))<=1);
      const badBase=hist[0] && holderRows.find(x=>x.r.holdingId===hist[0].holdingId);
      // 早期版本将首位持有者已取整的租金除以份额作为整套租金。
      const first=badBase && badBase.r;
      const inferred=first && first.share>0 ? Math.round(Math.round(card.rent*first.share)/first.share) : null;
      const legacyValue=inferred==null ? null : evidence.chain.reduce((v,pct)=>Math.round(v*(1+pct)),inferred);
      if(matches || previous===0 || previous===legacyValue){
        prop.rent=target;
        applyPropertyRent(active,target);
        prop.legacyRentReconstructed=evidence;
      }
    }
    if(prop.rent>0){
      delete prop.legacyRentUncertain;
      if(prop.rent!==previous){
        prop.legacyJointRepaired=true;
        log(g,`旧档共有房产「${prop.nm}」整套毛租金由 ${money(previous)} 校正为 ${money(prop.rent)}/月，按持有份额计租，已结算现金不变。`,'info',null,meta);
      }
    }else if(prop.rent===0){
      prop.legacyRentUncertain={
        missing:'缺少可核实的历史租金行情链或原始整套毛租金依据',
        adoptedRent:0,impact:'按 ¥0 租金计入，仅扣项目利息，已结算现金不变'
      };
      applyPropertyRent(active,0);
      if(!prop.legacyRentLogged){
        log(g,`旧档共有房产「${prop.nm}」整套毛租金为 ¥0，历史证据不足，当前仅扣项目利息。`,'bad',null,meta);
      }
    }
    prop.jointRentVersion=2;
    prop.wholeCost = sumCost;
    prop.wholeDp = sumDp;
    prop.downRate = Math.max(0, Math.min(1, sumDp / sumCost));
    prop.legacyIncomplete = false;
    prop.inferredFromPartial = false;
  });
  return g;
}
function priceDeal(g,card){
  if(!card) return card;
  const kind=card.kind==='stock'?'stocks':card.kind==='collectible'&&card.unit?'collectibles':null;
  const q=kind && quoteOf(g,kind,card);
  if(!q) return card;
  const priced = Object.assign({},card,{price:q.price,note:`当前统一报价 ${money(q.price)}/单位，可买 ${card.min}—${card.max} 单位。买卖与估值使用同一行情价格。`});
  const b = dealBindings.get(card);
  if(b){
    dealBindings.set(priced, b);
    Object.freeze(priced);
  } else if(g && g.pending && g.pending.deal === card){
    bindDeal(g, g.pending, priced);
    Object.freeze(priced);
  } else if(Object.isFrozen(card)){
    Object.freeze(priced);
  }
  return priced;
}

/* 账面成本（取得时的金额，不随市价变动；界面上用来对照估值涨跌） */
function assetBookOf(kind, item){
  if(!item) return 0;
  if(kind === 'stocks') return numOr(item.shares) * numOr(item.cost);
  if(kind === 'realEstate') return numOr(item.cost) || numOr(item.dp);
  return numOr(item.cost);
}
/* 单项资产重估：账面 → 市场指数 → 折旧 → 当前估值 */
function appraiseAsset(g, kind, item){
  const D = (window.MARKET && window.MARKET.decay) || {};
  const book  = assetBookOf(kind, item);
  const index = marketIndex(g, kind);
  const held  = Math.max(0, numOr(item && item.heldYears));
  const op=['business','ftBusiness'].includes(kind)?operationProfile(kind,item):null;
  const decay = op ? Math.max(op.floor,Math.pow(1-op.decay,held)) : Math.pow(1 - numOrDef(D[kind], 0), held);
  const quote=quoteOf(g,kind,item);
  let value=Math.max(0,Math.round(book*index*decay)),source='周期估算';
  if(kind==='stocks'){value=Math.round(numOrDef(stockPrice(g,item.symbol),item.cost)*item.shares);source=quote?quote.source:'暂无行情，按已有取得价参考';}
  else if(kind==='realEstate'){value=propertyValue(g,item);source=quote?'行情参考估值':'房产参考估值';}
  else if(quote){
    const qty=kind==='stocks'?numOr(item.shares):kind==='collectibles'?numOrDef(item.qty,1):1;
    value=Math.max(0,Math.round(quote.rate==null?quote.price*qty:book*quote.rate));source=quote.source;
  }
  return {book,index,years:held,decay,value,source,quoteRound:quote && quote.round,
    debt:kind==='realEstate'?projectDebt(item):0};
}
/* 给资产记录买入轮次和持有年数；持有年数只在持有者经过结算日时增加。
   ★ 统一在这里打标（而不是在各个 push 点手写），避免漏掉某条买入路径。 */
function stampAsset(g, item, kind){
  if(item && kind) stampOperation(kind,item);
  if(item && item.buyRound == null) item.buyRound = numOr(g && g.round) || 1;
  if(item && item.heldYears == null) item.heldYears = 0;
  if(g && item && !item.holdingId) holdingId(g, item);
  return item;
}
/* 单项资产的抵押折算比例；只处理已经入账的持有资产。 */
function collateralShareOf(kind, item){
  const h = ((window.MARKET && window.MARKET.haircut) || {})[kind];
  if(h === 'equity'){
    const cost = numOr(item.cost) || numOr(item.dp);
    return cost > 0 ? Math.min(1, Math.max(0, numOr(item.dp) / cost)) : 0;
  }
  return Math.max(0, Math.min(1, numOrDef(h, 0.5)));
}
/* 玩家全部已持有资产的重估与抵押汇总。明细、合计和授信共用同一份计算。 */
function appraiseAll(g, p){
  const rows = [];
  let book = 0, value = 0, collateral = 0;
  if(!p) return { rows, book, value, collateral, index: 1 };
  ASSET_KINDS.forEach(kind=>{
    (p.assets[kind] || []).forEach(item=>{
      const a = appraiseAsset(g, kind, item);
      const collateralShare = collateralShareOf(kind, item);
      const net = kind==='realEstate' ? Math.max(0,a.value-a.debt) : Math.round(a.value * collateralShare);
      rows.push(Object.assign({ kind, item, collateralShare, collateral:net }, a));
      book += a.book; value += a.value;
      collateral += net;
    });
  });
  return { rows, book, value, collateral, index: marketIndex(g, 'realEstate') };
}

/* 房产抵押权益 = 本人份额估值 − 对应项目融资余额，最低为零。
   其他资产使用各类折算率；授信率在 creditProfile 中再应用一次。 */
function collateralValue(g, p){
  return appraiseAll(g, p).collateral;
}

/* 当前适用的【月度结余】—— 两圈各用各的账本：
   老鼠赛跑 = 工资 + 被动 − 支出；财务自由圈 = 分红 − 自由圈支出 − 仍在还的贷款。
   ★ 月净额统一读本函数；实际年度结余读 settlementPlan，不自行判断圈层 ——
     否则会出现「分红日入账 ¥59,928，年结余却显示 ¥97,824」这种同一屏两套口径。 */
function settleCashflow(p){
  if(!p) return 0;
  return p.inFT ? ftFinance(p).cashflow : finance(p).cashflow;
}

/* 下一次结算日：按当前收入和生活费用计算 12 个月，贷款逐月摊还。
   年中结清时不能直接用第一个月净额 × 12；预览、入账与弹窗读同一计划。 */
function settlementPlan(p){
  const f=finance(p),ft=p.inFT?ftFinance(p):null;
  const income=ft?ft.income:f.totalIncome;
  const living=ft?ft.living:f.totalExpenses-f.loanTotal;
  const schedule=loanSchedule(p);
  const months=schedule.months.map((loans,i)=>({month:i+1,income,living,loans,net:income-living-loans}));
  return {income:annual(income),living:annual(living),loanTotal:schedule.total,
    expense:annual(living)+schedule.total,amount:Math.round(months.reduce((s,m)=>s+m.net,0)),
    months,schedule,loanPayments:Object.fromEntries(LOAN_KEYS.map(k=>[k,schedule.loans[k].total]))};
}

/* 结算凭据只使用实结计划，保存当时的科目；不能用未来账本倒推历史。 */
function cashflowStatement(g,p,plan){
  const f=finance(p),items=[];
  const add=(key,label,value)=>items.push({key,label,value});
  add('salary','工资 / 养老金',p.inFT?0:annual(f.inc.salary));
  for(const kind of ['savings','funds','realEstate','business','ftBusiness']){
    (p.assets[kind]||[]).forEach(a=>{
      const cf=kind==='realEstate'?assetCashflow(a):['savings','funds'].includes(kind)?a.interest:a.cf;
      add('asset:'+holdingId(g,a),assetName(a)+'（资产净收入）',annual(cf));
    });
  }
  const labels={taxes:'工资税费',housingGap:'住房生活费',carGap:'用车生活费',consumptionGap:'日常消费补足',
    retail:'日常消费',other:'其他生活费',elder:'赡养费',medical:'医疗费',extra:'额外固定支出',children:'子女养育费'};
  const mult=p.inFT?numOrDef(window.LIFEBASE.freeTrackMult,1):1;
  const budgets=livingBudget(p,mult);
  Object.entries(labels).forEach(([key,label])=>{
    let value=f.exp[key];
    if(p.inFT){
      const gap=['housingGap','carGap','consumptionGap'].indexOf(key);
      value=key==='taxes'?0:gap>=0?budgets[gap].gap:Math.round(value*mult);
    }
    add('expense:'+key,label,-annual(value));
  });
  LOAN_KEYS.forEach(key=>add('loan:'+key,loanType(key).nm+'本息',-plan.loanPayments[key]));
  // 自由圈生活费用合并取整与逐科目取整可能相差几元，单列后确保逐项可加总。
  add('rounding','合计取整差额',plan.amount-items.reduce((sum,x)=>sum+x.value,0));
  const family=familySummary(p);
  const factors={
    '收入口径':p.inFT?'财务自由圈（不计工资或养老金）':p.retired?'退休养老金':isJobless(p)?'失业（工资为零）':'在职工资',
    '工资阶段':String(p.salaryPhase||'')+'，倍率 '+numOrDef(p.salaryMult,1),
    '精力绩效':!p.inFT&&!p.retired&&!isJobless(p)&&numOr(p.energy)<window.ENERGY.lowAt?'低精力折减':'无折减',
    '生活费倍率':String(numOrDef(p.lifeCoef,1))+'；自由圈倍率 '+mult,
    '子女阶段':family.children.map(x=>x.stage).join('、')||'无子女',
    '医疗预算':`基础 ${money(family.medicalBase)}/月，康复 ${money(family.crisisMedical)}/月`
  };
  return {version:1,since:ageOf(g,p),amount:plan.amount,items,factors};
}
function cashflowDeltas(before,after){
  const old=new Map(before.items.map(x=>[x.key,x])),now=new Map(after.items.map(x=>[x.key,x]));
  const changes=[];
  for(const key of new Set([...old.keys(),...now.keys()])){
    const a=old.get(key),b=now.get(key),from=a?a.value:0,to=b?b.value:0,delta=to-from;
    if(!delta) continue;
    changes.push({key,label:(b||a).label,from,to,delta});
  }
  return changes.sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));
}
function cashflowChanges(before,after,concise=false){
  const old=new Map(before.items.map(x=>[x.key,x])),now=new Map(after.items.map(x=>[x.key,x])),lines=[];
  for(const {key,from,to,delta} of cashflowDeltas(before,after)){
    const a=old.get(key),b=now.get(key);
    const status=key.startsWith('asset:')?(!a?'新增持仓：':!b?'持仓退出：':'持仓收益变化：'):'';
    if(concise){
      if(key==='rounding'){
        lines.push(`取整差额使年净额${delta>0?'增加':'减少'} ${money(Math.abs(delta))}`);
        continue;
      }
      const expense=key.startsWith('expense:')||key.startsWith('loan:');
      lines.push(`${status}${(b||a).label}年度${expense?'支出':'收入'}${(expense?-delta:delta)>0?'增加':'减少'} ${money(Math.abs(delta))}`);
      continue;
    }
    lines.push(`${status}${(b||a).label}：年度贡献 ${money(from)} → ${money(to)}，使年净额${delta>0?'增加':'减少'} ${money(Math.abs(delta))}`);
  }
  if(concise) return lines;
  for(const [key,value] of Object.entries(after.factors)){
    if(before.factors[key]!==value) lines.push(`${key}：${before.factors[key]} → ${value}`);
  }
  return lines;
}
function cashflowTrend(from,to){
  if(from==null)return '首次记录';
  const delta=to-from;
  if(!delta)return '持平';
  const percent=from===0?'原净额为零，不计算涨跌幅':`${delta>0?'+':'−'}${(Math.abs(delta)/Math.abs(from)*100).toFixed(1)}%（按原净额绝对值）`;
  const crossing=from>0&&to<0?'，由盈转亏':from<0&&to>0?'，由亏转盈':to===0?'，转为收支平衡':from===0?(to<0?'，转为亏损':'，转为盈余'):'';
  return `${delta>0?'增加':'减少'} ${money(Math.abs(delta))} · ${percent}${crossing}`;
}
function cashflowTotals(statement){
  const total=prefix=>statement.items.filter(x=>x.key.startsWith(prefix)).reduce((s,x)=>s+x.value,0);
  return {income:total('salary')+total('asset:'),living:-total('expense:'),loans:-total('loan:')};
}
function cashflowSnapshot(g,p){
  const plan=settlementPlan(p),statement=cashflowStatement(g,p,plan),first=plan.months[0];
  const items=statement.items.filter(x=>x.key!=='rounding').map(x=>({...x,value:x.key.startsWith('loan:')?-loanDue(p,x.key.slice(5)):x.value/monthsPerYear()}));
  items.push({key:'rounding',label:'合计取整差额',value:first.net-items.reduce((s,x)=>s+x.value,0)});
  return {version:1,annual:statement,monthly:{amount:first.net,items,factors:statement.factors}};
}
/* 自动记录当前账本变化，不改变现金或结算。基准随存档保存，重绘不重复记账。 */
function recordCashflowChanges(g,cause){
  if(!g||g.over)return;
  if(cause && cause.startsWith('旧档共有房产「')) cause='旧档账本核对';
  g.players.forEach(p=>{
    if(p.out||p.finished||lifeComplete(g,p))return;
    const now=cashflowSnapshot(g,p),before=p.cashflowPreview;
    p.cashflowPreview=now;
    if(!before)return; // 旧档从当前账本建基准，不猜测历史。
    const changes=cashflowDeltas(before.monthly,now.monthly),yearChanges=cashflowDeltas(before.annual,now.annual);
    if(!changes.length&&!yearChanges.length)return;
    const details=[`当前月净额：${money(before.monthly.amount)} → ${money(now.monthly.amount)}；${cashflowTrend(before.monthly.amount,now.monthly.amount)}。`,
      ...changes.map(x=>`${x.label}：月度贡献 ${money(x.from)} → ${money(x.to)}，净额影响 ${x.delta>=0?'+':''}${money(x.delta)}`),
      ...Object.keys(now.monthly.factors).filter(k=>before.monthly.factors[k]!==now.monthly.factors[k]).map(k=>`${k}：${before.monthly.factors[k]} → ${now.monthly.factors[k]}`),
      `下一年预计净额：${money(before.annual.amount)} → ${money(now.annual.amount)}；${cashflowTrend(before.annual.amount,now.annual.amount)}。`,
      ...cashflowChanges(before.annual,now.annual),
      '这是当前收支与未来结算的变化，不是又一次发薪；买卖价款、借款到账及提前还本属于一次性现金往来，另见交易日志。'];
    log(g,`${p.name} 月净现金流 ${money(before.monthly.amount)} → ${money(now.monthly.amount)}；${cashflowTrend(before.monthly.amount,now.monthly.amount)}。${cause?'触发：'+cause:'收支发生变化'}`,
      now.monthly.amount<before.monthly.amount?'bad':now.monthly.amount>before.monthly.amount?'good':'info',p.name,{pid:p.id,scope:'private'});
    g.log[0].cashflowDetails=details;
    g.log[0].cashflowSummary={kind:'preview',from:before.monthly.amount,to:now.monthly.amount,changes,
      annualFrom:before.annual.amount,annualTo:now.annual.amount,
      totalsFrom:cashflowTotals(before.monthly),totalsTo:cashflowTotals(now.monthly)};
  });
}
function paymentRanges(values){
  const ranges=[];
  values.forEach((value,i)=>{
    const last=ranges[ranges.length-1];
    if(last&&last.value===value) last.to=i+1;
    else ranges.push({from:i+1,to:i+1,value});
  });
  return ranges.map(x=>`第 ${x.from}${x.to===x.from?'':'—'+x.to} 月：${money(x.value)}/月`).join('；');
}
function cashflowAudit(plan,statement,previous,next){
  const comparable=previous&&previous.version===1&&previous.since+1===statement.since;
  const delta=comparable?statement.amount-previous.amount:null;
  const summary=delta===null?'首次记录年度明细，无上次明细可比':
    `较上次年净额${delta===0?'持平':(delta>0?'增加 ':'减少 ')+money(Math.abs(delta))}（${cashflowTrend(previous.amount,statement.amount)}）`;
  const reasons=comparable?cashflowChanges(previous,statement,true):[];
  const causes=reasons.slice(0,3).join('；')+(reasons.length>3?`；另有 ${reasons.length-3} 项变化，详见明细`:'');
  const details=[];
  if(comparable){
    details.push(`与上次对账：${previous.since}→${previous.since+1} 岁 ${money(previous.amount)} → 本年 ${money(statement.amount)}；${summary}。`);
    const changes=cashflowChanges(previous,statement);
    details.push(...(changes.length?changes:['所有收支科目均无变化。']));
  }else details.push('从本次开始保存对账基准；旧日志只有总额时，不猜测历史变化原因。');
  details.push(`本年收支：收入 ${money(plan.income)} − 生活及其他支出 ${money(plan.living)} − 个人贷款本息 ${money(plan.loanTotal)} = 年净额 ${money(plan.amount)}`,
    '本年科目（正数增加净额，负数减少净额）：'+statement.items.filter(x=>x.value).map(x=>`${x.label} ${money(x.value)}`).join('；'));
  details.push('年内月净额经过：'+paymentRanges(plan.months.map(x=>x.net)));
  LOAN_KEYS.forEach(key=>{
    const loan=plan.schedule.loans[key];
    if(!loan.start&&!loan.total) return;
    details.push(`${loanType(key).nm}：${paymentRanges(loan.payments)}；年供 ${money(loan.total)}，本金 ${money(loan.start)} → ${money(loan.balance)}`+
      (loan.start>0&&loan.balance===0?`；第 ${loan.payments.reduce((last,x,i)=>x>0?i+1:last,0)} 月结清，之后不再扣供`:'')+'。');
  });
  if(next){
    const changes=cashflowChanges(statement,next);
    if(changes.length) details.push(`结算后长岁及还贷影响：按当前状态，下一年预计净额 ${money(next.amount)}（尚未入账，后续行动仍会改变）。`,...changes);
  }
  details.push(plan.amount<0?'本年净额为负，记为待处理缺口；筹资和补款由缺口事件另行处理。':'本年净额已一次性计入现金。');
  details.push('买入、卖出、借款到账及提前还本等一次性现金往来见各自交易日志，不重复计作年度收入或支出；房产收入已扣项目融资利息及适用管理费。');
  return {summary,causes,details,overview:{kind:'settlement',from:comparable?previous.amount:null,to:statement.amount,
    changes:comparable?cashflowDeltas(previous,statement):[],annualFrom:next?statement.amount:null,annualTo:next?next.amount:null,
    totalsFrom:comparable?cashflowTotals(previous):null,totalsTo:{income:plan.income,living:plan.living,loans:plan.loanTotal},
    nextChanges:next?cashflowDeltas(statement,next):null}};
}

/* ------------------------------ 信用额度 ------------------------------ */
/* 信用贷不是「想要多少有多少」：收入决定了你能借多少。
   旧版无限额度、只还息、无期限 —— 回归里 AI 曾滚到 ¥5,700 万且永不破产，
   那不是「玩家太激进」，而是规则本身在鼓励杠杆螺旋。
   见 data-careers.js 的 CREDIT 注释（DTI / 授信倍数 / 白户 / 破产 / 退休）。 */
/* ------------------------------ 多头借贷识别 ------------------------------ */
/* 「多头借贷」= 同一借款人同时在多个（信用类）产品有借贷关系 ——
   这是资金链紧张的最强信号，因为同时借这么多笔往往意味着借新还旧。
   只统计【信用类】产品：房贷 / 车贷 / 助学属于正常负债，不计入。
   阈值与依据见 data-careers.js 的 CREDIT.multi 注释。

   ★ 使用率的基数刻意用「按收入本可获得的无抵押额度」而不是最终的 limit ——
     用 limit 会形成循环依赖（额度要用多头系数，多头系数又要用额度）。 */
function multiBorrowingOf(g, p, f){
  const C = window.CREDIT || {}, M = C.multi || {};
  if(!p) return { mult:1, level:'—', nProducts:0, products:[], draws:0, util:0, reasons:[] };
  f = f || finance(p);
  const counted = Array.isArray(M.counted) ? M.counted : ['credit','other','bank'];
  const reasons = [];

  /* ① 在贷信用类产品数 */
  const products = counted.filter(k => numOr(p.liabs[k]) > 0);
  const nProducts = products.length;
  const pWarn = numOrDef(M.productWarn, 1);
  let productMult = 1;
  if(nProducts > pWarn){
    productMult = Math.max(numOrDef(M.productFloor, 0.7),
                           Math.pow(numOrDef(M.productStep, 0.86), nProducts - pWarn));
    /* 文案用产品中文名 —— 界面直接把 reasons 展示给玩家，
       显示内部 key（credit / bank）等于把实现细节漏出去。 */
    const names = products.map(k => (loanType(k) || {}).nm || k);
    reasons.push(`同时在 ${nProducts} 个信用类产品上有余额（${names.join(' / ')}）`);
  }
  /* ② 近期信用贷借款次数 —— 借新还旧的直接信号 */
  const win   = Math.max(1, numOrDef(M.drawWindow, 6));
  const now   = numOr(g && g.round);
  const draws = (p.loanDrawRounds || []).filter(r => now - numOr(r) < win).length;
  const dWarn = numOrDef(M.drawWarn, 1);
  let drawMult = 1;
  if(draws > dWarn){
    drawMult = Math.max(numOrDef(M.drawFloor, 0.65),
                        Math.pow(numOrDef(M.drawStep, 0.88), draws - dWarn));
    reasons.push(`最近 ${win} 个回合内申请了 ${draws} 次信用贷`);
  }
  /* ③ 额度使用率（相对「按收入本可获得的额度」） */
  const base = Math.max(1, Math.min(annual(numOr(p.inFT?f.passive:f.totalIncome)) * numOrDef(C.incomeMult, 1.2),
                                   numOrDef(C.hardCap, 600000)));
  const util = numOr(p.liabs.bank) / base;
  const uWarn = numOrDef(M.utilWarn, 0.6), uMax = numOrDef(M.utilMax, 1);
  let utilMult = 1;
  if(util > uWarn){
    const over = Math.min(1, (util - uWarn) / Math.max(0.01, uMax - uWarn));
    utilMult = Math.max(numOrDef(M.utilFloor, 0.75), 1 - over * (1 - numOrDef(M.utilFloor, 0.75)));
    reasons.push(`信用贷额度使用率 ${(util * 100).toFixed(0)}%`);
  }
  const mult = Math.max(0.05, Math.min(1, productMult * drawMult * utilMult));
  const level = mult >= 0.99 ? '正常' : mult >= 0.8 ? '关注' : mult >= 0.6 ? '较集中' : '多头';
  return { mult, level, nProducts, products, draws, drawWindow: win, util, base,
           productMult, drawMult, utilMult, reasons };
}

function creditGradeOf(score){
  if(score >= 0.95) return { key:'A', label:'优质' };
  if(score >= 0.75) return { key:'B', label:'良好' };
  if(score >= 0.50) return { key:'C', label:'一般' };
  if(score >= 0.30) return { key:'D', label:'较差' };
  return { key:'E', label:'受限' };
}
function creditProfile(g, p){
  const C = window.CREDIT || {};
  if(!p) return null;
  const f = finance(p);
  const rate = loanType('bank').rate || 0.01;
  const st = p.stats || {};
  const monthlyIncome = numOr(p.inFT?f.passive:f.totalIncome);
  const annualIncome  = annual(monthlyIncome);
  const used   = numOr(p.liabs.bank);
  const jobless = isJobless(p);
  const retired = !!p.retired;
  const maxDTI  = numOrDef(C.maxDTI, 0.55);
  const reasons = [];
  /* 多头借贷档案要最先算出来：下面的主体资格检查会用到它的硬规则判定 */
  const multi = multiBorrowingOf(g, p, f);

  /* ① 主体资格：第一还款来源，或可抵押的资产。
     两者都没有才是真的借不到 —— 失业但有房 / 有存单的人，现实中仍有抵押融资渠道。 */
  const appraisal    = appraiseAll(g, p);
  const collateral   = appraisal.collateral;
  const byCollateral = Math.round(collateral * numOrDef(C.collateralRate, 0.5));
  if(monthlyIncome <= 0 && byCollateral <= 0){
    reasons.push(jobless
      ? '当前处于失业 / 求职期，既没有稳定收入也没有可抵押的资产，无法获得授信。'
      : '当前没有任何收入来源、也没有可抵押的资产，不符合「第一还款来源」要求。');
  }
  const banLeft = Math.max(0, numOr(p.creditBanUntil) - numOr(g && g.round));
  if(banLeft > 0) reasons.push(`征信恢复期内（还需 ${banLeft} 个回合），暂不受理新的授信申请。`);
  /* 风控硬规则：多头过于集中直接拒贷，不是降额 —— 现实里这种客户过不了审批 */
  if(multi.nProducts >= numOrDef(C.rejectProducts, 4)){
    reasons.push(`多头借贷：同时在 ${multi.nProducts} 个信用类产品上有余额，超出风控上限（${numOrDef(C.rejectProducts, 4)} 个）。`);
  } else if(multi.draws >= numOrDef(C.rejectDraws, 4)){
    reasons.push(`近期借款过于频繁：最近 ${multi.drawWindow} 个回合内申请了 ${multi.draws} 次，风控判定为「借新还旧」倾向。`);
  }

  /* ② 信用系数：还得上过吗 */
  let score = numOrDef(C.base, 1);
  const bankrupts     = numOr(st.bankrupts);
  const deficitMonths = numOr(st.deficitMonths);
  if(bankrupts > 0) score *= Math.pow(numOrDef(C.bankruptMult, 0.45), bankrupts);
  /* 白户：只看有没有【还款记录】。若用「借过款」做判据，会出现
     「借满之后因为不再是白户、额度反而回升」的怪事 —— 判据要跟着现实走。 */
  else if(numOr(st.repaid) <= 0 && numOr(st.loansCleared) <= 0) score *= numOrDef(C.thinFile, 0.90);
  if(deficitMonths > 0){
    score *= Math.max(numOrDef(C.deficitFloor, 0.6),
                      Math.pow(numOrDef(C.deficitMult, 0.94), deficitMonths));
  }
  score = Math.max(numOrDef(C.bankruptFloor, 0.2), Math.min(1, score));
  /* ③ 多头借贷：这是【行为记录】，与有没有工作无关 ——
     所以作用在征信分上（进而同时影响收入授信与抵押授信），
     而不是像失业那样只压收入侧。 */
  score = Math.max(0.05, Math.min(1, score * multi.mult));
  /* ★ 就业状态只作用于【收入授信】，不作用于【抵押授信】：
     抵押贷看的是抵押物价值，与有没有工作无关。
     若把失业折扣也乘到抵押额度上，就会出现「失业 → 授信清零 → 连房子都抵押不出去」，
     等于把「失业」直接变成「出局」—— 而现实里抵押融资恰恰是失业者的救命通道。 */
  const incomeScore = score
    * (jobless ? numOrDef(C.joblessMult, 0.35) : 1)
    * (retired ? numOrDef(C.retireMult, 0.5) : 1);
  const grade = creditGradeOf(score);

  /* ③ 额度：授信倍数 与 负债收入比，取较小者，再乘信用系数 */
  const byIncome = Math.min(annualIncome * numOrDef(C.incomeMult, 1.2), numOrDef(C.hardCap, 600000));
  const dtiNow   = monthlyIncome > 0 ? f.loanTotal / monthlyIncome : 1;
  const dtiRoom  = Math.max(0, monthlyIncome * maxDTI - f.loanTotal);
  const byDTI    = dtiRoom / rate;                       /* 新增月息的剩余空间折算成本金 */
  /* 两条独立的产品线，取较大者：
     ① 收入授信（在职）：年收入 × 倍数，并受 DTI 约束，再乘含就业状态的系数
     ② 资产抵押（失业 / 无收入时的主通道）：可变现资产 × 抵押率，不受 DTI 约束 */
  const incomeCap = Math.min(byIncome, used + byDTI) * incomeScore;
  const assetCap  = byCollateral * score;
  const limit     = Math.max(0, Math.round(Math.max(incomeCap, assetCap)));
  const available = Math.max(0, limit - used);

  if(reasons.length === 0 && available <= 0){
    if(used >= limit) reasons.push('授信额度已用尽。');
    else reasons.push(`负债收入比已达 ${(maxDTI * 100).toFixed(0)}% 红线`
      + `（当前 ${(dtiNow * 100).toFixed(0)}%），无法新增授信。`);
  }
  return { ok: reasons.length === 0 && available > 0, score, grade,
           limit, used, available, byIncome, byDTI, byCollateral, collateral,
           incomeScore, multi, appraisal,
           gross: Math.max(incomeCap, assetCap), want:0,
           dtiNow, maxDTI, monthlyIncome, annualIncome, rate,
           bankrupts, deficitMonths, jobless, retired, banLeft, reasons };
}

/* 信用贷补足计划：按最小允许单位（1 元）计算恰好足以支付的借款额，不超过可贷额度 */
function loanFillPlan(g, p, gap){
  const cp = creditProfile(g, p) || { ok:false, available:0, limit:0, used:0, rate:loanType('bank').rate || 0.01, reasons:['无法评估授信。'] };
  const available = Math.max(0, Math.floor(numOr(cp.available)));
  const rate = numOrDef(cp.rate, loanType('bank').rate || 0.01);
  const need = gap == null ? 0 : Math.max(0, Math.ceil(numOr(gap)));
  const isFill = gap != null && need > 0;
  const suggested = isFill ? Math.min(need, available) : Math.min(1000, available);
  const remainingShortfall = isFill ? Math.max(0, need - suggested) : 0;
  return {
    isFill, need, available, suggested,
    extraBorrowed: isFill ? Math.max(0, suggested - need) : 0,
    monthlyInterest: Math.round(suggested * rate),
    coversGap: !isFill || suggested >= need,
    remainingShortfall,
    credit: cp
  };
}

/* 战绩统一口径：明确区分最近年度实结（带期间凭据）、当前月净现金流、未来年度预计净额 */
function playerResultSummary(g, p){
  const monthly = settleCashflow(p);
  const plan = settlementPlan(p);
  const st = p && p.lastCashflowStatement;
  const hasReceipt = !!(st && st.version === 1 && Number.isFinite(st.amount) && Number.isFinite(st.since));
  const lastSettled = hasReceipt ? {
    amount: st.amount,
    since: st.since,
    through: st.since + 1,
    period: `${st.since}→${st.since + 1} 岁`
  } : null;
  const settledYears = numOr(p && p.settledYears);
  const lastSettledLabel = lastSettled
    ? `${lastSettled.period}实结 ${money(lastSettled.amount)}`
    : (settledYears > 0 ? '缺少历史实结凭据' : '尚未结算');
  return {
    inFT: !!(p && p.inFT),
    cash: numOr(p && p.cash),
    netWorth: netWorth(p),
    rankNetWorth: rankNetWorth(g, p),
    finalRankNetWorth: (p && p.finalRankNetWorth != null && Number.isFinite(p.finalRankNetWorth)) ? p.finalRankNetWorth : null,
    finalRankSource: (p && p.finalRankSource) || null,
    monthly,
    expectedAnnual: plan.amount,
    lastSettled,
    lastSettledLabel,
    settledYears
  };
}

/* ------------------------------ 玩家 ------------------------------ */
const ASSET_KEYS = ['stocks','realEstate','business','ftBusiness','savings','funds','lands','collectibles'];
function newPlayer(i, name, job, color, icon){
  return {
    id:i, seat:i, name:name||('玩家'+(i+1)), color, icon,
    job,
    salary: job.salary,
    children: 0,
    family:{version:1,children:[],contributionYears:0,estimatedContributionYears:0,lastYearAge:AGE_START-1},
    cash: 0,
    liabs: { home:job.liab.home, school:job.liab.school, car:job.liab.car, credit:job.liab.credit, bank:0, other:0, extraPay:0 },
    assets: { stocks:[], realEstate:[], business:[], ftBusiness:[], savings:[], funds:[], lands:[], collectibles:[] },
    pos: 0, ftPos: 0, inFT: false,
    ftIncomeVersion: 1, ftGain: 0,
    charityTurns: 0, skipTurns: 0, pausedThisTurn: false, pausedNotified: false,
    /* 每个玩家独立计龄；settledAge 仅为旧存档兼容镜像，不再决定发薪。 */
    age: AGE_START, settledAge: AGE_START, settledYears: 0, finished: false,

    /* 人生模拟：精力 / 就业 / 医疗，以及由年龄推导出的收入支出参数 */
    energy: 100, baseSalary: job.salary, salaryMult: 1, salaryPhase: '', taxesCur: null,
    lifeStage: '', lifeCoef: 1, elderCare: 0,
    joblessProgress: 0, joblessNeed: 0, wings: 0,
    medicalExp: 0, crisisTurns: 0,
    /* 信用贷禁贷期（破产后的征信恢复期）：到这一轮为止不受理新的授信申请 */
    creditBanUntil: 0,
    /* 信用贷的申请轮次（最多保留最近若干条）—— 多头借贷识别要看「近期借了几次」，
       这是「借新还旧」最直接的行为信号。 */
    loanDrawRounds: [],
    /* 退休突变点是否已结清（只触发一次；用显式标记而不是靠 p.retired 推导） */
    retireSettled: false, retireRound: null,
    dreamIdx: i % DREAMS.length, dreamOwned: false,
    /* 单人模式：达成的里程碑（人生赢家 / 企业帝国），含达成时的年龄 ——
       单人模式不在达成瞬间结束对局，所以要记下「什么时候达成的」。 */
    achievements: [],
    options: [], shorts: [],
    turnsPlayed: 0,
    out: false, outReason: '',
    franchise: [],
    /* 复盘数据：决策计数 / 关键节点 / 逐轮财富快照（随整局状态一起被存档持久化） */
    stats: null, track: [], trackVersion:1, milestones: [],
    escaped: false, escapeRound: null, escapePassive: 0,
    reportShown: false
  };
}

/* ------------------------------ 开局 ------------------------------ */
let gameSeq = 0;
const sessionTokens = new WeakMap();
const pendingSessions = new WeakMap();
const dealBindings = new WeakMap();
const pendingDealTerms = new WeakMap();
const DEAL_TERM_KEYS = ['id','deck','kind','nm','base','cost','dp','cf','rent','price','interest','capital','joint','tier','opProfile','symbol','min','max','dir','strike','premium','unit','note'];
function snapshotDealTerms(card){
  if(!card || typeof card !== 'object') return null;
  const out = {};
  DEAL_TERM_KEYS.forEach(k=>{ if(card[k] !== undefined) out[k] = card[k]; });
  return Object.freeze(out);
}
function randomEntropy(){
  try{
    if(typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'){
      return crypto.randomUUID().replace(/-/g, '');
    }
    if(typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'){
      const buf = new Uint32Array(4);
      crypto.getRandomValues(buf);
      return Array.from(buf, x=>x.toString(16).padStart(8, '0')).join('');
    }
  }catch(e){}
  return Date.now().toString(36) + '_' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}
function makeGameId(prefix){
  return `${prefix || 'g'}_${++gameSeq}_${randomEntropy()}`;
}
function sessionToken(g){
  if(!g || typeof g !== 'object') return '';
  let tok = sessionTokens.get(g);
  if(!tok){ tok = makeGameId('st'); sessionTokens.set(g, tok); }
  return tok;
}
function rotateSessionToken(g){
  if(!g || typeof g !== 'object') return '';
  const tok = makeGameId('st');
  sessionTokens.set(g, tok);
  return tok;
}
function isPendingFromCurrentSession(g, P){
  if(!g || !P || typeof P !== 'object') return false;
  return pendingSessions.get(P) === sessionToken(g);
}
function isBoundDeal(card){ return dealBindings.has(card); }
function bindDeal(g, P, card){
  if(!g || !P || !card || typeof card !== 'object') return card;
  const terms = snapshotDealTerms(card);
  dealBindings.set(card, { game:g, pendingId:P.pendingId || null, sessionToken:sessionToken(g), pid:P.p, terms });
  let map = pendingDealTerms.get(P);
  if(!map){ map = new Map(); pendingDealTerms.set(P, map); }
  const key = card.deck || card.id || '__deal__';
  if(!map.has(key)) map.set(key, terms);
  if(P.deal === card) map.set('__current__', map.get(key) || terms);
  return card;
}
function lockedDealTerms(g, P, card){
  if(!g || !P) return null;
  const map = pendingDealTerms.get(P);
  const target = card || P.deal;
  if(target){
    const b = dealBindings.get(target);
    if(b && b.game === g && b.pendingId === P.pendingId && b.sessionToken === sessionToken(g) && b.pid === P.p && b.terms){
      return b.terms;
    }
    if(map){
      const key = target.deck || target.id || '__deal__';
      if(map.has(key)) return map.get(key);
    }
  }
  if(map && map.has('__current__')) return map.get('__current__');
  return P.deal ? snapshotDealTerms(P.deal) : null;
}
function dealMatchesPending(g, P, card){
  if(!g || !P || !card || typeof card !== 'object' || !P.deal) return false;
  const b = dealBindings.get(card);
  if(b){
    return b.game === g && b.pendingId === P.pendingId && b.sessionToken === sessionToken(g) && b.pid === P.p;
  }
  return card === P.deal;
}
function isWeakGameId(id){
  return !id || typeof id !== 'string' || /^(g_\d+_\d+|legacy_\d+_\d+|legacy)$/.test(id);
}
function newGame(cfg){
  /* 游戏模式：age = 年龄模式（20 岁起步，70 岁终龄结算）；
     solo = 单人模式（同为年龄制，但只有 1 位玩家，且启用退休断崖与机构替代）；
     endless = 无限模式 */
  const mode = cfg.mode === 'solo' ? 'solo'
             : cfg.mode === 'endless' ? 'endless' : 'age';
  const n = mode === 'solo' ? 1 : cfg.count;      /* 单人模式强制 1 位玩家 */
  /* ★ 随机源必须在洗牌【之前】建好，并贯穿到牌堆与掷骰 ——
     否则 `cfg.seed` 只决定了掷骰，而「谁是什么职业」「先抽到哪张卡」仍走 Math.random()，
     于是同一份 seed 两次开局会得到完全不同的对局（存档重放、复盘与回归都失去意义）。
     不传 seed 时只在开局生成随机初值，此后所有业务随机都推进同一份可保存状态。 */
  const rngState=randomState(cfg.seed),rng=randomSource(rngState);
  const careers = shuffle(CAREERS.slice(), rng);
  const portfolios = shuffle(PORTFOLIOS.slice(), rng);
  const g = {
    gameId: makeGameId('g'),
    rule: cfg.rule || '101',
    mode,
    startAge: AGE_START, endAge: AGE_END, timeVersion: 2,
    players: [], cur: 0, round: 1, turnNo: 0,
    phase: 'ratrace',
    over: false, winner: null, winReason: '',
    /* 单人模式：当前人生阶段下标（开局为「起步期」）与退休结算结果 */
    soloStage: null, soloResult: null,
    /* 资产行情冲击的累计值（各类资产各一份）：空对象表示尚未发生过行情冲击。
       资产估值 = 账面 × 周期 × 该冲击 × 折旧，见 appraiseAsset。 */
    market: {},
    /* 退休突变点的结算结果（UI 据此提示「为什么收入突然少了一半」）*/
    lastRetire: null, finalSettled: null,
    log: [], pending: null, lastDice: [], lastPath: [],
    rng, rngState,
    decks: {
      small:  makeDeck(DECK_SMALL, rng),
      big:    makeDeck(DECK_BIG, rng),
      market: makeDeck(cfg.rule==='202' ? DECK_MARKET_202 : DECK_MARKET_101, rng),
      doodad: makeDeck(cfg.rule==='202' ? DECK_DOODAD_202 : DECK_DOODAD_101, rng),
      capgain:makeDeck(DECK_CAPGAIN, rng),
      cashflow:makeDeck(DECK_CASHFLOW, rng)
    },
    marketDrawn: 0
  };
  for(let i=0;i<n;i++){
    const p = newPlayer(i, (cfg.names&&cfg.names[i])||('玩家'+(i+1)), careers[i%careers.length],
                        PLAYER_COLORS[i].c, PLAYER_ICONS[i]);
    ensureLoans(p);                       /* 职业卡负债 → 贷款计划（本金 / 月供 / 期数） */
    if(g.rule==='202'){
      const pf = portfolios[i%portfolios.length];
      applyPortfolio(p, pf);
      ensureLoans(p);                     /* 组合卡追加的负债与月供并入计划 */
      p.portfolio = pf;
      /* 组合卡里的资产在开局就已持有 → 买入轮次记为第 1 轮（折旧从 20 岁起算）。
         不标记的话，它们会在玩家第一次买入任何资产时被误标成「当前轮次」，
         折旧年限凭空少算。 */
      ASSET_KINDS.forEach(k => (p.assets[k] || []).forEach(it => stampAsset(g, it, k)));
    }
    refreshLife(g, p);                    /* 按年龄推导工资 / 税负 / 支出系数 / 赡养支出 */
    p.energy = energyMax(g, p);           /* 开局精力满格 */
    p.age = p.settledAge = g.startAge;   /* 首次发薪结算 20→21 岁这一年 */
    const f = finance(p);
    /* 第 7 步：起始现金 = 月现金流 + 储蓄（202 规则另加初始投资组合中的现金） */
    p.cash = f.cashflow + p.job.savings + (p.pfCash || 0);
    p.startCash = p.cash;
    g.players.push(p);
  }
  const modeNm = g.mode === 'solo'    ? `单人模式（${g.startAge}→${g.endAge} 岁，共 ${maxYears(g)} 次年度结算）`
               : g.mode === 'age'     ? `年龄模式（${g.startAge}→${g.endAge} 岁，共 ${maxYears(g)} 次年度结算）`
               : '无限模式';
  log(g, `游戏开始 · ${g.rule} 规则 · ${n} 位玩家 · ${modeNm}`, 'sys');
  syncPhase(g);
  /* 门槛倍数从 escapeMargin 读 —— 与判定、面板、复盘同源 */
  log(g, g.rule==='202'
    ? `跳出条件：被动收入 > 总支出 × ${escapeMargin(g)}；启用资本利得/大额现金流卡、做空与期权。`
    : `跳出条件：被动收入 > 总支出 × ${escapeMargin(g)}；投资机会格仅抽投资卡。`, 'info');
  g.players.forEach(p=>{
    log(g, `${p.name} 抽到【${p.job.name}】工资 ${money(p.salary)}，起始现金 ${money(p.cash)}`, 'info', p.name, {pid:p.id,scope:'private'});
  });
  if(isSolo(g)){
    const S = window.SOLO;
    g.soloStage = soloStageOf(g);
    const st = window.SOLO_STAGES[g.soloStage];
    log(g, `单人模式规则：${S.retireAge} 岁起工资停发，养老金按缴费年数计算（${window.FAMILY.pensionFullYears} 年达到基础工资的 ${Math.round(S.pensionRatio*100)}%）；退休医疗随年龄增加；` +
           `没有其他玩家 —— 遇到投资机会只能「买入」或「放弃」，202 大额房产的联合购买由机构合伙人承接`, 'info');
    log(g, `【人生阶段 1/${window.SOLO_STAGES.length}】${st.nm} · ${st.range} · ${st.tag} —— 本期核心：${st.tension}`, 'info');
  }
  assetMarket(g); migrateAssets(g);
  g.players.forEach(p=>{p.cashflowPreview=cashflowSnapshot(g,p);});
  trackRound(g);                   /* 起始快照：报告的财富走势从第 1 轮就有基准点 */
  return g;
}

function applyPortfolio(p, pf){
  if(pf.cash) p.cash = (p.cash||0) + 0;   // 现金直接加到起始现金
  if(pf.stocks) for(const k in pf.stocks){
    p.assets.stocks.push({ symbol:k, shares:pf.stocks[k].shares, cost:pf.stocks[k].cost });
  }
  if(pf.realEstate) pf.realEstate.forEach(x=>p.assets.realEstate.push(Object.assign({},x)));
  if(pf.business) pf.business.forEach(x=>p.assets.business.push(Object.assign({},x)));
  if(pf.land) p.assets.lands.push(Object.assign({},pf.land));
  if(pf.collectible) p.assets.collectibles.push(Object.assign({},pf.collectible));
  if(pf.liabs) for(const k in pf.liabs){ p.liabs[k] = (p.liabs[k]||0) + pf.liabs[k]; }
  /* 组合卡附带的 extraPay 本质是那笔负债的月供：并进对应贷款的计划里，
     避免既算一份月供、又在「每月额外固定支出」里再算一次（重复计费） */
  if(pf.extraPay){
    const target = Object.keys(pf.liabs || {}).filter(k=> LOAN_KEYS.indexOf(k) >= 0)[0];
    if(target){
      p._pfExtra = p._pfExtra || {};
      p._pfExtra[target] = (p._pfExtra[target] || 0) + pf.extraPay;
    } else {
      p.liabs.extraPay = (p.liabs.extraPay||0) + pf.extraPay;
    }
  }
  p.pfCash = pf.cash || 0;
  p.pfIncome = pf.income || null;
  if(pf.income){
    const amt = pf.income.interest || pf.income.dividend || 0;
    if(pf.income.interest) p.assets.savings.push({ nm:pf.nm, cost:pf.cash||5000, interest:amt });
    else p.assets.funds.push({ nm:pf.nm, cost:pf.cash||3000, interest:amt });
  }
}

/* ------------------------------ 日志 ------------------------------ */
function log(g, text, type, who, meta){
  let whoName = '';
  let pid = null;
  if(who && typeof who === 'object' && who.id != null){
    whoName = who.name || '';
    pid = who.id;
  } else {
    whoName = who || '';
  }
  const m = (meta && typeof meta === 'object') ? meta : null;
  if(m && m.pid != null) pid = m.pid;
  else if(pid == null && whoName && g && Array.isArray(g.players)){
    const matches = g.players.filter(x=>x && x.name === whoName);
    if(matches.length === 1) pid = matches[0].id;
  }
  const entry = { text, type:type||'info', who:whoName, t:Date.now(), round:g.round };
  if(pid != null) entry.pid = pid;
  if(m && m.scope) entry.scope = m.scope;
  else if(!whoName && pid == null) entry.scope = 'public';
  if(m && Array.isArray(m.participants) && m.participants.length){
    entry.participants = [...new Set(m.participants.filter(x=>x!=null))];
  }
  g.log.unshift(entry);
  if(g.log.length > 300) g.log.length = 300;
}

/* ------------------------------ 年龄 / 轮次 ------------------------------ */
/* 年龄属于玩家。只在发薪 / 分红日推进，round 仅用于轮转与回合制效果。 */
function ageOf(g, p){
  p = p || current(g);
  return numOrDef(p && p.age, g.startAge);
}
function yearsLeft(g, p){ return Math.max(0, g.endAge - ageOf(g, p)); }
function maxYears(g){ return g.endAge - g.startAge; }
function maxRounds(g){ return Infinity; }  /* 兼容旧调用；年龄模式也没有固定轮数上限 */
function lifeComplete(g, p){ return isAgeMode(g) && ageOf(g, p) >= g.endAge; }
function isPaused(p){ return !!(p && (p.pausedThisTurn || numOr(p.skipTurns) > 0)); }
function isLandRealEstate(re){ return !!(re && (re.tier === 'land' || /地块|用地|土地/.test(re.nm || ''))); }

/* 旧档保留已经发生的现金和年龄，从恢复点开始按发薪日推进，绝不重发历史收入。 */
function recordFinalRank(g, p, source){
  if(!g || !p || g.mode !== 'age' || p.out) return null;
  if(p.finalRankNetWorth != null && Number.isFinite(p.finalRankNetWorth)) return p.finalRankNetWorth;
  p.finalRankNetWorth = netWorth(p);
  p.finalRankAge = ageOf(g, p);
  p.finalRankRound = p.finishRound || g.round;
  p.finalRankSource = source || 'age-settlement';
  return p.finalRankNetWorth;
}
function rankNetWorth(g, p){
  if(!p) return 0;
  if(g && g.mode === 'age' && p.finalRankNetWorth != null && Number.isFinite(p.finalRankNetWorth)){
    return p.finalRankNetWorth;
  }
  return netWorth(p);
}
function rankPlayers(g, players){
  const list = (players || (g && g.players) || []).slice();
  return list.sort((a, b)=>{
    const aOut = !!(a && a.out), bOut = !!(b && b.out);
    if(aOut !== bOut) return aOut ? 1 : -1;
    const d = rankNetWorth(g, b) - rankNetWorth(g, a);
    if(d !== 0) return d;
    return a.id - b.id;
  });
}
function rankPosition(g, p, players){
  if(!p || p.out) return null;
  const list = (players || (g && g.players) || []).filter(x=>x && !x.out);
  const val = rankNetWorth(g, p);
  let higher = 0;
  for(const x of list){
    if(rankNetWorth(g, x) > val) higher++;
  }
  return higher + 1;
}
function eligibleRankCount(g, players){
  return (players || (g && g.players) || []).filter(x=>x && !x.out).length;
}
function migrateFinalRank(g){
  if(!g || g.mode !== 'age' || !Array.isArray(g.players)) return g;
  g.players.forEach(p=>{
    if(!p || p.out || !p.finished) return;
    if(p.finalRankNetWorth != null && Number.isFinite(p.finalRankNetWorth)) return;
    const track = Array.isArray(p.track) ? p.track : [];
    let snap = null;
    if(p.finishRound != null){
      snap = track.find(t=>t && t.age === g.endAge && t.round === p.finishRound && Number.isFinite(t.net)) || null;
    }
    if(!snap && g.over){
      const endPts = track.filter(t=>t && t.age === g.endAge && Number.isFinite(t.net));
      if(endPts.length) snap = endPts[endPts.length - 1];
    }
    if(snap){
      p.finalRankNetWorth = snap.net;
      p.finalRankAge = g.endAge;
      p.finalRankRound = snap.round;
      p.finalRankSource = 'legacy-track';
    } else {
      p.finalRankNetWorth = netWorth(p);
      p.finalRankAge = ageOf(g, p);
      p.finalRankRound = p.finishRound || g.round;
      p.finalRankSource = 'legacy-compat';
    }
  });
  return g;
}
function collectPendingNodes(root){
  const list = [];
  const walk = (node, depth)=>{
    if(!node || typeof node !== 'object' || depth > 8 || list.includes(node)) return;
    list.push(node);
    if(node.returnPending) walk(node.returnPending, depth + 1);
    if(node.returnOpportunity) walk(node.returnOpportunity, depth + 1);
  };
  walk(root, 0);
  return list;
}
function allocatePendingId(g, usedSet){
  const m = assetMarket(g);
  const used = usedSet || new Set();
  if(!usedSet && g && g.pending){
    collectPendingNodes(g.pending).forEach(n=>{
      if(typeof n.pendingId === 'string' && n.pendingId.trim()) used.add(n.pendingId);
    });
  }
  const turn = numOr(g.turnNo);
  used.forEach(id=>{
    const hit = /^p_(\d+)_(\d+)$/.exec(id);
    if(hit && Number(hit[1]) === turn){
      const seq = Number(hit[2]);
      if(Number.isSafeInteger(seq) && seq > m.next) m.next = seq;
    }
  });
  let nid;
  do{ nid = `p_${turn}_${++m.next}`; }while(used.has(nid));
  used.add(nid);
  return nid;
}
function migratePendingIds(g){
  if(!g || !g.pending) return g;
  /* 恢复时如遇到已扣款但尚未清理的自由圈事件，直接推进至后续待办或清空，绝不重复扣款或卡在“接受结果”。 */
  if(g.pending.type==='ftEvent' && g.pending._consumed) g.pending=sanitizePendingForOutPlayer(g,g.pending);
  if(!g.pending && hasPendingDebts(g)) activatePendingDebt(g);
  if(!g.pending) return g;
  const nodes = collectPendingNodes(g.pending);
  const allExisting = new Set();
  const m = assetMarket(g);
  const turn = numOr(g.turnNo);
  /* 两阶段分配：先收集全部已有合法编号并推进序号下界，再仅对缺号或冲突节点补号，绝不抢占嵌套子节点原有编号。 */
  nodes.forEach(node=>{
    if(typeof node.pendingId === 'string' && node.pendingId.trim()){
      allExisting.add(node.pendingId);
      const hit = /^p_(\d+)_(\d+)$/.exec(node.pendingId);
      if(hit && Number(hit[1]) === turn){
        const seq = Number(hit[2]);
        if(Number.isSafeInteger(seq) && seq > m.next) m.next = seq;
      }
    }
  });
  const claimed = new Set();
  nodes.forEach(node=>{
    const valid = typeof node.pendingId === 'string' && node.pendingId.trim().length > 0;
    if(valid && !claimed.has(node.pendingId)){
      claimed.add(node.pendingId);
    } else {
      const nid = allocatePendingId(g, allExisting);
      node.pendingId = nid;
      claimed.add(nid);
    }
  });
  nodes.forEach(node=>{
    if(node.deal && typeof node.deal === 'object'){
      bindDeal(g, node, node.deal);
      Object.freeze(node.deal);
    }
    if(node.flow && node.flow.cards && typeof node.flow.cards === 'object'){
      Object.values(node.flow.cards).forEach(c=>{
        if(c && typeof c === 'object'){
          bindDeal(g, node, c);
          Object.freeze(c);
        }
      });
    }
  });
  return g;
}
function migratePendingMarketNode(g, P){
  if(!P || typeof P !== 'object') return;
  const card = P.type === 'market' ? P.card : (P.type === 'opportunity202' ? P.market : null);
  if(card && P.impact && typeof P.impact === 'object' && P.impact.applied === undefined){
    const applied = isMarketImpactApplied(g, P, card);
    P.impact.applied = applied;
    P.impact.legacyInferred = applied ? 'settled' : 'unsettled';
  }
  if(P.returnOpportunity) migratePendingMarketNode(g, P.returnOpportunity);
  if(P.returnPending) migratePendingMarketNode(g, P.returnPending);
}
function migrateTime(g){
  if(isWeakGameId(g.gameId)) g.gameId = makeGameId('mig');
  if(g.timeVersion === 2){
    migrateAgeLimit(migrateTrack(migrateFTIncome(migrateFamily(migrateAssets(g)))));
    expireOptions(g);
    migrateFinalRank(g);
    migrateNegativeCash(g);
    migratePendingIds(g);
    migratePendingMarketNode(g, g.pending);
    return g;
  }
  const legacyAge = g.startAge + Math.max(0, numOr(g.round) - 1);
  g.players.forEach(p=>{
    p.age = isAgeMode(g) ? Math.min(g.endAge, legacyAge) : legacyAge;
    ASSET_KINDS.forEach(k=>(p.assets[k] || []).forEach(it=>{
      if(it.heldYears == null) it.heldYears = Math.max(0, g.round - numOrDef(it.buyRound, 1));
    }));
    p.settledAge = p.age;
    p.settledYears = Math.max(0, p.age - g.startAge);
    p.finished = !!g.over && !p.out && lifeComplete(g, p);
    if(p.escapeRound != null && p.escapeAge == null) p.escapeAge = g.startAge + p.escapeRound - 1;
    (p.track || []).forEach(t=>{ if(t.age == null) t.age = g.startAge + t.round - 1; });
  });
  g.lastRetire = null;
  g.timeVersion = 2;
  log(g, '已更新结算规则：从现在起，每经过一个发薪日或分红日只结算一年并长一岁。历史现金保留，旧记录不重新入账。', 'info');
  migrateAgeLimit(migrateTrack(migrateFTIncome(migrateFamily(migrateAssets(g)))));
  expireOptions(g);
  migrateFinalRank(g);
  migrateNegativeCash(g);
  migratePendingIds(g);
  migratePendingMarketNode(g, g.pending);
  return g;
}
/* 只延长尚未结束的原 65 岁对局；历史结果、现金、已锁定缺口不重算。 */
function migrateAgeLimit(g){
  if(!isAgeMode(g)||g.over||g.endAge!==65)return g;
  g.endAge=AGE_END;
  g.players.forEach(p=>{
    if(p.finished&&!p.out&&p.age<g.endAge){p.finished=false;delete p.finishRound;}
  });
  log(g,`本局终龄已延长至 ${g.endAge} 岁，已发生的年度结算与现金保留，不补发历史收入。`,'info');
  return g;
}
/* 只切换未来收入来源。旧快照保留供核对，不改现金、出圈奖励及已锁定的年度缺口。 */
function migrateFTIncome(g){
  g.players.forEach(p=>{
    if(p.ftIncomeVersion===1) return;
    p.ftIncomeVersion=1;
    if(!p.inFT) return;
    const previousIncome=numOr(p.ftBase)+(p.assets.ftBusiness||[]).reduce((s,x)=>s+numOr(x.cf),0);
    const income=ftMonthly(p);
    p.ftIncomeMigration={version:1,round:g.round,age:ageOf(g,p),previousIncome,income};
    log(g,`${p.name} 的自由圈收入已改按当前持仓：月分红 ${money(previousIncome)} → ${money(income)}。售出资产不再分红，历史现金与出圈奖励保留，已发生的年度结算不重算。`,'info',p.name);
  });
  return g;
}
function migrateFamily(g){
  g.players.forEach(p=>{
    ensureFamily(p);
    if(!g.over && !p.finished && !p.out) refreshLife(g,p);
  });
  return g;
}

/* 单人模式同样按年龄推进（20→70 岁），所以也属于「年龄制」；
   凡是只关心「有没有年龄与退休」的地方用 isAgeMode，
   凡是只该在单人下生效的规则用 isSolo。 */
function isAgeMode(g){ return g.mode === 'age' || g.mode === 'solo'; }
function isSolo(g){ return g.mode === 'solo'; }
/* 模式名只在这里拼一次：isAgeMode 对单人模式也返回 true，
   各处若自己写 `isAgeMode ? '年龄模式' : '无限模式'`，单人会被显示成「年龄模式」。 */
function modeLabel(g){
  return g.mode === 'solo' ? '单人模式' : (g.mode === 'endless' ? '无限模式' : '年龄模式');
}

/* ------------------------------ 复盘数据采集 ------------------------------ */
/* 游戏结束时能给出「有据可依」的复盘：结论全部由这里记录的计数与快照推导，
   而不是事后从日志文本里猜。兼容旧存档 —— 旧档没有这些字段，initTrack 会补齐默认值。 */
const STAT_KEYS = {
  paychecks:0, dealsSeen:0, dealsBought:0, dealsPassed:0, dealsSold:0, dealsSoldTotal:0,
  investTotal:0, cfGained:0,
  loans:0, loanTotal:0, repaid:0, marketSells:0, marketProceeds:0,
  donations:0, donationTotal:0, forcedCount:0, forcedTotal:0, downsized:0, babies:0,
  liquidations:0, liquidatedValue:0, ftBusinesses:0, buyouts:0, dreams:0, loansCleared:0,
  /* 人生模拟：健康危机 / 失业求职 / 重新就业 / 精力投入总量 */
  crises:0, jobless:0, rehired:0, energySpent:0,
  /* 破产次数：征信记录的直接依据（信用额度的乘数、禁贷期的触发条件） */
  bankrupts:0,
  /* 入不敷出：失业或高负债导致收入盖不住支出的月份数与总额 */
  deficitMonths:0, deficitTotal:0,
  /* 消费升级：因社会等级（消费档次）而在意外支出上多付的累计金额 */
  doodadTierPaid:0,
  /* 单人模式：本局达成的「获胜类」成就次数（人生赢家 / 企业帝国） */
  soloWins:0,
  /* 峰值用 null 哨兵：初始 0 会让「净资产长期为负」的对局把峰值误记成 0 */
  peakPassive:null, peakNetWorth:null, peakCash:null
};
function initTrack(p){
  if(!p.stats || typeof p.stats !== 'object') p.stats = {};
  for(const k in STAT_KEYS){
    const def = STAT_KEYS[k];
    if(def === null){ if(p.stats[k] === undefined) p.stats[k] = null; }
    else if(typeof p.stats[k] !== 'number') p.stats[k] = def;
  }
  if(!Array.isArray(p.track)) p.track = [];
  if(!Array.isArray(p.milestones)) p.milestones = [];
  if(typeof p.escaped !== 'boolean') p.escaped = !!p.inFT;
  if(p.escapeRound === undefined) p.escapeRound = null;
  if(typeof p.reportShown !== 'boolean') p.reportShown = false;
  return p;
}
function bump(p, key, n){
  initTrack(p);
  p.stats[key] = (p.stats[key] || 0) + (n === undefined ? 1 : n);
}
/* 关键节点：只记「值得回看」的决策，报告的决策时间线直接用它 */
function milestone(g, p, text, kind){
  initTrack(p);
  p.milestones.push({ round:g.round, age:ageOf(g, p), text, kind:kind || 'info' });
  if(p.milestones.length > 60) p.milestones.shift();
}
/* 保留首个已知点，其后同龄回合只留最新采样；60 点上限仅裁剪中间历史。
   旧档不补造已丢失的早年记录，也不按当前收入重算过去的现金流。 */
function appendTrack(p,row){
  const last=p.track[p.track.length-1];
  if(p.track.length>1 && last.age===row.age)p.track[p.track.length-1]=row;
  else p.track.push(row);
  if(p.track.length>60)p.track.splice(1,p.track.length-60);
}
function migrateTrack(g){
  g.players.forEach(p=>{
    if(p.trackVersion===1)return;
    initTrack(p);
    const old=p.track;p.track=[];
    // 聚合不能丢掉旧档仅存于采样中的峰值，社会等级也读取这些统计。
    for(const [stat,key] of [['peakCash','cash'],['peakPassive','passive'],['peakNetWorth','net']]){
      old.forEach(row=>{if(Number.isFinite(row[key]) && (p.stats[stat]===null || row[key]>p.stats[stat]))p.stats[stat]=row[key];});
    }
    old.forEach(row=>appendTrack(p,row));
    p.trackVersion=1;p.trackLegacy=true;
  });
  return g;
}
/* 每轮观察，按各玩家年龄聚合。首个点保留；未来现金流与实际所在圈同源。 */
function trackRound(g){
  migrateTrack(g);
  g.players.forEach(p=>{
    initTrack(p);
    const f = finance(p), nw = netWorth(p);
    appendTrack(p,{ round:g.round, age:ageOf(g, p), cash:p.cash, passive:f.passive, cf:settleCashflow(p), net:nw });
    const st = p.stats;
    if(st.peakPassive === null || f.passive > st.peakPassive) st.peakPassive = f.passive;
    if(st.peakCash === null || p.cash > st.peakCash) st.peakCash = p.cash;
    if(st.peakNetWorth === null || nw > st.peakNetWorth) st.peakNetWorth = nw;
  });
}

/* ------------------------------ 回合流转 ------------------------------ */
function current(g){ return g.players[g.cur]; }
function alivePlayers(g){ return g.players.filter(p=>!p.out); }

/* 某个玩家所在的圈：圈层状态属于玩家自身，随时可查 */
function phaseOf(g, p){ return (p || current(g)).inFT ? 'fasttrack' : 'ratrace'; }
/* g.phase 是早期「全局阶段」的遗留字段。现在它只是「当前行动玩家所在圈」的镜像，
   保留仅为兼容旧存档 / 外部读取 —— 规则判断一律用 phaseOf(g,p) 或 p.inFT。 */
function syncPhase(g){ g.phase = phaseOf(g); return g.phase; }

function beginTurn(g){
  const p = current(g);
  if(g.over) return null;
  if(p.out || p.finished){ nextPlayer(g); return g.over ? null : beginTurn(g); }
  p.turnStart = { cash:p.cash, cf:settleCashflow(p) };
  /* 慈善加成回合递减 */
  if(p.charityTurns>0) { /* 在实际掷骰后消耗 */ }
  syncPhase(g);
  return p;
}

/* 「暂停回合」（裁员失业的惩罚）＝【这个回合不能行动】，而不是【把这个回合从轮转里删掉】。
   旧实现是在 nextPlayer 里递归跳过该玩家，后果是两人局里对手会连走三轮
   （甲→甲→甲→乙…），看起来就像「已经出圈的那个人还在行动」，而另一个人永远轮不到。
   现在改成：回合照常轮到他，但他本回合不能掷骰 / 交易，界面给一张明确的暂停提示卡，
   交棒后即可轮到下一位 —— 轮转始终严格交替，不会再有人被跳过。 */
function markTurnPause(g){
  const p = current(g);
  if(!p) return false;
  if(p.skipTurns > 0){
    p.skipTurns--;
    p.pausedThisTurn = true;
    p.pausedNotified = false;                 /* 交给界面去提示一次 */
    log(g, `${p.name} 本回合暂停（剩余 ${p.skipTurns} 轮）`, 'sys', p.name, {pid:p.id,scope:'public'});
  } else {
    p.pausedThisTurn = false;
  }
  return p.pausedThisTurn;
}

function nextPlayer(g){
  if(g.over || hasPendingDebts(g)) return null;
  if(isAgeMode(g) && alivePlayers(g).every(p=>p.finished)){
    isSolo(g) ? endSolo(g) : endByAge(g);
    return null;
  }
  let guard = 0;
  do{
    g.cur = (g.cur + 1) % g.players.length;
    if(g.cur === 0){
      trackRound(g);
      g.round++;
    }
    guard++;
  } while((g.players[g.cur].out || g.players[g.cur].finished) && guard < g.players.length * 2);
  expireOptions(g);
  markTurnPause(g);
  refreshLife(g, current(g));
  syncPhase(g);
  return current(g);
}

/* 年龄模式结束：按完成 70 岁终龄结算时锁定的净资产排名，最高者获胜 */
function endByAge(g){
  if(g.over) return;
  g.over = true;
  finalSettle(g);              /* 收支已逐年结清，此处只排名 */
  const aliveRaw = alivePlayers(g);
  aliveRaw.forEach(p=>recordFinalRank(g, p, 'age-settlement'));
  const alive = rankPlayers(g, aliveRaw);
  if(alive.length){
    const topVal = rankNetWorth(g, alive[0]);
    const tied = alive.filter(x=>rankNetWorth(g, x) === topVal);
    g.tiedWinners = tied.length > 1 ? tied.map(x=>x.id) : null;
    g.winner = alive[0].id;
    const curVal = netWorth(alive[0]);
    const diffNote = curVal !== topVal ? `（受后续市场影响当前账面净资产 ${money(curVal)}）` : '';
    g.winReason = tied.length > 1
      ? `到达 ${g.endAge} 岁终龄结算，按终龄净资产排名 ${tied.map(x=>x.name).join('、')} 并列第一（均为 ${money(topVal)}），按席位顺位由 ${alive[0].name} 作为并列代表${diffNote}`
      : `到达 ${g.endAge} 岁终龄结算，按终龄净资产排名 ${alive[0].name} 以 ${money(topVal)} 位列第一${diffNote}`;
    log(g, `🏁 到达 ${g.endAge} 岁，本局退休结算：${g.winReason}`, 'good', alive[0].name, { pid:alive[0].id, scope:'public' });
  } else {
    g.tiedWinners = null;
    g.winner = null;
    g.winReason = `到达 ${g.endAge} 岁，但全部玩家均已破产出局，本局无人获胜`;
    log(g, `🏁 到达 ${g.endAge} 岁，全部玩家均已出局，本局结束`, 'sys');
  }
}

/* ------------------------------ 单人模式结算 ------------------------------ */
/* 结局判定：自上而下，第一个命中即为结局。判据全部来自「什么时候做到了什么」，
   而不是「比别人多多少钱」—— 单人模式没有可比的人，只能与时间比。 */
function soloOutcome(g, p){
  const S = window.SOLO, A = p.achievements || [];
  const firstAge = k => {
    const xs = A.filter(x=>x.kind === k).map(x=>x.age).sort((a,b)=>a-b);
    return xs.length ? xs[0] : null;
  };
  const dreamAge  = firstAge('dream');
  const empireAge = firstAge('empire');
  const escapeAge = p.escapeAge != null ? p.escapeAge : null;
  const base = { dreamAge, empireAge, escapeAge, winAge:S.winAge };
  if(p.out){
    return Object.assign(base, { key:'bankrupt', win:false,
      label: p.outReason === '主动认输' ? '中途退出' : '中途出局',
      reason: `${ageOf(g, p)} 岁时${p.outReason || '出局'} —— 现金流断裂是财富积累中唯一不可逆的失败，` +
              '它不会给你「下次再说」的机会' });
  }
  if(dreamAge != null && dreamAge <= S.winAge){
    return Object.assign(base, { key:'winner', win:true, label:'人生赢家',
      reason: `${dreamAge} 岁进入财务自由圈并实现梦想，早于 ${S.winAge} 岁这道门槛；` +
              '此后即便不再工作，生活也由资产支撑 —— 这就是「财务自由」的全部含义' });
  }
  if(dreamAge != null){
    return Object.assign(base, { key:'late', win:true, label:'大器晚成',
      reason: `${dreamAge} 岁实现梦想 —— 做到了，但晚于 ${S.winAge} 岁这道门槛；` +
              '赢了结果，输了时间，而时间恰恰是财富积累里最不可再生的东西' });
  }
  if(p.inFT || p.escaped){
    return Object.assign(base, { key:'free', win:false, label:'自由未圆梦',
      reason: (escapeAge != null ? `${escapeAge} 岁跳出老鼠赛跑，` : '进入了财务自由圈，') +
              `到退休时仍未把梦想落到具体的事上 —— 有了自由，但自由没有被兑现` });
  }
  return Object.assign(base, { key:'stuck', win:false, label:'仍在老鼠赛跑',
    reason: `到 ${g.endAge} 岁退休时，被动收入仍未覆盖支出 —— 一生都在用时间换钱，` +
            '一旦停下工作，收入就归零' });
}

/* 人生评级：把「结局 + 最终社会等级」压缩成一个字母，作为单人模式的成绩。
   未出圈的人和破产的人必须区分开 —— 前者是「没做到」，后者是「没走下去」。 */
function soloGrade(g, p, oc, cls){
  if(oc.key === 'bankrupt') return 'F';
  if(oc.key === 'winner')   return 'S';
  if(oc.key === 'late')     return 'A';
  if(oc.key === 'free')     return 'B';
  /* 未出圈：已经积累了可观的资产（L3 小有积累及以上）算「差一步」，
     否则与破产同档处理 —— 都没能摆脱「用时间换钱」。 */
  return cls && cls.lv >= 3 ? 'C' : 'D';
}

/* 结算结果只在这里算一次。
   ★ 必须独立于 endSolo：单人最常见的失败路径是【中途破产】，
     而破产走的是 checkLastStanding 而不是「到 70 岁」——
     若结算只在 endSolo 里生成，破产那条路上会没有任何结算可看。 */
function buildSoloResult(g){
  const p = g.players[0];
  const cls = socialClassOf(g, p);
  const oc = soloOutcome(g, p);
  const grade = soloGrade(g, p, oc, cls);
  g.soloResult = {
    key:oc.key, label:oc.label, grade, win:oc.win, reason:oc.reason,
    lv:cls.lv, levelName:cls.level.name, cover:cls.cover, passive:cls.passive, target:cls.target,
    dreamAge:oc.dreamAge, escapeAge:oc.escapeAge, winAge:oc.winAge,
    netWorth: netWorth(p), endAge: g.endAge, endRound: g.round, endAgeNow: ageOf(g, p),
    over: g.over
  };
  g.winner = oc.win ? p.id : null;
  g.winReason = oc.reason;
  return g.soloResult;
}

function endSolo(g){
  if(g.over) return;
  g.over = true;
  /* 最后一年已经在发薪日结清，终局不补结。 */

  finalSettle(g);
  const r = buildSoloResult(g);
  log(g, `🏁 ${g.endAge} 岁终龄结算 · 人生评级 ${r.grade}（${r.label}）—— ${r.reason}`, r.win ? 'good' : 'bad', g.players[0].name);
}

/* 期权 3 回合限制：达到到期边界（expiresAt <= turnNo）即失效，不依赖轮回首位 */
function optionActive(g, o){
  return !!(o && Number.isFinite(o.expiresAt) && o.expiresAt > numOr(g && g.turnNo));
}
function expireOptions(g){
  if(!g) return;
  g.players.forEach(p=>{
    if(!p || !Array.isArray(p.options) || !p.options.length) return;
    const alive = [];
    p.options.forEach(o=>{
      if(!optionActive(g, o)){
        if(!p.out && !p.finished)
          log(g, `${p.name} 的 ${o.label} 已到期作废，权利金 ${money(o.premium*o.shares)} 损失`, 'bad', p.name);
      } else alive.push(o);
    });
    p.options = alive;
  });
}

/* ------------------------------ 掷骰 & 移动 ------------------------------ */
function diceCount(g, p){
  /* ★ 只看【这个玩家自己】的圈：g.phase 是全局的、一旦有人出圈就永久为 'fasttrack'，
     用它会泄漏到内圈玩家。圈层状态属于玩家自身（p.inFT），不能由全局量决定。 */
  if(p.inFT) return 2;
  /* 银翅膀（做慈善获得）：可把这一次掷骰换成 2 粒 —— 走得快，但落点更难控制 */
  if(numOr(p.wings) > 0 && (p.diceChoice || 1) === window.WINGS.dice) return window.WINGS.dice;
  return 1;
}
function rollDice(g, n){
  const out = [];
  for(let i=0;i<n;i++) out.push(1 + Math.floor((g.rng? g.rng():Math.random())*6));
  return out;
}
function spacesOf(g, p){ return p.inFT ? FAST_TRACK : RAT_RACE; }
const RING_LEN = 24;

/* 执行真实路径：包含落点，不包含起点；零步不绕圈，多圈不漏格。 */
function movePlayer(g, p, steps){
  const spaces = spacesOf(g, p);
  const from = p.inFT ? p.ftPos : p.pos;
  const path = [], rows = [];
  let to = from, collected = 0, deficit = 0;
  const count = Math.max(0, Math.floor(numOr(steps)));
  if(count>0)recordCashflowChanges(g,'结算前的收支调整');
  for(let i = 0; i < count; i++){
    if(g.over || p.out || p.finished || lifeComplete(g, p)) break;
    to = (to + 1) % spaces.length;
    path.push(to);
    const sp = spaces[to];
    if(sp.t !== (p.inFT ? 'cashflowday' : 'paycheck')) continue;

    /* 用长岁前的账本结算这一年，再摊还和长岁。
       年内逐月扣贷款，多个发薪日逐年重算；退休和工资阶段在长岁后切换。 */
    refreshLife(g, p);
    const since = ageOf(g, p), monthly = settleCashflow(p), plan=settlementPlan(p), amount=plan.amount;
    const statement=cashflowStatement(g,p,plan), previous=p.lastCashflowStatement;
    if(amount >= 0){ p.cash += amount; collected += amount; }
    else deficit += -amount;
    amortize(g, p, plan.schedule);
    settleFamilyYear(g,p,since);
    ASSET_KINDS.forEach(k=>(p.assets[k] || []).forEach(it=>{ it.heldYears = numOr(it.heldYears) + 1; }));
    p.age = since + 1;
    p.settledAge = p.age;
    p.settledYears = numOr(p.settledYears) + 1;
    bump(p, 'paychecks');
    rows.push({ ix:to, years:1, monthly, amount, months:plan.months, income:plan.income,
      living:plan.living, loanTotal:plan.loanTotal, expense:plan.expense, since, through:p.age });
    const retirement = retireBreakOf(g);
    if(retirement) g.lastRetire = retirement;
    p.energy = Math.min(numOr(p.energy), energyMax(g, p));
    refreshLife(g, p);
    checkSoloStage(g);
    const next=lifeComplete(g,p)?null:cashflowStatement(g,p,settlementPlan(p));
    const audit=cashflowAudit(plan,statement,previous,next);
    p.lastCashflowStatement=statement;
    p.cashflowPreview=cashflowSnapshot(g,p);
    log(g, `${p.name} 经过${p.inFT ? '分红日' : '发薪日'}：结算 1 年（${since}→${p.age} 岁）`
      + (amount >= 0 ? `，入账 ${money(amount)} = 年结余 ${money(amount)} × 1`
                     : `，入不敷出 ${money(-amount)}`)+`；${audit.summary}${audit.causes?'；原因：'+audit.causes:''}。`, amount >= 0 ? 'good' : 'bad', p.name, {pid:p.id,scope:'private'});
    g.log[0].cashflowDetails=audit.details;
    g.log[0].cashflowSummary=audit.overview;
  }
  g.lastPath = path;
  if(p.inFT) p.ftPos = to; else p.pos = to;
  const settled = rows.length ? {
    count:rows.length, yearsPaid:rows.length, skipped:0, since:rows[0].since,
    through:ageOf(g, p), arrears:0, amount:collected, deficit, years:rows
  } : null;
  return { from, to, path, collected, deficit, settled, space:spaces[to],
           lifeComplete:lifeComplete(g, p) };
}



/* ------------------------------ 格子结算 ------------------------------ */
/* 「经过结算格（发薪日 / 分红日）但未停留」时的提示数据。
   ★ 为什么需要它：结算本身发生在 movePlayer（经过与到达都结算），
     但界面原本只在【停在】结算格时才弹确认面板 —— 仅经过时只有一条日志，
     玩家看到现金涨了却不知道是发薪，也不知道涨的是哪几年的钱。

   ★ 两个「不提示」的分支，都是为了不重复播报同一件事：
     ① 停在结算格 —— resolveSpace 会弹出一个完整的确认面板（结算年数 / 金额 / 年龄变化）；
     ② 纯入不敷出 —— resolveSpace 会优先弹出入不敷出面板处理缺口。
     两者都比一条 Toast 说得更清楚，再叠一条就是同一件事说两遍。

   ★ 本函数只返回【数据】，不拼文案、不碰 DOM ——
     与「判定归引擎，文案归 UI」的既有约定一致（也使它能被 Node 侧直接断言）。 */
function paydayNoticeOf(g, landed, inFT){
  if(!landed || !landed.settled) return null;
  const st = landed.settled, sp = landed.space;
  const settleType = inFT ? 'cashflowday' : 'paycheck';
  if(sp && sp.t === settleType) return null;          /* ① 停在结算格 → 交给确认面板 */
  if(st.deficit > 0 && st.amount <= 0) return null;    /* ② 纯入不敷出 → 交给入不敷出面板 */
  return {
    /* 收支打平也算实际完成了一年的结算。 */
    kind: 'paid',
    inFT: !!inFT,
    years: st.yearsPaid,        /* 本次实际结算的年数（经过几个结算格就结几年） */
    /* 第一笔实际年度净额（含年中结清），不得再用年初月净额乘 12。 */
    perYear: (function(){
      const paid = (st.years || []).filter(y => y.years > 0)[0];
      return paid ? paid.amount : 0;
    })(),
    amount: st.amount,          /* 实发金额（与入账同源，界面不再自己算） */
    deficit: st.deficit,        /* 同一次移动里另有入不敷出的部分 */
    count: st.count,            /* 本回合经过几个结算格 */
    skipped: st.skipped,        /* 兼容字段，始终为 0 */
    since: st.since,            /* 本次结算的起点年龄 */
    yearsList: (st.years || []).filter(y => y.years > 0).map(y => y.since + 1),  /* 各笔结的年份 */
    through: st.through,        /* 结算后已结到几岁 */
    arrears: st.arrears,        /* 兼容字段，始终为 0 */
    age: st.through,   /* 当前年龄 */
    landedType: sp ? sp.t : null
  };
}

function resolveSpace(g, p, landed){
  /* 入不敷出优先处理：现金是硬约束，钱的问题没解决，后面的格子事件没有意义。
     处理完之后界面会带着 landed 回到这里，继续走原来的落格事件。 */
  if(landed && landed.deficit > 0){
    setPending(g, { type:'deficit', amount:landed.deficit, landed, title:'入不敷出', ico:'📉' });
    return g.pending;
  }
  const sp = landed.space;
  const isFT = p.inFT;
  switch(sp.t){
    case 'start':
      /* 起点 = 可休假。精力机制必须有一条玩家能主动使用的恢复通道，
         否则「资产过多 → 精力下滑」只会变成一条无法自救的死亡螺旋。 */
      setPending(g, { type:'rest', ico:'🏁', title: isFT?'财务自由圈起点':'起点' });
      break;
    case 'paycheck': case 'cashflowday':{
      /* ★ 这里显示的必须是【实际入账额】。
         旧版写的是 finance(p).cashflow（月度值），而引擎实发的是 annual(...)（年度值）——
         弹层写 ¥674、实际到账 ¥8,088，属于典型的「账实不符」。
         现在读 movePlayer（或补偿结算）落下的记录，显示与实扣同源。 */
      const st = landed && landed.settled;
      const nm = isFT ? '分红日' : '发薪日';
      const yrs = st ? st.yearsPaid : 0;
      let msg = st
        ? `结算 ${yrs} 年（${st.since}→${st.through} 岁）：入账 ${money(st.amount)}`
          + (yrs === 1 && st.deficit === 0 ? ` = 年结余 ${money(st.amount)} × 1` : `（每个${nm}各结 1 年）`)
          + (st.deficit > 0 ? `；入不敷出 ${money(st.deficit)}，已在上一面板补上` : '') + '。'
        : '本次没有新的移动结算。';
      if(landed.lifeComplete) msg += `已到达 ${g.endAge} 岁，结束回合后完成人生结算。`;

      setPending(g, { type:'info', ico:'💰', title:nm, msg });
      break;
    }
    case 'opportunity':
      if(g.rule === '202'){
        /* 202：停在投资机会格同时抽取投资卡与行情卡（投资卡由玩家选择牌堆后再抽） */
        const mk = drawMarket(g);
        setPending(g, { type:'opportunity202', market:mk, choices:['capgain','cashflow'],
          title:'投资机会格', ico:'💡' });
      } else {
        setPending(g, { type:'opportunity', choices:['small','big'], title:'投资机会格', ico:'💡' });
      }
      break;
    case 'market':{
      const mk = drawMarket(g);
      setPending(g, { type:'market', card:mk, title:'市场行情', ico:'📈' });
      break;
    }
    case 'doodad':{
      const card = drawCard(g.decks.doodad, ()=>log(g,'额外支出卡用完，重新洗牌','sys'));
      if(card) g.decks.doodad.disc.push(card);   /* 用完放回弃牌堆，抽完自动重洗 */
      /* ★ 落格时就把「实际金额」算好并锁进 pending：
         消费档次是按当下的社会等级算的，弹层上写的数字必须与实际扣款一致，
         不能让界面和扣款各算一遍（旧版失业卡就踩过这个坑）。 */
      const cost = card ? doodadCost(g, p, card) : null;
      setPending(g, { type:'doodad', card, cost, title:'额外支出', ico:'💳' });
      break;
    }
    case 'charity':{
      const f = finance(p);
      const amount = Math.round(f.totalIncome * 0.10);
      setPending(g, { type:'charity', amount, title:'公益捐赠', ico:'🎗️' });
      break;
    }
    case 'baby':
      setPending(g, { type:'baby', title:'孩子', ico:'👶' });
      break;
    case 'downsized':{
      const f = finance(p);
      setPending(g, { type:'downsized', amount:f.totalExpenses, title:'失业', ico:'📉' });
      break;
    }
    case 'business':
      setPending(g, { type:'business', title:'企业投资', ico:'🏭', shop:FT_BUSINESSES });
      break;
    case 'dream':{
      const dream = DREAMS[sp.dream];
      setPending(g, { type:'dream', dream, title:'梦想格', ico:'🌸' });
      break;
    }
    case 'taxaudit': case 'divorce': case 'lawsuit':{
      /* 金额在「落到格子的那一刻」锁定：之后中途贷款 / 变现不会改变这笔已发生的债务，
         也保证弹层上写的数字与实际扣款完全一致。 */
      const key = sp.t, ev = FT_EVENTS[key];
      let amount = 0;
      if(key === 'taxaudit') amount = Math.min(Math.max(10000, Math.round(p.cash*0.5)), p.cash);
      if(key === 'divorce')  amount = Math.round(p.cash*0.5);
      if(key === 'lawsuit')  amount = Math.min(50000, p.cash);
      setPending(g, { type:'ftEvent', key, ev, amount, title:ev.nm, ico:ev.ico });
      break;
    }
    default:
      setPending(g, { type:'info', title:sp.nm, ico:sp.ico||'•', msg:'无特殊操作。' });
  }
  return g.pending;
}
/* ------------------------------ 待处理资金缺口与动作权限 ------------------------------ */
function pendingDebts(g){
  if(!g) return [];
  if(!Array.isArray(g.pendingDebts)) g.pendingDebts = [];
  return g.pendingDebts;
}
function hasPendingDebts(g){
  return !!(g && Array.isArray(g.pendingDebts) && g.pendingDebts.some(d=>d && d.amount > 0 && g.players[d.pid] && !g.players[d.pid].out));
}
function pendingDebtFor(g, pid){
  if(!g || !Array.isArray(g.pendingDebts)) return null;
  return g.pendingDebts.find(d=>d && d.pid === pid && d.amount > 0 && g.players[d.pid] && !g.players[d.pid].out) || null;
}
function queueCashDebt(g, debt){
  if(!g || !debt || !(debt.amount > 0)) return null;
  const list = pendingDebts(g);
  const entry = {
    id: debt.id || ('debt-' + (++assetMarket(g).next)),
    pid: debt.pid,
    amount: Math.round(debt.amount),
    totalLoss: Math.round(numOrDef(debt.totalLoss, debt.amount)),
    cashUsed: Math.round(numOr(debt.cashUsed)),
    reason: debt.reason || '到期债务缺口',
    title: debt.title || '资金缺口补款',
    symbol: debt.symbol || '',
    price: debt.price == null ? null : debt.price,
    source: debt.source || 'short-cover',
    round: g.round,
    turnNo: g.turnNo
  };
  list.push(entry);
  return entry;
}
function activatePendingDebt(g){
  if(!g) return null;
  const list = pendingDebts(g).filter(d=>d && d.amount > 0 && g.players[d.pid] && !g.players[d.pid].out);
  g.pendingDebts = list;
  if(g.over || !list.length) return null;
  if(g.pending && g.pending.type === 'deficit' && g.pending.debtId && list.some(d=>d.id === g.pending.debtId))
    return g.pending;
  const d = list[0];
  const prev = (g.pending && g.pending.debtId) ? (g.pending.returnPending || null) : (g.pending || null);
  g.pending = {
    type: 'deficit',
    p: d.pid,
    pendingId: allocatePendingId(g),
    amount: d.amount,
    debtId: d.id,
    totalLoss: d.totalLoss,
    cashUsed: d.cashUsed,
    reason: d.reason,
    source: d.source,
    title: d.title || '资金缺口补款',
    ico: '📉',
    returnPending: prev
  };
  pendingSessions.set(g.pending, sessionToken(g));
  return g.pending;
}
function sanitizePendingForOutPlayer(g, pending){
  while(pending && pending.type==='ftEvent' && pending._consumed===true){
    pending=pending.returnPending || null;
  }
  if(!pending || !g) return null;
  const owner = g.players[pending.p];
  if(pending.type === 'opportunity202' && owner && owner.out){
    if(pending.market && (!pending.flow || !pending.flow.marketDone)){
      pending.flow = pending.flow || {};
      pending.flow.decision = pending.flow.decision || 'bankrupt';
      return {
        type: 'market', card: pending.market, p: pending.p,
        title: '市场行情', ico: '📈',
        impact: pending.impact, quoteRecorded: pending.quoteRecorded
      };
    }
    return null;
  }
  if(pending.type === 'market' && pending.returnOpportunity){
    const parentOwner = g.players[pending.returnOpportunity.p];
    if(parentOwner && parentOwner.out){
      delete pending.returnOpportunity;
    }
    return pending;
  }
  if(owner && owner.out && ['opportunity','doodad','charity','baby','downsized','rest','business','dream','ftEvent'].includes(pending.type)){
    return null;
  }
  if(owner && owner.out && pending.type === 'deficit' && !pending.debtId){
    return null;
  }
  return pending;
}

/* 灾害资产类别匹配与共有产权约束求解（单源真值：供清待办、选项生成与实际提交共用） */
function matchDisasterAsset(kind, item, card){
  if(!card || card.kind !== 'disaster' || !item) return false;
  const target = card.target || '';
  const nm = item.nm || '';
  if(kind === 'lands'){
    return /土地|地块|用地/.test(target);
  }
  if(kind !== 'realEstate') return false;
  if(/土地|地块|用地/.test(target)) return isLandRealEstate(item);
  if(/公寓/.test(target)) return item.tier === 'apt' || /公寓/.test(nm);
  if(/住宅/.test(target)) return item.tier === 'res' || item.opProfile === 'residential' || /住宅|学区房|老破小|法拍房/.test(nm);
  return nm.indexOf(target) >= 0 || target.indexOf(nm) >= 0;
}
function popcount(n){ let c = 0; while(n){ n &= n - 1; c++; } return c; }
function disasterPlan(g, card, impact){
  const empty = { active:false, entities:[], entityByKey:{}, allowedEntityIds:new Set(), blockedReasons:{}, blockedInfo:{}, pendingPids:[], autoExemptPids:[], unresolvedPids:[], bestCover:0 };
  if(!g || !card || card.kind !== 'disaster') return empty;
  const dis = (impact && impact.disaster) || {};
  const resolved = dis.resolved || {};
  const exemptions = dis.exemptions || {};
  const destroyedSet = new Set(dis.destroyedProperties || []);
  const activePlayers = g.players.filter(p=>p && !p.out && !p.finished);
  const entityMap = new Map();

  activePlayers.forEach(p=>{
    (p.assets.realEstate || []).forEach((re, ix)=>{
      if(!matchDisasterAsset('realEstate', re, card)) return;
      if(re.propertyId && destroyedSet.has(re.propertyId)) return;
      const key = re.propertyId ? ('prop:' + re.propertyId) : ('re:' + p.id + ':' + (re.holdingId || ix));
      let ent = entityMap.get(key);
      if(!ent){
        ent = { key, kind:'disaster', propertyId:re.propertyId || null, label:assetName(re), owners:new Set(), items:[] };
        entityMap.set(key, ent);
      }
      ent.owners.add(p.id);
      ent.items.push({ pid:p.id, pname:p.name, assetId:re.holdingId || null, ix, item:re });
    });
    (p.assets.lands || []).forEach((l, ix)=>{
      if(!matchDisasterAsset('lands', l, card)) return;
      const key = 'land:' + p.id + ':' + (l.holdingId || ix);
      entityMap.set(key, {
        key, kind:'land-disaster', propertyId:null, label:l.nm,
        owners:new Set([p.id]),
        items:[{ pid:p.id, pname:p.name, assetId:l.holdingId || null, ix, item:l }]
      });
    });
  });

  const entities = [...entityMap.values()];
  const entityByKey = Object.fromEntries(entities.map(e=>[e.key, e]));
  const unresolvedPids = [];
  activePlayers.forEach(p=>{
    if(resolved[p.id] || exemptions[p.id]) return;
    if(entities.some(e=>e.owners.has(p.id))) unresolvedPids.push(p.id);
  });

  const legalEntities = entities.filter(e=>{
    for(const pid of e.owners){
      if(resolved[pid]) return false;
    }
    return true;
  });

  const idxOf = new Map(unresolvedPids.map((pid, i)=>[pid, i]));
  const legalWithMask = legalEntities.map(e=>{
    let mask = 0;
    e.owners.forEach(pid=>{ if(idxOf.has(pid)) mask |= (1 << idxOf.get(pid)); });
    return { ent:e, mask };
  }).filter(x=>x.mask > 0);

  const memo = new Map();
  function solveMax(remMask){
    if(remMask === 0) return 0;
    if(memo.has(remMask)) return memo.get(remMask);
    let best = 0;
    for(const x of legalWithMask){
      if((remMask & x.mask) === x.mask){
        const val = popcount(x.mask) + solveMax(remMask ^ x.mask);
        if(val > best) best = val;
      }
    }
    memo.set(remMask, best);
    return best;
  }

  const fullMask = unresolvedPids.length ? ((1 << unresolvedPids.length) - 1) : 0;
  const bestCover = solveMax(fullMask);
  const allowedEntityIds = new Set();
  const blockedReasons = {};
  const blockedInfo = {};

  entities.forEach(e=>{
    const hitResolved = [...e.owners].filter(pid=>resolved[pid]);
    if(hitResolved.length){
      const names = hitResolved.map(pid=>g.players[pid] ? g.players[pid].name : '').filter(Boolean).join('、');
      const reason = `该房产共有人（${names}）本轮已承受过灾害损失，不能再次受损。`;
      blockedReasons[e.key] = reason;
      blockedInfo[e.key] = { key:e.key, label:e.label, owners:[...e.owners], strandedPids:[], reason };
      return;
    }
    const found = legalWithMask.find(x=>x.ent.key === e.key);
    if(!found) return;
    const after = popcount(found.mask) + solveMax(fullMask ^ found.mask);
    if(after === bestCover){
      allowedEntityIds.add(e.key);
    } else {
      const strandedPids = unresolvedPids.filter(pid=>{
        const bit = 1 << idxOf.get(pid);
        if(found.mask & bit) return false;
        const rem = fullMask ^ found.mask;
        return !legalWithMask.some(y=>(y.mask & bit) && (rem & y.mask) === y.mask);
      });
      const stranded = strandedPids.map(pid=>g.players[pid] ? g.players[pid].name : '').filter(Boolean);
      const reason = stranded.length
        ? `若先损毁「${e.label}」，将导致共有人 ${stranded.join('、')} 失去合法选择（会迫使同一人重复受损），请先选择共有受灾房产。`
        : `若先损毁「${e.label}」，将减少本轮可合法覆盖的受灾人数，请改选满足全体约束的房产。`;
      blockedReasons[e.key] = reason;
      blockedInfo[e.key] = { key:e.key, label:e.label, owners:[...e.owners], strandedPids, reason };
    }
  });

  const autoExemptPids = unresolvedPids.filter(pid=>{
    const bit = 1 << idxOf.get(pid);
    return !legalWithMask.some(x=>(x.mask & bit) !== 0);
  });
  const pendingPids = bestCover > 0 ? unresolvedPids.filter(pid=>!autoExemptPids.includes(pid)) : [];
  return { active:true, entities, entityByKey, allowedEntityIds, blockedReasons, blockedInfo, pendingPids, autoExemptPids, unresolvedPids, bestCover };
}
function marketRequiresImpact(g, card){
  if(!card) return false;
  return card.kind === 'stock' || card.kind === 'rentDelta' || card.kind === 'disaster';
}
function isMarketImpactApplied(g, pending, card){
  const c = card || (pending && (pending.type === 'market' ? pending.card : (pending.type === 'opportunity202' ? pending.market : null)));
  if(!pending || !pending.impact || typeof pending.impact !== 'object') return false;
  if(pending.impact.applied === true) return true;
  if(pending.impact.applied === false) return false;
  /* 兼容旧存档（无 applied 标记）：区分已结算与未结算空壳 */
  if(!c) return false;
  const imp = pending.impact;
  if(c.kind === 'stock'){
    const sym = canonicalSymbol(c.symbol);
    const hasOpenShorts = (g && Array.isArray(g.players)) && g.players.some(pl=>pl && !pl.out && !pl.finished && (pl.shorts || []).some(s=>canonicalSymbol(s.symbol) === sym));
    if(hasOpenShorts) return false;
    return !!(pending.quoteRecorded || (imp.forced && imp.forced.length) || (imp.shortfalls && imp.shortfalls.length));
  }
  if(c.kind === 'rentDelta'){
    return !!(typeof imp.note === 'string' && imp.note.trim().length > 0);
  }
  if(c.kind === 'disaster'){
    return !!(pending.quoteRecorded || (imp.disaster && (Object.keys(imp.disaster.resolved || {}).length || (imp.disaster.destroyedProperties && imp.disaster.destroyedProperties.length))) || (imp.options && imp.options.length));
  }
  return !!(pending.quoteRecorded || Object.keys(imp.used || {}).length || (imp.options && imp.options.length));
}
function hasUnappliedMarket(g, pending){
  if(!g || g.over) return false;
  const P = pending || g.pending;
  if(!P) return false;
  if(P.type === 'market' && P.card && !P._completed){
    return marketRequiresImpact(g, P.card) && !isMarketImpactApplied(g, P, P.card);
  }
  if(P.type === 'opportunity202' && P.market && !(P.flow && P.flow.marketDone)){
    return marketRequiresImpact(g, P.market) && !isMarketImpactApplied(g, P, P.market);
  }
  return false;
}
function hasUnresolvedDisaster(g, pending){
  if(!g || g.over) return false;
  const P = pending || g.pending;
  if(!P) return false;
  const card = P.type === 'market' ? P.card
             : (P.type === 'opportunity202' && !(P.flow && P.flow.marketDone) ? P.market : null);
  if(!card || card.kind !== 'disaster') return false;
  return disasterPlan(g, card, P.impact).pendingPids.length > 0;
}

function resolveCashDebt(g, debtId){
  if(!g) return null;
  g.pendingDebts = pendingDebts(g).filter(d=>d && d.id !== debtId && d.amount > 0 && g.players[d.pid] && !g.players[d.pid].out);
  const prevReturn = (g.pending && g.pending.debtId === debtId) ? (g.pending.returnPending || null) : null;
  if(g.pending && g.pending.debtId === debtId){
    g.pending = sanitizePendingForOutPlayer(g, prevReturn);
  } else if(g.pending){
    g.pending = sanitizePendingForOutPlayer(g, g.pending);
  }
  if(g.over){ g.pending = null; g.pendingDebts = []; return null; }
  if(hasPendingDebts(g)) return activatePendingDebt(g);
  checkLastStanding(g);
  if(g.over){ g.pending = null; g.pendingDebts = []; return null; }
  return g.pending;
}
/* 兼容已保存负现金的未结束对局：转为待处理缺口，不重复强平、不免债、不放行。 */
function migrateNegativeCash(g){
  if(!g || g.over) return g;
  g.players.forEach(p=>{
    if(!p || p.out || p.cash >= 0) return;
    const owe = Math.round(-p.cash);
    p.cash = 0;
    queueCashDebt(g, {
      pid: p.id, amount: owe, totalLoss: owe, cashUsed: 0,
      reason: '历史对局遗留负现金缺口', title: '待处理资金缺口', source: 'legacy-negative-cash'
    });
    log(g, `${p.name} 的未结束存档存在负现金 ${money(-owe)}，已转为待处理资金缺口（未重复强平，须先筹资、变卖或破产清算后再继续）`, 'bad', p.name, {pid:p.id,scope:'private'});
  });
  if(hasPendingDebts(g)) activatePendingDebt(g);
  return g;
}
function actionBlockReason(g, p, action){
  if(!g || g.over) return '本局已结束，当前为只读状态，不能再执行交易或修改账本。';
  if(!p || p.out) return '该玩家已出局，不能执行此操作。';
  const isDebtFix = ['loan','liquidate','payDeficit','bankrupt'].includes(action);
  const hasOwnDebt = !!(pendingDebtFor(g, p.id) || (g.pending && g.pending.p === p.id && ['deficit','doodad','ftEvent'].includes(g.pending.type)));
  if(hasPendingDebts(g)){
    if(!isDebtFix) return '存在未处理的资金缺口，请先完成补款、变卖或破产清算后再继续。';
    if(!pendingDebtFor(g, p.id)) return '请先处理待补款玩家的资金缺口。';
  }
  if(p.finished){
    if(!isDebtFix || !hasOwnDebt) return '该玩家已完成终龄人生结算，不能再执行此操作。';
  }
  if(lifeComplete(g, p)){
    if(!isDebtFix || !hasOwnDebt) return '已到达终龄，请结束回合完成人生结算（不能再借还、交易或出圈）。';
  }
  if(isPaused(p)){
    if(action === 'surrender') return '';
    if(!isDebtFix || !hasOwnDebt) return '处于暂停 / 休养状态，不能进行借还、自愿交易或行动。';
  }
  return '';
}

function setPending(g, obj){
  if(!g || !obj) return null;
  obj.p = g.cur;
  if(!obj.pendingId) obj.pendingId = allocatePendingId(g);
  pendingSessions.set(obj, sessionToken(g));
  g.pending = obj;
  return g.pending;
}
function clearPending(g){
  if(!g) return true;
  if(g.over){ g.pending = null; return true; }
  /* 任何未结束对局绝不允许携带负现金、未处理强平缺口或未选择必选灾害进入下一环节。 */
  g.players.forEach(pl=>{
    if(pl && !pl.out && pl.cash < 0){
      const owe = Math.round(-pl.cash);
      pl.cash = 0;
      queueCashDebt(g, { pid:pl.id, amount:owe, totalLoss:owe, cashUsed:0,
        reason:'现金不足缺口', title:'资金缺口补款', source:'negative-cash' });
    }
  });
  if(hasPendingDebts(g)){
    activatePendingDebt(g);
    return false;
  }
  if(hasUnappliedMarket(g, g.pending)){
    return false;
  }
  if(hasUnresolvedDisaster(g, g.pending)){
    return false;
  }
  g.pending = g.pending && g.pending.type==='ftEvent' && g.pending._consumed
    ? sanitizePendingForOutPlayer(g,g.pending) : null;
  return true;
}

/* ------------------------------ 抽卡 ------------------------------ */
function drawDeal(g, deckName){
  const n = deckName || (g.rule==='202' ? 'capgain' : 'small');
  const deck = g.decks[n];
  const card = drawCard(deck, ()=>log(g,'投资卡用完，重新洗牌','sys'));
  if(card) deck.disc.push(card);   /* 抽过的卡进入弃牌堆，牌堆抽空后重新洗入 */
  const cloned = Object.freeze(Object.assign({ deck:n }, card || {}));
  return priceDeal(g, cloned);
}
function drawMarket(g){
  const deck = g.decks.market;
  if(deck.draw.length === 0){
    deck.draw = shuffle(deck.disc,g.rng);
    deck.disc = [];
    if(g.rule==='202'){ g.marketDrawn = 0; log(g,`202 行情卡已抽满，重新洗牌 ${deck.draw.length} 张`,'sys'); }
  }
  const card = deck.draw.pop();
  deck.disc.push(card);
  g.marketDrawn++;
  /* 202：抽满 25 张后重新洗牌（不保证所有行情卡都出现） */
  if(g.rule==='202' && g.marketDrawn >= 25 && deck.draw.length>0){
    deck.draw = shuffle(deck.draw.concat(deck.disc),g.rng); deck.disc=[]; g.marketDrawn = 0;
    log(g, '202 规则：行情卡抽满 25 张，重新洗牌','sys');
  }
  return card;
}

/* ------------------------------ 结束回合 ------------------------------ */
function endTurn(g){
  if(g.over || g.pending || hasPendingDebts(g)) return null;
  if(g.players.some(pl=>pl && !pl.out && pl.cash < 0)){
    migrateNegativeCash(g);
    return null;
  }
  recordCashflowChanges(g,'本回合操作');
  const p = current(g);
  if(p.charityTurns > 0){
    p.charityTurns--;
    if(p.charityTurns===0) log(g, `${p.name} 的慈善加成结束`, 'info', p.name);
  }
  p.turnsPlayed++;
  p.diceChoice = 1;
  g.turnNo++;
  expireOptions(g);
  g.lastCrisis = lifeComplete(g, p) ? null : tickEnergy(g, p);          /* 自然恢复 − 持有维护；归零则触发健康危机 */
  if(!lifeComplete(g, p)) checkBankruptcy(g, p);
  if(g.over) return null;
  if(!p.out && lifeComplete(g, p)){
    if(!p.finished){
      p.finished = true;
      p.finishRound = g.round;
      recordFinalRank(g, p, 'age-settlement');
      milestone(g, p, `${p.age} 岁完成人生结算（终龄排名净资产 ${money(p.finalRankNetWorth)}），等待其他玩家结束`, 'info');
      trackRound(g);
    }
  }
  nextPlayer(g);
  recordCashflowChanges(g,'回合结束：精力恢复、维护与康复进度');
  return current(g);
}

/* ------------------------------ 现金不变式 ------------------------------ */
/* 规则：现金永不为负。付不出的部分必须先通过「向银行贷款」或「变卖资产」补足，
   两条路都走不通时，只能宣告破产退出游戏 —— 与真实社会的处理方式一致。
   旧版允许现金先变负、回合结束时按【账面原价】自动变现补齐，既不真实玩家也无感。 */
const SELL_RATE = 0.8;              /* 主动变卖：账面价 × 80%（急售折价） */
const BANK_RATE = 0.5;              /* 破产清算：银行半价收购 */

function assetLabel(it){
  if(it.symbol) return `${it.symbol} ${it.shares} 股`;
  if(it.qty) return `${it.nm} ×${it.qty}`;
  return it.nm;
}
/* 唯一支付原语：现金不足时不扣款，而是返回差额（绝不产生负数现金） */
function payCash(p, amount){
  const amt = Math.max(0, Math.round(amount || 0));
  if(amt <= p.cash){ p.cash -= amt; return { ok:true, paid:amt, shortfall:0 }; }
  return { ok:false, paid:0, shortfall: amt - p.cash };
}
/* 可主动变卖的资产清单（含急售价）。期权与财务自由圈企业不计入：
   期权本就随时可能作废，财务自由圈企业计入出圈战绩、不便回退。 */
const SELL_KEYS = ['stocks','realEstate','business','savings','funds','lands','collectibles'];
function sellableAssets(p, g){
  return SELL_KEYS.flatMap(key=>(p.assets[key]||[]).map((item,i)=>{
    const book=assetBookOf(key,item), value=g?appraiseAsset(g,key,item).value:book;
    const wholePrice=key==='realEstate'?Math.round(value/Math.max(holdingShare(item),1e-9)*SELL_RATE):0;
    const plan=key==='realEstate'&&g?propertySettlement(g,item,wholePrice):null;
    return {key,i,nm:assetLabel(item),book,value:plan?plan.proceeds:Math.round(value*SELL_RATE),
      plan,wholePrice,assetId:g?holdingId(g,item):null};
  }));
}
function sellValue(p,g){ return sellableAssets(p,g).reduce((s,x)=>s+Math.max(0,x.value),0); }
/* 急售使用参考估值折价，房产仍需偿还对应项目融资；失败不动资产与现金。 */
function liquidate(g,p,key,idx,assetId){
  const blocked = actionBlockReason(g, p, 'liquidate');
  if(blocked) return {ok:false,msg:blocked};
  if(!SELL_KEYS.includes(key)) return {ok:false,msg:'该资产不可变卖。'};
  const list=p.assets[key];
  if(assetId) idx=list.findIndex(item=>item.holdingId===assetId);
  if(!list || !list[idx]) return {ok:false,msg:'资产已不在名下。'};
  const info=sellableAssets(p,g).find(x=>x.key===key && x.i===idx);
  if(info.value<0 && p.cash < -info.value) return {ok:false,msg:`偿还项目融资还需补款 ${money(-info.value)}，现金不足。`};
  if(key==='realEstate') recordPropertySale(g,p,list[idx],info.plan,info.wholePrice,'急售');
  list.splice(idx,1);p.cash+=info.value;
  bump(p,'liquidations');bump(p,'liquidatedValue',info.value);
  const detail=info.plan?`，偿还项目融资 ${money(info.plan.debt)}、费用 ${money(info.plan.fee)}`:'';
  milestone(g,p,`第 ${g.round} 轮急售「${info.nm}」${detail}，净回款 ${money(info.value)}`,'bad');
  log(g,`${p.name} 急售 ${info.nm}，按参考估值 ${Math.round(SELL_RATE*100)}% 成交${detail}，净回款 ${money(info.value)}`,'info',p.name,{pid:p.id,scope:'private'});
  return {ok:true,value:info.value};
}
/* 主动宣告破产：银行半价收购全部可变现资产抵债，玩家退出游戏 */
function declareBankruptcy(g, p){
  if(!g || g.over) return { ok:false, msg:'本局已结束，当前为只读状态。' };
  if(!p || p.out) return { ok:false, msg:'该玩家已经出局。' };
  const hasOwnDebt = !!(pendingDebtFor(g, p.id) || (g.pending && g.pending.p === p.id && ['deficit','doodad','ftEvent'].includes(g.pending.type)));
  if((p.finished || lifeComplete(g, p)) && !hasOwnDebt){
    return { ok:false, msg:'已完成终龄结算且无未偿缺口，不能再宣告破产。' };
  }
  if(hasPendingDebts(g) && !pendingDebtFor(g, p.id)){
    return { ok:false, msg:'请先处理当前待补款玩家的资金缺口。' };
  }
  const debtId = g.pending && g.pending.p === p.id ? g.pending.debtId : null;
  bankLiquidate(g, p);
  p.cash = Math.max(0, p.cash);
  p.out = true;
  p.outReason = '宣告破产';
  bump(p, 'bankrupts');
  p.creditBanUntil = numOr(g.round) + numOrDef((window.CREDIT || {}).banTurns, 10);
  milestone(g, p, `第 ${g.round} 轮现金不足以偿付到期债务，宣告破产（银行半价清算全部可变现资产抵债）`, 'bad');
  log(g, `${p.name} 无力偿付到期债务，宣告破产退出游戏`, 'bad', p.name, {pid:p.id,scope:'public'});
  if(debtId) resolveCashDebt(g, debtId);
  else {
    g.pending = sanitizePendingForOutPlayer(g, g.pending);
    if(hasPendingDebts(g)) activatePendingDebt(g);
    else checkLastStanding(g);
  }
  if(g.over){ g.pending = null; g.pendingDebts = []; }
  return { ok:true };
}

/* 补上「当月入不敷出」的缺口：只能动用现金（贷款 / 变卖由资金不足面板引导） */
function payDeficit(g, p, amount){
  const blocked = actionBlockReason(g, p, 'payDeficit');
  if(blocked) return { ok:false, msg:blocked };
  const r = payCash(p, amount);
  if(!r.ok) return { ok:false, shortfall:r.shortfall };
  bump(p, 'deficitMonths'); bump(p, 'deficitTotal', r.paid);
  log(g, `${p.name} 动用储蓄补上年度收支缺口 ${money(r.paid)}`, 'bad', p.name, {pid:p.id,scope:'private'});
  return { ok:true, paid:r.paid };
}

/* 主动认输：不等破产，玩家自己选择退出本局。
   与破产的区别：主动认输后保留资产与负债，不执行破产清算，不计入有效名次。 */
function surrender(g, p){
  const blocked = actionBlockReason(g, p, 'surrender');
  if(blocked) return { ok:false, msg:blocked };
  if(p.out) return { ok:false, msg:'该玩家已经出局。' };
  p.out = true;
  p.outReason = '主动认输';
  milestone(g, p, `第 ${g.round} 轮主动认输退出本局（保留资产与负债，不执行破产清算，不计入有效名次）`, 'bad');
  log(g, `${p.name} 主动认输，退出本局`, 'bad', p.name, {pid:p.id,scope:'public'});
  g.pending = sanitizePendingForOutPlayer(g, g.pending);
  checkLastStanding(g);
  if(g.over){ g.pending = null; g.pendingDebts = []; }
  return { ok:true };
}

/* ------------------------------ 破产 ------------------------------ */
function liquidatableValue(p,g){
  return SELL_KEYS.reduce((total,key)=>total+(p.assets[key]||[]).reduce((sum,item)=>{
    const value=g?appraiseAsset(g,key,item).value:assetBookOf(key,item);
    if(key==='realEstate'){
      const proceeds=g?propertySettlement(g,item,Math.round(value/Math.max(holdingShare(item),1e-9)*BANK_RATE)).proceeds:value*BANK_RATE-projectDebt(item);
      return sum+Math.max(0,proceeds);
    }
    return sum+value*(['savings','funds'].includes(key)?1:BANK_RATE);
  },0),0);
}
/* 现金为负 → 被迫变现资产偿债（仍不足则进入破产判定） */
function settleNegativeCash(g, p){
  if(p.cash >= 0) return true;
  const pool=['stocks','collectibles','savings','funds','lands'].flatMap(key=>p.assets[key].map(item=>({
    key,item,value:appraiseAsset(g,key,item).value,name:assetLabel(item)
  }))).sort((a,b)=>b.value-a.value);
  for(const entry of pool){
    if(p.cash>=0) break;
    const list=p.assets[entry.key],index=list.indexOf(entry.item);
    if(index<0) continue;
    p.cash+=entry.value;list.splice(index,1);
    log(g,`${p.name} 现金不足，被迫变现 ${entry.name} 换取 ${money(entry.value)}`,'bad',p.name);
  }
  return p.cash >= 0;
}

/* 破产：现金不足以偿付且无资产可变现，或月现金流为负且已无资产可变现 → 退出游戏 */
function checkBankruptcy(g, p){
  if(p.out || p.finished) return false;
  if(p.cash < 0){
    settleNegativeCash(g, p);
    if(p.cash < 0){
      const liqNeg = p.cash + liquidatableValue(p, g);
      if(liqNeg <= 0){
        bankLiquidate(g, p);
        p.out = true;
        p.outReason = '破产';
        bump(p, 'bankrupts');
        p.creditBanUntil = numOr(g.round) + numOrDef((window.CREDIT || {}).banTurns, 10);
        milestone(g, p, `第 ${g.round} 轮现金缺口无法清偿且已无资产可变现，被动破产出局`, 'bad');
        log(g, `${p.name} 现金缺口无法清偿，出售全部资产后仍无力偿付，宣告破产，退出游戏`, 'bad', p.name);
        checkLastStanding(g);
        return true;
      }
      // 仍有高价值资产可处置：转为明确待处理缺口，绝不带着负现金放行
      migrateNegativeCash(g);
      return false;
    }
  }
  /* ★ 两圈各用各的账本：老鼠赛跑看「工资 + 被动 − 支出」，
     财务自由圈看「分红 − 自由圈生活支出 − 仍在还的贷款」。
     用同一个账本会漏判自由圈的破产风险（分红减去支出后可能是负的）。 */
  const f = p.inFT ? ftFinance(p) : finance(p);
  if(f.cashflow >= 0) return false;            /* 现金流为正且现金非负的角色不会破产 */
  const liq = p.cash + liquidatableValue(p,g);
  if(liq > 0) return false;                    /* 仍有资产可变现，玩家可自行扭转 */
  /* 出售所有资产仍无法扭转 → 破产出局 */
  bankLiquidate(g, p);
  p.out = true;
  p.outReason = '破产';
  bump(p, 'bankrupts');
  p.creditBanUntil = numOr(g.round) + numOrDef((window.CREDIT || {}).banTurns, 10);
  milestone(g, p, `第 ${g.round} 轮${p.inFT ? '自由圈 ' : ''}现金流为负（${money(f.cashflow)}）且已无资产可变现，被动破产出局`, 'bad');
  log(g, `${p.name} 月现金流为负且已无偿付能力，出售全部资产后仍无法扭转，宣告破产，退出游戏`, 'bad', p.name);
  checkLastStanding(g);
  return true;
}
function bankLiquidate(g, p){
  let proceeds = 0;
  /* 银行按半价收购全部可变现资产（房产 / 企业 / 土地此前漏掉，会凭空消失且不计价） */
  p.assets.stocks.forEach(s=>{ proceeds += appraiseAsset(g,'stocks',s).value*BANK_RATE; log(g,`银行以半价收购 ${p.name} 的 ${s.symbol} 股票 ${s.shares} 股`, 'bad', p.name, {pid:p.id,scope:'private'}); });
  p.assets.collectibles.forEach(c=>{ proceeds += appraiseAsset(g,'collectibles',c).value*BANK_RATE; });
  p.assets.savings.forEach(c=>{ proceeds += appraiseAsset(g,'savings',c).value; });
  p.assets.funds.forEach(c=>{ proceeds += appraiseAsset(g,'funds',c).value; });
  p.assets.realEstate.forEach(r=>{
    const whole=Math.round(propertyValue(g,r)/Math.max(holdingShare(r),1e-9)*BANK_RATE);
    const plan=propertySettlement(g,r,whole);proceeds+=plan.proceeds;
    recordPropertySale(g,p,r,plan,whole,'破产清算');
    log(g,`银行按参考估值半价清算 ${p.name} 的房产「${r.nm}」，扣除融资 ${money(plan.debt)} 与费用 ${money(plan.fee)} 后净回款 ${money(plan.proceeds)}`,'bad',p.name,{pid:p.id,scope:'private'});
  });
  p.assets.business.forEach(b=>{ proceeds += appraiseAsset(g,'business',b).value*BANK_RATE; log(g,`银行以半价收购 ${p.name} 的企业「${b.nm}」`, 'bad', p.name, {pid:p.id,scope:'private'}); });
  p.assets.lands.forEach(l=>{ proceeds += appraiseAsset(g,'lands',l).value*BANK_RATE; log(g,`银行以半价收购 ${p.name} 的土地「${l.nm}」`, 'bad', p.name, {pid:p.id,scope:'private'}); });
  p.options.forEach(o=>log(g, `${p.name} 的期权作废`, 'bad', p.name, {pid:p.id,scope:'private'}));
  p.assets.stocks=[]; p.assets.collectibles=[]; p.assets.savings=[]; p.assets.funds=[];
  p.assets.realEstate=[]; p.assets.business=[]; p.assets.lands=[]; p.options=[];
  p.shorts=[];
  p.cash += proceeds;
  /* 优先还贷及未结清到期缺口，不足部分银行核销 */
  const pendingDebtSum = pendingDebts(g).filter(d=>d && d.pid === p.id).reduce((s,d)=>s+numOr(d.amount), 0);
  if(Array.isArray(g.pendingDebts)) g.pendingDebts = g.pendingDebts.filter(d=>d && d.pid !== p.id);
  const debt = p.liabs.home+p.liabs.school+p.liabs.car+p.liabs.credit+p.liabs.bank+(p.liabs.other||0)+pendingDebtSum;
  const pay = Math.min(Math.max(0,p.cash), debt);
  const rest = debt - pay + Math.max(0,-p.cash);
  p.cash = Math.max(0,p.cash-pay);
  p.liabs = { home:0, school:0, car:0, credit:0, bank:0, other:0, extraPay:0 };
  if(rest>0) log(g, `${p.name} 债务缺口 ${money(rest)} 由银行核销`, 'sys', p.name);
}

/* ------------------------------ 胜负 ------------------------------ */
function checkLastStanding(g){
  const alive = alivePlayers(g);
  /* 全员破产出局：本局无人获胜，直接结束（否则会在没有存活玩家的情况下无限空转） */
  if(alive.length === 0){
    g.over = true; g.winner = null; g.pending = null; g.pendingDebts = [];
    if(isSolo(g)){
      /* 单人出局 = 这一生没能走下去。结算必须照常产出 ——
         这正是单人模式最需要复盘的一条路径（钱是怎么断的）。 */
      const r = buildSoloResult(g);
      log(g, `🏁 人生提前结束 · 评级 ${r.grade}（${r.label}）—— ${r.reason}`, 'bad', g.players[0].name, {pid:0,scope:'public'});
      return;
    }
    g.winReason = '全部玩家均已破产出局，本局无人获胜';
    log(g, '🏁 全部玩家均已破产出局，本局结束', 'sys', '', {scope:'public'});
    return;
  }
  /* 仍有存活玩家存在未结清欠款（如同时强平）时，绝不能提前判胜。 */
  if(hasPendingDebts(g)) return;
  if(isAgeMode(g) && !g.pending && alive.every(p=>p.finished)){
    isSolo(g) ? endSolo(g) : endByAge(g);
    return;
  }
  if(alive.length === 1 && g.players.length > 1 && g.rule === '202'){
    win(g, alive[0], '通过买断与破产机制成为最后的存活者');
  }
}
function win(g, p, reason, kind){
  if(p.out) return;
  /* 单人模式：达成即记录，但【不结束对局】。
     理由有两层 ——
       ① 单人模式的目标是「完整走完一生」。若买到梦想就收场，玩家会看不到
          财务自由圈的后续人生（企业、更多梦想）以及最关键的退休期；
       ② 这更贴近财富流原意：进入顺流层后赚钱更快，但能否守住仍取决于后续决策。
     于是把「什么时候达成的」记下来，留到 70 岁终龄结算时按达成时间评档。 */
  if(isSolo(g)){
    p.achievements = p.achievements || [];
    if(!p.achievements.some(a=>a.reason === reason)){
      p.achievements.push({ age:ageOf(g, p), round:g.round, reason, kind:kind || 'other' });
    }
    bump(p, 'soloWins');
    milestone(g, p, `第 ${g.round} 轮（${ageOf(g, p)} 岁）达成：${reason}`, 'good');
    log(g, `🎉 ${p.name} 达成「${reason}」——单人模式对局继续，直到 ${g.endAge} 岁终龄结算`, 'good', p.name);
    return;
  }
  g.over = true; g.winner = p.id; g.winReason = reason;
  log(g, `🏆 ${p.name} 获胜：${reason}`, 'good', p.name);
}
function checkWin(g, p, reason){ win(g, p, reason); }

/* ------------------------------ 导出 ------------------------------ */
/* ------------------------------ 社会等级 ------------------------------ */
/* 用两条【真实的轴】定位玩家所处的社会层级，而不是按结局排名 ——
   现实中决定一个人在哪一层的，恰恰就是这两件事：
     ① 你对工资的依赖程度 —— 被动收入 ÷ 出圈门槛（覆盖度）
     ② 你扛得住多久的意外 —— 应急金能撑几个月

   ★ 等级判定放在引擎层，因为它已经不只是「展示指标」：
     意外支出的金额要按等级缩放（消费升级规则），这是真正的**规则输入**。
     若把它留在表现层，引擎就得反过来依赖 UI —— 会破坏「引擎零 DOM 依赖」的约定。
   ★ 被动收入取的口径与出圈进度完全一致（出局玩家用峰值），
     否则会出现「进度显示 38% 却被评成中产」这种自相矛盾的展示。
   ★ 低三层用【应急金】而不是【净资产】做门槛：本作每个人的初始净资产都被房贷
     拖成负数（现金 + 资产 − 剩余本金），拿它当「扛不扛得住」的信号，
     会把所有刚开局的人一律打成最底层。而「能撑几个月」才是真实的抗风险刻度。 */
const LADDER = [
  { lv:0, name:'入不敷出', ico:'🆘', tone:'bad',
    real:'月现金流为负且没有缓冲，或已被迫出局 —— 收入结构本身不成立。' },
  { lv:1, name:'月光无余', ico:'🌙', tone:'bad',
    real:'收支能大致打平，但应急金撑不到 3 个月 —— 收入一旦中断就立刻陷入被动。' },
  { lv:2, name:'温饱有余', ico:'🍚', tone:'warn',
    real:'手里有了应急金，但收入仍几乎全部来自工资，资产端还没真正启动。' },
  { lv:3, name:'小有积累', ico:'🏠', tone:'warn',
    real:'已经有了一批能生息的资产，被动收入开始替一部分支出买单。' },
  { lv:4, name:'稳健中产', ico:'🏙️', tone:'good',
    real:'半数支出已由资产覆盖，抗风险能力明显强于只靠工资的人。' },
  { lv:5, name:'临门一脚', ico:'🚪', tone:'good',
    real:'只差最后一笔，被动收入就足以覆盖全部支出。' },
  { lv:6, name:'财务自由', ico:'🕊️', tone:'good',
    real:'被动收入已经超过全部支出 —— 工作由必答题变成选择题。' },
  { lv:7, name:'人生赢家', ico:'🏆', tone:'good',
    real:'在财务自由之上还完成了自己的梦想，是这一局里唯一走到终点的人。' }
];
/* 峰值口径与复盘里的 peak() 保持一致：走势快照、统计记录、当前值三者取最大；
   出局玩家的「当前值」是清算后的残值，不能当峰值用。 */
function peakCashOf(p){
  const tr = p.track || [];
  const fromTrack = tr.length ? tr.reduce((m, t)=>Math.max(m, numOr(t.cash)), -Infinity) : -Infinity;
  const fromStat = (p.stats && typeof p.stats.peakCash === 'number') ? p.stats.peakCash : -Infinity;
  const v = Math.max(fromTrack, fromStat, p.out ? -Infinity : numOr(p.cash));
  return isFinite(v) ? v : 0;
}
function peakPassiveOf(p){
  const tr = p.track || [];
  const fromTrack = tr.length ? tr.reduce((m, t)=>Math.max(m, numOr(t.passive)), -Infinity) : -Infinity;
  const fromStat = (p.stats && typeof p.stats.peakPassive === 'number') ? p.stats.peakPassive : -Infinity;
  const v = Math.max(fromTrack, fromStat);
  return isFinite(v) ? Math.max(0, v) : 0;
}
function socialClassOf(g, p){
  const f = finance(p);
  const target = Math.max(0, escapeTarget(g, p));
  const passive = p.out ? peakPassiveOf(p) : f.passive;
  const exp = f.totalExpenses;
  const cover = target > 0 ? passive / target : (passive > 0 ? 1 : 0);
  const safety3 = exp * 3;
  const peakCash = peakCashOf(p);
  const safetyProg = safety3 > 0 ? Math.max(0, Math.min(1, peakCash / safety3)) : 0;
  const bankrupt = !!p.out && p.outReason !== '主动认输';
  const isWin = !!g.over && g.winner === p.id;

  /* 自上而下匹配：越高层级的条件越强，第一个命中即为当前层级 */
  let lv;
  if(isWin) lv = 7;
  else if(p.inFT || p.escaped || cover > 1) lv = 6;
  else if(cover >= 0.80) lv = 5;
  else if(cover >= 0.50) lv = 4;
  else if(cover >= 0.25) lv = 3;
  else if(safetyProg >= 1) lv = 2;
  else if(bankrupt) lv = 0;
  else lv = 1;

  return { lv, level:LADDER[lv], nextLv: lv < 7 ? lv + 1 : null,
           passive, target, cover, peakCash, exp, safety3,
           safetyMonths: exp > 0 ? peakCash / exp : 0, safetyProg,
           bankrupt, escaped: !!(p.inFT || p.escaped), win: isWin };
}

/* ------------------------------ 消费升级 ------------------------------ */
/* 消费档次：由社会等级决定的意外支出系数。
   地位越高 → 名下值钱的东西越多 → 同一件「意外」要花的钱越多。
   这是「生活方式膨胀」的直接建模：不是买不起，而是**养不起**。 */
function lifestyleOf(g, p){
  const L = window.LIFESTYLE || { byLevel:[1], why:[], label:'消费档次' };
  const cls = socialClassOf(g, p);
  const mult = numOrDef(L.byLevel[cls.lv], 1);
  return { lv:cls.lv, level:cls.level, mult,
           why:(L.why || [])[cls.lv] || '', label:L.label || '消费档次', cls };
}
/* 意外支出的实际金额 = 卡片标价 × 消费档次系数。
   按卡片敏感度分两档承接：
     scale:'life'  消费升级型（修车 / 换车 / 房屋 / 出游 / 培训）→ 全额承接，系数 1.75 就是 1.75
     scale:'basic' 基础型（税费 / 罚款 / 医疗 / 人情）→ 只承接 basicDamp 的比例
   —— 否则「补缴个税」也会随豪车一起涨价，不合逻辑。 */
function doodadCost(g, p, card){
  const ls = lifestyleOf(g, p);
  const kind = (card && card.scale) === 'basic' ? 'basic' : 'life';
  const damp = kind === 'basic' ? numOrDef((window.LIFESTYLE || {}).basicDamp, 0) : 1;
  const factor = 1 + (ls.mult - 1) * damp;
  const base = Math.max(0, Math.round(numOr(card && card.cost)));
  const extraBase = Math.max(0, Math.round(numOr(card && card.extraPay)));
  const cost = Math.round(base * factor);
  return { base, extraBase, cost, extraPay: Math.round(extraBase * factor),
           mult: ls.mult, factor, kind, damp, lv: ls.lv, levelName: ls.level.name,
           why: ls.why, added: cost - base };
}

window.Engine = {
  PAYDAY_RULE: 'one-year-per-crossing',
  money, moneyK, shuffle, pick, restoreRandom, finance, cashflowTrend, recordCashflowChanges, escapeMargin, empireTarget, escapeTarget, escapeProgress, ftMonthly, netWorth,
  newGame, current, alivePlayers, beginTurn, nextPlayer, endTurn, diceCount, rollDice,
  movePlayer, resolveSpace, paydayNoticeOf, clearPending, setPending, drawDeal, drawMarket, drawCard,
  log, optionActive, expireOptions, checkBankruptcy, settleNegativeCash, checkLastStanding, win, ftMonthlyIncome: ftMonthly,
  canonicalSymbol, symbolInfo, pendingDebts, hasPendingDebts, pendingDebtFor, queueCashDebt, activatePendingDebt, resolveCashDebt, migrateNegativeCash, actionBlockReason,
  isPaused, isLandRealEstate, matchDisasterAsset, disasterPlan, hasUnresolvedDisaster, isMarketImpactApplied, hasUnappliedMarket, sanitizePendingForOutPlayer,
  makeGameId, sessionToken, rotateSessionToken, isPendingFromCurrentSession, isBoundDeal, bindDeal, dealMatchesPending, lockedDealTerms, migratePendingIds, dedupeHoldingIds, splitInt, recordFinalRank, rankNetWorth, rankPlayers, rankPosition, eligibleRankCount,
  RING_LEN, ASSET_KEYS, liquidatableValue, applyPortfolio, deckLeft,
  /* 现金不变式：现金永不为负 */
  SELL_RATE, BANK_RATE, assetLabel, payCash, sellableAssets, sellValue, liquidate, declareBankruptcy,
  /* 年龄 / 轮次 */
  ageOf, yearsLeft, maxYears, maxRounds, lifeComplete, migrateTime, isAgeMode, isSolo, modeLabel, endByAge,
  /* 单人模式：人生阶段（叙事层）与退休结算 */
  soloStageOf, soloStage, checkSoloStage, soloOutcome, soloGrade, buildSoloResult, endSolo,
  /* 圈层：状态属于玩家自身，g.phase 仅为镜像 */
  phaseOf, syncPhase,
  /* 暂停回合：回合仍属于该玩家，只是本回合不能行动 */
  markTurnPause,
  /* 复盘数据采集 */
  surrender, initTrack, bump, milestone, trackRound, STAT_KEYS,
  /* 贷款计划：等额本息 + 全类型提前还款 */
  LOAN_KEYS, loanType, loanDue, loanInfo, ensureLoans, amortize, prepay, prepayPlan, periodsOf, dueOf,
  /* 时间口径：发薪日推进一年；一个结算年 = monthsPerPayday() 个月（见 window.TIME） */
  monthsPerPayday, monthsPerYear, toYears, toYearsFloor, annual,
  /* 人生阶段：收入 / 支出 / 赡养 / 医疗，全部由年龄推导 */
  ensureFamily, familySummary, addChild, settleFamilyYear,
  curveAt, salaryStageOf, lifeStageOf, refreshLife, refreshAllLife, refreshAllEnergy,
  /* 精力：上限与恢复随年龄衰减，持有资产持续消耗，归零触发健康危机 */
  operationProfile, stampOperation, managementFee, assetCashflow, operatingSummary,
  energyMax, energyRecover, energyUpkeep, spendEnergy, tickEnergy, healthCrisis,
  /* 失业求职期 / 公益捐赠税前扣除 / 银翅膀 */
  isJobless, startJobless, settleAtBreak, jobHunt, donationRefund, useWing,
  /* 生活基线 / 自由圈账本 / 信用额度 */
  lifeBaseHousing, livingBudget, ftExpenseOf, ftFinance, collateralValue, creditGradeOf, creditProfile, loanFillPlan, playerResultSummary, settleCashflow, settlementPlan,
  /* 突变点与终局结算 */
  retireBreakOf, finalSettle,
  /* 资产估值：市场周期 + 行情冲击 + 折旧 */
  ASSET_KINDS, marketShockOf, marketCycleOf, marketIndex, bumpMarket,
  assetBookOf, appraiseAsset, appraiseAll, stampAsset,
  assetMarket, assetName, quoteOf, stockPrice, recordQuote, holdingId, projectDebt, holdingShare, registerProperty, applyPropertyRent, valuedNetWorth,
  propertyValue, propertySettlement, recordPropertySale, listingPlan, propertyListings, migrateAssets, priceDeal,
  /* 多头借贷识别 */
  multiBorrowingOf,
  /* 入不敷出：月现金流为负时的统一处理入口 */
  payDeficit,
  /* 社会等级 / 消费升级：等级是意外支出金额的规则输入 */
  LADDER, peakCashOf, peakPassiveOf, socialClassOf, lifestyleOf, doodadCost
};
})();
