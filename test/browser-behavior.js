/* 浏览器行为验证探针（含年度结算与存档恢复：精力/拦阻/失业求职/入不敷出/休假/银翅膀/节税/健康危机/年龄曲线）
   运行方式见 test/README.md。它由外层脚本包进 index.html 的副本里，
   结果写入 <pre id="DIAG">，再从 --dump-dom 里抽取。 */
/* 人生模拟机制的行为验证：精力消耗 / 失业求职 / 入不敷出 / 休假 / 银翅膀 / 健康危机 */
var OUT = [], STEPS = [], i = 0, guard = 0;
function q(s){ return document.querySelector(s); }
function qs(s){ return [].slice.call(document.querySelectorAll(s)); }
function title(){ return (document.querySelector('#modal .modal__head h3') || {}).textContent || ''; }
function mb(txt){
  return [].slice.call(document.querySelectorAll('#modal .modal__foot button'))
    .filter(function(b){ return b.textContent.indexOf(txt) >= 0; })[0];
}
function anyBtn(txt){
  return [].slice.call(document.querySelectorAll('#modal button'))
    .filter(function(b){ return b.textContent.indexOf(txt) >= 0; })[0];
}
function ok(c, t){ OUT.push((c ? '   ✅ ' : '   ❌ ') + t); }
function step(desc, wait, fn){ STEPS.push({ desc:desc, w:wait, fn:fn }); }
function fresh(over){
  window.UI.setTheme('dark');
  window.startGame({rule:'101', mode:'age', count:2, names:['甲','乙'], showAll:true});
  var g = window.Game.g, p = g.players[0];
  p.cash = 2000000;
  if(over) Object.keys(over).forEach(function(k){ p[k] = over[k]; });
  window.UiGame.renderAll();
  return { g:g, p:p, E:window.Engine };
}
function newRound(g, p){ window.UiGame.resetBoardView(g); window.UiGame.renderAll(); }

window.addEventListener('error', function(e){
  OUT.push('   ❌ 未捕获异常：' + e.message + ' @' + String(e.filename||'').split('/').pop() + ':' + e.lineno);
});

window.addEventListener('load', function(){
  var C = {};

  /* ============ A. 考察与买入的精力消耗 ============ */
  step('准备 A', function(){ return true; }, function(){
    C.a = fresh(); C.g = C.a.g; C.p = C.a.p; C.E = C.a.E;
    OUT.push('=== A. 考察与买入消耗精力 ===');
    C.e0 = C.p.energy;
    C.dCost = window.ENERGY.dealCost.small;
    C.bCost = null;                          /* 买入成本要按卡片实际类型取，见下一步 */
    C.r = window.Act.chooseDeck(C.g, 'small');
    ok(C.r.ok, '精力充足 → 考察成功（扣 ' + C.dCost + ' 点）');
    ok(C.p.energy === C.e0 - C.dCost, '精力 ' + C.e0 + ' → ' + C.p.energy + '（−' + C.dCost + '）');
    C.card = C.r.card;                     /* chooseDeck 把卡放在返回值里（g.pending 可能为空） */
    ok(!!C.card, '已抽到投资卡：' + (C.card && (C.card.nm || C.card.symbol)));
  });
  step('A 买入', function(){ return !!C.card; }, function(){
    C.e1 = C.p.energy;
    C.bCost = window.Act.dealEnergy(C.card);   /* 与界面显示共用同一份映射 */
    var r = window.Act.buyDeal(C.g, C.card, { qty: (C.card.min||1) });
    ok(r.ok, '买入成功：' + (r.ok ? '' : r.msg));
    if(r.ok) ok(C.p.energy === C.e1 - C.bCost,
      '买入（' + C.card.kind + '）再扣 ' + C.bCost + ' 点：' + C.e1 + ' → ' + C.p.energy);
  });

  /* ============ B. 精力不足被拦下 ============ */
  step('准备 B', function(){ return true; }, function(){
    C.b = fresh(); C.g2 = C.b.g; C.p2 = C.b.p;
    OUT.push(''); OUT.push('=== B. 精力不足时明确拦下 ===');
    C.p2.energy = 1;
    var r = window.Act.chooseDeck(C.g2, 'small');
    ok(!r.ok, '考察被拒绝');
    ok(/精力不足/.test(r.msg || ''), '错误信息可执行：' + String(r.msg || '').slice(0, 60) + '…');
    ok(C.p2.energy === 1, '精力未被扣减（不是静默失败）');
    var r2 = window.Act.buyDeal(C.g2, { kind:'savings', nm:'测试存单', cost:1000, interest:10, dp:1000 }, { qty:1 });
    ok(!r2.ok || C.p2.energy >= window.ENERGY.buyCost.savings, '精力不足时买入同样被拦：' + String(r2.msg || '已放行').slice(0, 40));
  });

  /* ============ C. 失业 → 求职期 ============ */
  step('准备 C', function(){ return true; }, function(){
    C.c = fresh(); C.g3 = C.c.g; C.p3 = C.c.p;
    OUT.push(''); OUT.push('=== C. 失业 → 求职期（工资归零）===');
    C.salBefore = C.p3.salary;
    C.p3.energy = 100;
    var f0 = window.Engine.finance(C.p3);
    C.cfBefore = f0.cashflow;
    var r = window.Act.doDownsized(C.g3, f0.totalExpenses);
    ok(r.ok, '失业事件执行成功');
    ok(r.severance > 0, '领取离职补偿 +' + r.severance + '（不是支付一笔钱）');
    ok(C.p3.salary === 0, '工资归零：' + C.salBefore + ' → ' + C.p3.salary);
    ok(C.p3.joblessNeed > 0, '进入求职期，需要 ' + C.p3.joblessNeed + ' 个回合');
    var f1 = window.Engine.finance(C.p3);
    ok(f1.cashflow < C.cfBefore, '月现金流因失业而恶化：' + C.cfBefore + ' → ' + f1.cashflow);
    ok(window.Engine.isJobless(C.p3) === true, 'isJobless 判定正确');
    window.UiGame.updateActions();
    ok(!document.getElementById('btnJobHunt').hidden, '操作区出现「投递简历 · 求职」按钮');
  });
  step('C 求职', function(){ return !document.getElementById('btnJobHunt').hidden; }, function(){
    var before = C.p3.energy;
    document.getElementById('btnJobHunt').click();
    OUT.push('   · 求职后进度 ' + C.p3.joblessProgress + '/' + C.p3.joblessNeed + '，精力 ' + before + ' → ' + C.p3.energy);
    ok(C.p3.energy === before - window.UNEMPLOYMENT.huntEnergy, '求职消耗 ' + window.UNEMPLOYMENT.huntEnergy + ' 点精力');
  });
  step('C 求职耗尽', function(){ return true; }, function(){
    C.p3.energy = 100;
    var n = 0;
    while(window.Engine.isJobless(C.p3) && n < 10){ window.Act.huntJob(C.g3); C.p3.energy = 100; n++; }
    ok(!window.Engine.isJobless(C.p3), '投递 ' + n + ' 次后重新就业');
    ok(C.p3.salary > 0, '工资恢复为 ' + C.p3.salary);
    ok(C.p3.salary === Math.round(C.p3.baseSalary * C.p3.salaryMult), '恢复后的工资 = 基础工资 × 当前年龄系数');
    C.p3.energy = 3;
    window.Engine.startJobless(C.g3, C.p3, 0);
    var r = window.Act.huntJob(C.g3);
    ok(!r.ok && /精力不足/.test(r.msg), '精力不足时无法求职：' + String(r.msg||'').slice(0, 32) + '…');
  });

  /* ============ D. 入不敷出 ============ */
  step('准备 D', function(){ return true; }, function(){
    C.d = fresh(); C.g4 = C.d.g; C.p4 = C.d.p;
    OUT.push(''); OUT.push('=== D. 入不敷出（月现金流为负）===');
    C.p4.liabs.bank = 3000000;                     /* 月息 3 万 → 现金流必为负 */
    C.p4.pos = 0;                                  /* 从起点出发，掷 2 点会经过发薪日 */
    window.Game.rolled = false;
    window.UiGame.renderAll();
    var f = window.Engine.finance(C.p4);
    ok(f.cashflow < 0, '月现金流已为负：' + f.cashflow);
    C.cash0 = C.p4.cash;
    var res = window.Engine.movePlayer(C.g4, C.p4, 2);
    ok(res.deficit > 0, '经过发薪日产生缺口 ' + res.deficit + '（而不是把现金扣成负数）');
    ok(C.p4.cash === C.cash0, '现金未被扣减，不变式保持');
    window.Engine.resolveSpace(C.g4, C.p4, res);
    window.UiGame.renderAll();
    window.UiPending.showPending();
  });
  step('D 缺口弹层', function(){ return title().indexOf('入不敷出') >= 0; }, function(){
    OUT.push('   · 弹层：「' + title() + '」');
    ok(!!mb('动用储蓄补上'), '提供「动用储蓄补上」按钮');
    var cash = C.p4.cash;
    mb('动用储蓄补上').click();
    OUT.push('   · 支付后现金 ' + cash + ' → ' + C.p4.cash);
  });
  step('D 结算后', function(){ return title() !== '入不敷出'; }, function(){
    ok(C.p4.cash < C.cash0, '缺口已从现金中扣除');
    ok(!C.p4.pending || C.p4.pending.type !== 'deficit', '缺口状态已清除并回到落格事件');
    OUT.push('   · 回到落格事件：「' + title() + '」');
    window.UI.closeModal();
    C.g4.pending = null;
    window.UiGame.renderAll();
  });

  /* ============ E. 休假 ============ */
  step('准备 E', function(){ return true; }, function(){
    C.e = fresh(); C.g5 = C.e.g; C.p5 = C.e.p;
    OUT.push(''); OUT.push('=== E. 起点休假 ===');
    C.p5.energy = 20;
    C.p5.pos = 0;
    var cost = Math.round(window.Engine.finance(C.p5).totalExpenses * window.ENERGY.vacationCostMult);
    C.vacCost = cost;
    C.cash1 = C.p5.cash;
    window.Engine.resolveSpace(C.g5, C.p5, { space: window.RAT_RACE[0], path:[], collected:0, deficit:0 });
    window.UiGame.renderAll();
    window.UiPending.showPending();
  });
  step('E 休假弹层', function(){ return title().indexOf('起点') >= 0; }, function(){
    ok(!!mb('休假'), '提供「休假」按钮');
    var r = window.Act.vacation(C.g5);
    ok(r.ok, '休假执行成功，花费 ' + r.cost + '，精力 +' + r.gain);
    ok(C.p5.cash === C.cash1 - C.vacCost, '现金扣减 ' + C.vacCost + '：' + C.cash1 + ' → ' + C.p5.cash);
    ok(C.p5.energy === 20 + window.ENERGY.vacationEnergy, '精力 20 → ' + C.p5.energy);
    window.UI.closeModal(); C.g5.pending = null; window.UiGame.renderAll();
  });

  /* ============ F. 银翅膀 ============ */
  step('准备 F', function(){ return true; }, function(){
    C.f = fresh(); C.g6 = C.f.g; C.p6 = C.f.p;
    OUT.push(''); OUT.push('=== F. 银翅膀（掷 2 粒骰子）===');
    C.p6.energy = 100;
    var r = window.Act.doCharity(C.g6, true);
    ok(r.ok, '公益捐赠成功：捐赠 ' + r.amount + '，节税 ' + r.refund + '，银翅膀 ×' + r.wings);
    ok(r.refund > 0, '税前扣除产生节税 ' + r.refund + '（国内捐赠可税前扣除）');
    ok(C.p6.wings === 1, '获得银翅膀 ×' + C.p6.wings);
    ok(window.Engine.diceCount(C.g6, C.p6) === 1, '默认仍是 1 粒骰子');
    C.p6.diceChoice = window.WINGS.dice;
    ok(window.Engine.diceCount(C.g6, C.p6) === 2, '选择后变成 2 粒骰子');
    window.UiGame.updateActions();
    ok(!document.getElementById('btnDiceChoice').hidden, '操作区出现银翅膀切换按钮：' + document.getElementById('btnDiceChoice').textContent);
    ok(window.Engine.useWing(C.p6) === true && C.p6.wings === 0, '掷出后消耗银翅膀');
    ok(window.Engine.diceCount(C.g6, C.p6) === 1, '用尽后回落为 1 粒');

    /* 单人模式同源验证：银翅膀骰数读同一个 WINGS.dice，不因模式而异 */
    window.startGame({rule:'101', mode:'solo', count:1, names:['单人测'], showAll:true});
    var gs = window.Game.g, ps = gs.players[0];
    ps.cash = 2000000;
    var rs = window.Act.doCharity(gs, true);
    ok(rs.ok && ps.wings === 1, '单人模式捐赠同样获得银翅膀 ×' + ps.wings);
    ps.diceChoice = window.WINGS.dice;
    var ns = window.Engine.diceCount(gs, ps);
    ok(ns === 2, '单人模式选择银翅膀后掷 ' + ns + ' 粒（应为 2，与多人同源）');
    var dsc = window.Engine.rollDice(gs, ns);
    ok(dsc.length === 2, '单人模式实际掷出 ' + dsc.length + ' 粒骰子：[' + dsc.join(', ') + ']');
  });

  /* ============ G. 健康危机 ============ */
  step('准备 G', function(){ return true; }, function(){
    C.h = fresh(); C.g7 = C.h.g; C.p7 = C.h.p;
    OUT.push(''); OUT.push('=== G. 健康危机（精力归零）===');
    /* 精力归零的真实路径：名下资产的维护消耗超过了每回合恢复能力 */
    for(var k = 0; k < 10; k++) C.p7.assets.realEstate.push({ nm:'房产' + k, dp:5000, cost:65000, cf:100, rent:400 });
    C.p7.energy = 0;
    OUT.push('   · 过度扩张：维护 ' + window.Engine.energyUpkeep(C.p7) + '/回合 > 恢复 ' + window.Engine.energyRecover(C.g7, C.p7) + '/回合');
    C.g7.lastCrisis = window.Engine.tickEnergy(C.g7, C.p7);
    ok(!!C.g7.lastCrisis, '精力归零 → 触发健康危机');
    window.UiGame.renderAll();
    ok(window.UiGame.crisisNotice(C.g7), '健康危机提示卡弹出');
    ok(title().indexOf('健康危机') >= 0, '提示卡标题：' + title());
    C.medi = C.p7.medicalExp;
    ok(C.medi > 0, '新增每月医疗支出 ' + C.medi);
    ok(C.p7.skipTurns === 2, '强制休养 ' + C.p7.skipTurns + ' 个回合');
    window.UI.closeModal();
    ok(C.p7.medicalExp > 0, '医疗支出已进入财务报表');
    var finHtml = document.getElementById('paneFinance').innerHTML;
    ok(finHtml.indexOf('医疗') >= 0, '财务面板显示医疗支出');
    ok(document.getElementById('paneSettings').innerHTML.indexOf('医疗支出') >= 0, '设置面板显示医疗支出');
  });

  /* ============ H. 精力回复与上限随年龄 ============ */
  step('准备 H', function(){ return true; }, function(){
    C.i = fresh(); C.g8 = C.i.g; C.p8 = C.i.p;
    OUT.push(''); OUT.push('=== H. 年龄推进 → 收入与精力上限变化 ===');
    var caps = [], sals = [];
    [20, 30, 40, 50, 60].forEach(function(age){
      C.p8.age = age;
      window.Engine.refreshAllLife(C.g8);
      caps.push(window.Engine.energyMax(C.g8, C.p8));
      sals.push(C.p8.salary);
    });
    OUT.push('   · 精力上限 20→60 岁：' + caps.join(' → '));
    OUT.push('   · 工资 20→60 岁：' + sals.join(' → '));
    ok(caps[0] > caps[4], '精力上限随年龄衰减');
    ok(sals[2] > sals[4], '收入在巅峰期后回落（' + sals[2] + ' → ' + sals[4] + '）');
    ok(sals[0] < sals[1], '起步期收入低于成长期（' + sals[0] + ' → ' + sals[1] + '）');
  });

  step('I 发薪同步长岁', function(){ return true; }, function(){
    var a=fresh(), g=a.g, p=a.p;
    C.yearGame=g; C.yearPlayer=p; p.pos=1;
    window.UiGame.finishRoll([4,5]);
    ok(p.age===22 && g.players[1].age===20, '跨两个发薪日：本人 20→22 岁，另一位仍 20 岁');
    ok(title().indexOf('发薪日')>=0, '落在发薪日显示结算面板');
    ok(q('#modal').textContent.indexOf('20→22 岁')>=0, '面板显示本次结算的年龄区间');
    mb('确定').click();
    ok(!q('#btnEndTurn').hidden && q('#btnRoll').disabled, '确认后可结束回合，不可重复掷骰');
    var cash=p.cash;
    window.UiGame.saveState();
    window.UiGame.tryRestore();
    g=window.Game.g; p=g.players[0];
    ok(p.age===22 && p.cash===cash && window.Game.rolled, '保存恢复保留个人年龄、现金与已移动状态，不重复结算');
    window.UiGame.endTurn();
    C.lastEnd=Date.now();
    ok(window.Engine.current(g).id===1 && g.players[0].age===22, '换人不长岁，按下一位自己的年龄显示');
    ok(q('#turnChip').textContent.indexOf('20 岁')>=0, '操作栏显示当前玩家 20 岁');
    window.UiGame.showPlayerDetail(0);
    ok(q('#modal').textContent.indexOf('22 岁')>=0, '查看另一位玩家显示其独立年龄');
    window.UI.closeModal();
    window.UiSummary.openSummary(0);
    ok(q('#modal').textContent.indexOf('22 岁')>=0, '复盘也显示被查看玩家的年龄');
    window.UI.closeModal();
  });

  step('J 最后一年缺口', function(){ return Date.now()-C.lastEnd>350; }, function(){
    window.startGame({rule:'101',mode:'solo',count:1,names:['我'],seed:42});
    var g=window.Game.g, p=g.players[0];
    C.finalGame=g; C.finalPlayer=p;
    p.age=69; p.pos=1; p.cash=10000000; p.liabs.bank=5000000;
    window.UiGame.finishRoll([6]);
    ok(p.age===70 && p.pos===2, '达到 70 岁时停在最后一个发薪日，不继续走剩余步数');
    ok(title().indexOf('入不敷出')>=0 && !g.over, '先处理最后一年亏损，未提前结束游戏');
    ok(q('#modal').textContent.indexOf('年度结算缺口')>=0, '缺口面板使用年度文案');
    mb('动用储蓄').click();
    ok(title().indexOf('发薪日')>=0, '支付缺口后回到结算确认');
    mb('确定').click();
    C.finalCash=p.cash;
    window.UiGame.endTurn();
    ok(g.over && g.soloResult.endAgeNow===70 && p.cash===C.finalCash, '结束回合产出 70 岁人生结果，不再次补发或扣钱');
    ok(title().indexOf('人生结算')>=0, '显示人生结算页');
    ok(q('#modal').textContent.indexOf('50 次年度结算')>=0, '结果页使用年度结算次数，不宣称 50 轮');
    window.UI.closeModal();
  });

  step('K 单人旧档恢复后真实掷骰', function(){ return true; }, function(){
    OUT.push(''); OUT.push('=== K. 旧存档 / 单人真实按钮 / 防重复入账 ===');
    window.startGame({rule:'101',mode:'solo',count:1,names:['Derek'],seed:42});
    var g=window.Game.g, p=g.players[0];
    g.round=3; p.pos=1; p.settledAge=20; p.cash=1000000;
    delete g.timeVersion; delete p.age;
    g.log.unshift({text:'Derek 经过发薪日：一次结算（覆盖 21—22 岁共 2 年），入账 ¥50,160 = 年结余 ¥25,080 × 2', type:'good', who:'Derek'});
    window.UiGame.saveState();
    window.UiGame.tryRestore();
    C.solo=window.Game.g; C.sp=C.solo.players[0];
    ok(C.sp.age===22 && C.sp.cash===1000000, '旧档恢复保留原年龄现金，不补发任何结余');
    ok(q('#paneLog').textContent.indexOf('旧规则历史记录')>=0, '旧版两年补结日志明确标记为历史记录');
    window.Engine.refreshLife(C.solo,C.sp);
    C.payExpected=window.Engine.annual(window.Engine.settleCashflow(C.sp));
    C.payCash=C.sp.cash;
    C.payPeriods=window.Engine.loanInfo(C.sp,'home').periods;
    C.solo.rng=function(){ return 0; }; // 骰子 1 点，1→2 恰好停在发薪日
    q('#btnRoll').click(); q('#btnRoll').click();
  });
  step('K 一次发薪确认', function(){ return !window.Game.animating && title().indexOf('发薪日')>=0; }, function(){
    ok(C.sp.cash-C.payCash===C.payExpected, '真实按钮经过一个发薪日，现金只增加一份年结余：'+C.payExpected);
    ok(C.sp.age===23 && C.sp.pos===2, '双击掷骰只移动一次、长一岁');
    ok(window.Engine.loanInfo(C.sp,'home').periods-C.payPeriods===12, '只摊还 12 期贷款');
    ok(q('#modal').textContent.indexOf('结算 1 年')>=0, '发薪确认显示结算 1 年');
    ok(C.solo.log[0].text.indexOf('× 1')>=0, '新增日志显示年结余 × 1');
    mb('确定').click();
    window.UiGame.finishRoll([1]); // 模拟动画完成通知重复投递
    ok(C.sp.pos===2 && C.sp.cash-C.payCash===C.payExpected, '重复动画回调及确认弹层均不再移动或入账');
    window.UiGame.saveState(); window.UiGame.tryRestore();
    C.solo=window.Game.g; C.sp=C.solo.players[0];
    ok(C.sp.age===23 && C.sp.cash-C.payCash===C.payExpected && window.Game.rolled, '发薪后刷新恢复不重发，仍保持本回合已移动');
    C.lastEnd=Date.now();
  });
  step('K 未经过发薪日', function(){ return Date.now()-C.lastEnd>350; }, function(){
    window.UiGame.endTurn();
    C.lastEnd=Date.now();
    ok(C.sp.age===23 && C.sp.cash-C.payCash===C.payExpected, '结束单人回合不长岁、不补发');
    C.solo.rng=function(){ return 0; }; // 2→3 离开发薪日，只抽卡
    q('#btnRoll').click();
  });
  step('K 非发薪落点', function(){ return !window.Game.animating && window.Game.rolled; }, function(){
    ok(C.sp.pos===3 && C.sp.age===23 && C.sp.cash-C.payCash===C.payExpected, '离开发薪日且未经过下一个发薪日，不再结算');
    window.UI.closeModal(); window.Engine.clearPending(C.solo);
  });

  step('L 商铺与已有抵押物对应', function(){ return true; }, function(){
    OUT.push(''); OUT.push('=== L. 待购商铺与抵押物明细 ===');
    window.startGame({rule:'101',mode:'solo',count:1,names:['Derek'],seed:42});
    var g=window.Game.g,p=g.players[0],card=window.DECK_SMALL.filter(function(c){return c.id==='sm7';})[0];
    Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});
    p.age=26;p.cash=34505;p.assets.stocks.push({symbol:'TEST',shares:700,cost:22});
    window.Engine.setPending(g,{type:'opportunity',deal:card});
    window.UiPending.showPending();
    q('#modal [data-loan]').click();
    ok(q('#loanPurchaseContext').textContent.indexOf('地铁口小商铺')>=0, '先贷款明确显示待购商铺');
    ok(q('#loanPurchaseContext').textContent.indexOf('¥236,500')>=0 && q('#loanPurchaseContext').textContent.indexOf('¥106,425')>=0, '待购项目总价与首付对应原卡片');
    ok(q('#loanPurchaseContext').textContent.indexOf('不计入下方已有资产估值')>=0, '明确待购商铺未计入已有抵押物');
    var owned=q('#modal [data-collateral-asset]');
    ok(owned.textContent.indexOf('TEST 700 股')>=0 && owned.textContent.indexOf('¥15,400')>=0 && owned.textContent.indexOf('¥7,700')>=0, '无报价股票按取得价参考，抵押金额绑定已有资产');
    ok(q('#modal details.appraisal-detail').open, '抵押物明细默认展开');
    q('#modal [data-close]').click();
    ok(title().indexOf('地铁口小商铺')>=0, '关闭贷款回到原商铺，尚未买入');
    p.cash=200000;p.energy=100;
    window.UiPending.showPending();q('#modal [data-buy]').click();
    window.UiGame.openLoan();
    var all=[].slice.call(document.querySelectorAll('#modal [data-collateral-asset]'));
    var shop=all.filter(function(el){return el.textContent.indexOf('地铁口小商铺')>=0;})[0];
    ok(all.length===2 && shop.textContent.indexOf('¥236,500')>=0 && shop.textContent.indexOf('¥106,425')>=0, '买入成功后商铺以正确成本和首付出现在抵押明细');
    ok(shop.textContent.indexOf('减项目融资余额 ¥130,075')>=0, '商铺按本人估值减对应融资余额折算');
    ok(!q('#loanPurchaseContext'), '买入后不再显示待购状态');
    q('#modal [data-close]').click();
  });

  step('M 共有房产连续出售', function(){ return true; }, function(){
    OUT.push('');OUT.push('=== M. 共有份额与连续卖房 ===');
    window.startGame({rule:'202',mode:'solo',count:1,names:['卖房测试'],seed:42});
    var g=window.Game.g,p=g.players[0];p.cash=2000000;
    Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});
    p.assets.realEstate=[
      {nm:'地铁口小商铺',cost:236500,dp:106425,cf:650},
      {nm:'长租公寓整栋（与机构共有）',cost:645000,dp:193500,cf:837,share:0.5,joint:true,partner:'机构'},
      {nm:'长租公寓整栋',cost:1290000,dp:387000,cf:1673,share:1}
    ];
    window.Engine.setPending(g,{type:'market',card:{kind:'realestate',prop:'长租公寓整栋',price:1935000},
      impact:{options:[{id:'old',pid:0,kind:'realestate',ix:0,price:1935000}],forced:[]}});
    window.UiGame.saveState();window.UiGame.tryRestore();window.UiPending.showPending();
    g=window.Game.g;p=g.players[0];
    ok(q('#modal').textContent.indexOf('本人成交款 ¥967,500')>=0 && q('#modal').textContent.indexOf('实际收回 ¥516,000')>=0, '旧存档行情清单恢复为本人份额报价与回款');
    var buttons=[].slice.call(document.querySelectorAll('#modal [data-sell]'));
    ok(buttons.length===2,'仅列出匹配报价的两套房产');
    buttons[0].click();
    ok(p.cash===2516000 && p.assets.realEstate.length===2 && p.assets.realEstate[0].nm==='地铁口小商铺', '卖出共有房只入账 ¥516,000，保留不匹配的商铺');
    buttons=[].slice.call(document.querySelectorAll('#modal [data-sell]'));
    ok(buttons.length===1,'已卖房产从列表移除，剩余交易自动刷新');
    buttons[0].click();
    ok(p.cash===3548000 && p.assets.realEstate.length===1 && p.assets.realEstate[0].nm==='地铁口小商铺','继续卖出另一套，数组变化后仍定位正确');
    ok(!q('#modal [data-sell]'),'全部匹配房产卖完后不再提供重复出售按钮');
    mb('完成市场结算').click();
  });

  step('N 统一估值与挂牌买回', function(){return true;}, function(){
    OUT.push('');OUT.push('=== N. 统一估值与挂牌买回 ===');
    window.startGame({rule:'101',mode:'solo',count:1,names:['挂牌测试'],seed:42});
    var E=window.Engine,A=window.Act,g=window.Game.g,p=g.players[0];p.cash=2000000;p.energy=100;
    Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});
    var r={nm:'回归商铺',cost:1000000,dp:300000,cf:1000,rent:3870,share:1,heldYears:4};
    p.assets.realEstate=[r];E.registerProperty(g,p,r);
    var mN0={kind:'realestate',prop:r.nm,price:1200000};
    E.setPending(g,{type:'market',card:mN0});A.marketImpact(g,mN0);E.clearPending(g);
    window.UiGame.onMenu('loan');
    ok(q('#modal').textContent.indexOf('减项目融资余额 ¥700,000')>=0 && q('#modal').textContent.indexOf('抵押折算金额 ¥500,000')>=0,'贷款面板按估值扣项目融资，展示真实权益');
    window.UI.closeModal();
    var mN={kind:'realestate',prop:r.nm,price:1200000};
    E.setPending(g,{type:'market',card:mN});g.pending.impact=A.marketImpact(g,mN);
    var opt=A.marketOptions(g,mN,g.pending.impact)[0];A.marketSell(g,opt);E.clearPending(g);
    g.turnNo++;E.setPending(g,{type:'opportunity'});window.UiPending.showPending();
    q('#modal [data-property-market]').click();
    ok(q('#modal').textContent.indexOf(r.propertyId)>=0 && q('#modal').textContent.indexOf('¥840,000')>=0,'挂牌显示原房产编号与本次融资金额');
    q('#modal [data-loan]').click();mb('关闭').click();
    ok(!!q('#modal [data-buy-listing]'),'从贷款返回同一挂牌决策');
    var cash=p.cash;q('#modal [data-buy-listing]').click();
    ok(p.cash===cash-360000 && p.assets.realEstate.length===1 && p.assets.realEstate[0].propertyId===r.propertyId,'买回同一房产，按当前报价支付首付');
    ok(p.assets.realEstate[0].holdingId!==r.holdingId && !g.pending,'新持仓编号、机会已结算，不会重复购买');
    window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];
    ok(E.assetMarket(g).properties[r.propertyId].history.length===3 && E.propertyListings(g).length===0,'保存恢复保留买卖历史与已成交状态');
  });

  step('O 202 挂牌与共有购买', function(){return true;}, function(){
    OUT.push('');OUT.push('=== O. 202 挂牌与共有购买 ===');
    window.startGame({rule:'202',mode:'solo',count:1,names:['202挂牌'],seed:42});
    var E=window.Engine,A=window.Act,g=window.Game.g,p=g.players[0];p.cash=2000000;p.energy=100;
    Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});
    var r={nm:'挂牌住宅',cost:1000000,dp:300000,cf:1000,rent:3870,share:1};p.assets.realEstate=[r];E.registerProperty(g,p,r);
    var mO={kind:'realestate',prop:r.nm,price:1200000};
    E.setPending(g,{type:'market',card:mO});g.pending.impact=A.marketImpact(g,mO);
    A.marketSell(g,A.marketOptions(g,mO,g.pending.impact)[0]);E.clearPending(g);g.turnNo++;
    E.setPending(g,{type:'opportunity202',market:{kind:'stock',symbol:'TEST',price:25}});window.UiPending.showPending();
    q('#modal [data-property-market]').click();q('#modal [data-buy-listing]').click();
    ok(g.pending.type==='market' && E.stockPrice(g,'TEST')===25,'202 买回后保留同时抽到的行情卡');
    mb('完成市场结算').click();ok(!g.pending,'202 行情结算后正常结束机会');
    window.startGame({rule:'202',mode:'age',count:2,names:['共有甲','共有乙'],seed:42});
    g=window.Game.g;p=g.players[0];var other=g.players[1],card=window.DECK_CASHFLOW.find(function(x){return x.kind==='realestate'&&x.joint;});
    g.players.forEach(function(player){Object.keys(player.assets).forEach(function(k){player.assets[k]=[];});player.energy=100;player.cash=card.dp*.6;});
    E.setPending(g,{type:'opportunity202',deal:card});window.UiPending.showPending();
    var cb=q('#modal [data-jp]'),amt=q('#modal [data-jamt]');amt.value=card.dp*.5;cb.checked=true;cb.dispatchEvent(new Event('change'));
    ok(!q('#modal [data-buy]').disabled,'双方分别买不起整套首付时，可以按各自份额联合购买');
    q('#modal [data-buy]').click();
    ok(p.assets.realEstate.length===1 && other.assets.realEstate.length===1 && p.assets.realEstate[0].propertyId===other.assets.realEstate[0].propertyId,'联合购买共用房产实体编号');
    ok(p.assets.realEstate[0].holdingId!==other.assets.realEstate[0].holdingId,'各共有人的持仓与融资独立');
  });

  step('P 家庭年度账本与旧档', function(){return true;}, function(){
    OUT.push('');OUT.push('=== P. 家庭年度账本与旧档 ===');
    window.startGame({rule:'101',mode:'solo',count:1,names:['家庭测试'],seed:42});
    var E=window.Engine,A=window.Act,g=window.Game.g,p=g.players[0];p.cash=2000000;p.energy=100;
    A.addBaby(g);p.age=37;E.refreshLife(g,p);window.UiGame.renderAll();
    ok(q('#paneFinance [data-child-budget]').textContent.indexOf('17 岁')>=0,'财务面板显示子女的独立年龄');
    var expected=E.annual(E.settleCashflow(p)),cash=p.cash;p.pos=1;
    var ld=E.movePlayer(g,p,1);window.UiGame.renderAll();
    ok(p.cash-cash===Math.max(0,expected) && ld.settled.years[0].amount===expected,'子女成年这一年按长岁前账本结算一次');
    ok(q('#paneFinance [data-child-budget]').textContent.indexOf('成年过渡期')>=0 && E.finance(p).exp.children===Math.round(p.job.perChild*.5),'长岁后面板与引擎均显示减半养育费');
    p.age=60;p.family.contributionYears=40;E.refreshLife(g,p);p.pos=1;E.movePlayer(g,p,1);window.UiGame.renderAll();
    ok(q('#paneFinance [data-contribution-years]').textContent.indexOf('41 年')>=0 && p.salary===Math.round(p.baseSalary*.45),'真实结算补上最后一个缴费年，养老金按41年计算');
    ok(q('#paneFinance [data-medical-base]').textContent.indexOf(E.money(Math.round(p.baseSalary*.02)))>=0,'退休基础医疗在面板单列');
    var family=JSON.stringify(p.family),salary=p.salary,medical=E.finance(p).exp.medical,cash2=p.cash;
    window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];
    ok(JSON.stringify(p.family)===family && p.salary===salary && E.finance(p).exp.medical===medical && p.cash===cash2,'刷新恢复不增加缴费、不重复入账，医疗和养老金不漂移');
    delete p.family;p.children=2;window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];
    ok(E.finance(p).exp.children===2*p.job.perChild && q('#paneFinance [data-family-budget]').textContent.indexOf('历史年龄未知')>=0,'旧档保留原养育费并明确提示年龄未知');
    ok(q('#paneFinance [data-family-budget]').textContent.indexOf('旧档兼容估计')>=0,'旧档缴费历史的兼容估计明确展示');
  });

  step('Q 经营选择与机构方案',function(){return true;},function(){
    OUT.push('');OUT.push('=== Q. 经营选择与机构方案 ===');
    window.startGame({rule:'202',mode:'solo',count:1,names:['经营测试'],seed:42});
    var E=window.Engine,A=window.Act,g=window.Game.g,p=g.players[0];
    Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});p.cash=2000000;p.energy=100;
    var card=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    E.setPending(g,{type:'opportunity202',deal:card});window.UiPending.showPending();
    ok(document.querySelectorAll('#modal [name=orgPlan]').length===4&&q('[name=orgPlan][value=independent]').checked,'买入前默认独立购买，可比较三种机构方案');
    var plan=A.orgPartnerPlan(g,card,'operator');q('#modal [name=orgPlan][value=operator]').click();
    ok(q('#needCost').textContent===E.money(plan.mine) && q('#needEnergy').textContent.indexOf(plan.energy+' /')===0,'切换机构同步更新实付和买入精力');
    ok(q('#modal [data-partner-plans]').textContent.indexOf(E.money(plan.fee))>=0 && q('#modal [data-operating-preview]'),'方案展示持续管理费和买入后组合维护');
    q('#modal [data-loan]').click();
    ok(q('#modal [data-loan-partner]').textContent.indexOf(E.money(plan.mine))>=0,'贷款页显示已选机构和本人首付');
    mb('关闭').click();
    ok(g.pending.useOrgPartner&&q('#modal [name=orgPlan][value=operator]').checked,'贷款返回仍保留所选机构');
    var cash=p.cash;q('#modal [data-buy]').click();var x=p.assets.realEstate[0];
    ok(p.cash===cash-plan.mine && x.orgContract.id==='operator' && E.finance(p).inc.realEstate===plan.cf,'真实买入按选定合同扣款和计净收益');
    window.UiGame.renderAll();
    ok(document.body.textContent.indexOf('运营管家')>=0 && !!q('[data-operating-summary]'),'资产表显示机构费用和组合经营负担');
    window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];
    ok(p.assets.realEstate[0].orgContract.id==='operator' && E.finance(p).inc.realEstate===plan.cf,'刷新恢复不改机构合同或重复扣管理费');
    p.energy=100;E.setPending(g,{type:'opportunity202',deal:window.DECK_CASHFLOW.find(function(x){return x.id==='cf6';})});window.UiPending.showPending();
    ok(q('#modal [data-operating-preview]').textContent.indexOf('2.0%')>=0 && q('#modal [data-operating-preview]').textContent.indexOf('35%')>=0,'实业买入前展示自身折旧率和残值基准');
    window.UI.closeModal();E.clearPending(g);
  });

  step('R 持续生活预算与提前还款',function(){return true;},function(){
    OUT.push('');OUT.push('=== R. 持续生活预算与提前还款 ===');
    window.startGame({rule:'101',mode:'solo',count:1,names:['生活预算'],seed:42});
    var E=window.Engine,g=window.Game.g,p=g.players[0];p.cash=2000000;E.amortize(g,p);E.clearPending(g);
    ['car','credit'].forEach(function(key){
      window.UiGame.onMenu('loan');q('#modal [data-pick='+key+']').click();q('#modal [data-quick=all]').click();
      var plan=E.prepayPlan(p,key,p.liabs[key],'settle');
      ok(q('#ppPreview').textContent.indexOf('未来一年支出减少')>=0 && q('#ppPreview').textContent.indexOf(E.money(plan.budget.yearSaving))>=0,key+' 还款预览显示持续预算后的实际改善');
      q('#modal [data-do]').click();mb('关闭').click();window.UiGame.renderAll();
      ok(p.liabs[key]===0 && E.finance(p).totalExpenses===plan.budget.after,key+' 真实结清后仍有对应生活预算，支出与预览一致');
    });
    ok(q('#paneFinance [data-budget=car]').textContent.indexOf('生活费用')>=0 && q('#paneFinance [data-budget=credit]').textContent.indexOf('生活费用')>=0,'财务面板显示独立的用车和消费费用');
    var cash=p.cash,total=E.finance(p).totalExpenses;window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];
    ok(p.cash===cash && E.finance(p).totalExpenses===total,'恢复存档不补扣历史费用，预算保持一致');
    p.inFT=true;p.assets.business.push({nm:'分红测试企业',cost:100000,cf:10000});window.UiGame.renderAll();
    ok(q('#paneFinance [data-living-budget]').textContent.indexOf('已含自由圈生活档次')>=0,'自由圈预算展示已应用生活档次的实际金额');
  });

  step('S 初始房产融资与旧档恢复',function(){return true;},function(){
    OUT.push('');OUT.push('=== S. 初始房产融资与旧档恢复 ===');
    window.UI.closeModal();
    window.startGame({rule:'202',mode:'solo',count:1,names:['融资测试'],seed:20});
    var E=window.Engine,g=window.Game.g,p=g.players[0],r=p.assets.realEstate[0];
    ok(p.portfolio.nm==='老破小出租房' && p.liabs.other===0 && r.projectDebt===120000,'新局组合融资只登记在房产名下');
    window.UiGame.onMenu('finance');q('#modal [data-pid="0"]').click();
    ok(q('#modal').textContent.indexOf('房租净收入 ¥216/月')>=0 && q('#modal').textContent.indexOf('项目融资')>=0,'财务页显示净租金与对应融资');
    window.UI.closeModal();
    p.portfolio={nm:'老破小出租房',realEstate:[{nm:'老破小出租房',cost:170000,dp:50000,cf:708}],liabs:{other:120000},extraPay:492};
    p.liabs.other=120000;p.loans.other={base:120000,due:492,periods:0};r.cf=708;r.rent=708;
    E.amortize(g,p);var debt=p.liabs.other,cash=p.cash;
    window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];r=p.assets.realEstate[0];
    ok(p.liabs.other===0 && r.projectDebt===debt && p.cash===cash,'旧档恢复保留摊还后余额，只移除重复负债，不修改现金');
    var cf=r.cf;window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];
    ok(p.cash===cash && p.assets.realEstate[0].cf===cf && p.assets.realEstate[0].projectDebt===debt,'再次保存恢复不重复迁移或扣息');
    delete p.portfolioFinancingMigration;p.liabs.other=125000;p.loans.other={base:125000,due:510,periods:0};
    window.UiGame.saveState();window.UiGame.tryRestore();p=window.Game.g.players[0];window.UiGame.onMenu('finance');q('#modal [data-pid="0"]').click();
    ok(p.liabs.other===125000 && !!q('#modal [data-financing-review]'),'来源混合的旧债不自动减记，并在财务页明确提示');
    window.UI.closeModal();
  });

  step('T 玩家转让成本与统一门槛',function(){return true;},function(){
    OUT.push('');OUT.push('=== T. 玩家转让成本与统一门槛 ===');window.UI.closeModal();
    window.startGame({rule:'202',mode:'age',count:2,names:['卖方','买方'],seed:42,showAll:true});
    var E=window.Engine,g=window.Game.g,p=g.players[0],buyer=g.players[1];
    g.players.forEach(function(x){Object.keys(x.assets).forEach(function(k){x.assets[k]=[];});x.cash=100000;});
    p.assets.stocks=[{symbol:'AUDIT',shares:3,cost:10,heldYears:4}];window.UiGame.renderAll();
    window.UiGame.onMenu('trade');q('#modal [data-sell^="stock:"]').click();q('#tradePrice').value='1000';
    var button=q('#modal [data-oid="1"]');q('#tradePrice').value='0.5';button.click();
    ok(p.cash===100000 && buyer.cash===100000 && buyer.assets.stocks.length===0,'无效小数总价在界面拒绝，不转移现金或持仓');
    q('#tradePrice').value='1000';button.click();
    ok(p.cash===101000 && buyer.cash===99000 && Math.abs(buyer.assets.stocks[0].cost*3-1000)<1e-8,'真实股票转让按成交款建立买方成本，保留小数单价');
    var cash=p.cash;button.click();ok(p.cash===cash && buyer.assets.stocks.length===1,'再次触发旧按钮不会重复付款或转移');
    window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];buyer=g.players[1];
    window.UiGame.onMenu('finance');q('#modal [data-pid="1"]').click();
    ok(q('#modal').textContent.indexOf('取得总成本 ¥1,000')>=0 && q('#modal').textContent.indexOf('333.333333')>=0,'恢复后买方财务明细显示总成本与小数单位成本');window.UI.closeModal();
    p.assets.business=[{nm:'转让企业',cost:1000,cf:100,heldYears:8,opProfile:'self'}];
    window.UiGame.onMenu('trade');q('#modal [data-sell^="business:"]').click();q('#tradePrice').value='3000';q('#modal [data-oid="1"]').click();
    ok(buyer.assets.business[0].cost===3000 && buyer.assets.business[0].heldYears===8,'真实企业转让更新成本并保留使用年数');
    ['101','202'].forEach(function(rule){
      window.startGame({rule:rule,mode:'solo',count:1,names:['门槛测试'],seed:42});g=window.Game.g;p=g.players[0];window.UiGame.renderAll();
      var target=E.money(E.annual(E.escapeTarget(g,p)));
      ok(q('#paneFinance [data-escape-target]').textContent.indexOf(target)>=0,rule+' 财务面板的年门槛与真实判定一致');
      window.UiGame.onMenu('finance');q('#modal [data-pid="0"]').click();
      ok(q('#modal [data-escape-target]').textContent.indexOf(target)>=0 && q('#modal [data-escape-target]').textContent.indexOf('严格超过')>=0,rule+' 玩家详情显示同一门槛及严格超过条件');window.UI.closeModal();
      window.UiGame.onMenu('help');ok(q('#modal').textContent.indexOf('跳回合与借贷限制')<0 && q('#modal').textContent.indexOf('不再行动或重新入场')>=0,rule+' 帮助页不再暗示破产后重新行动');window.UI.closeModal();
    });
  });

  step('U 理财到期的持仓、报价与重复操作',function(){return true;},function(){
    OUT.push('');OUT.push('=== U. 理财到期逐笔兑付 ===');
    ['101','202'].forEach(function(rule){
      window.UI.closeModal();window.startGame({rule:rule,mode:'solo',count:1,names:['兑付测试'],seed:42});
      var E=window.Engine,A=window.Act,g=window.Game.g,p=g.players[0];
      Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});p.cash=100000;p.energy=100;
      A.buyDeal(g,window.DECK_SMALL.find(function(x){return x.id==='sm9';}));
      A.buyDeal(g,window.DECK_BIG.find(function(x){return x.id==='bg12';}));
      E.setPending(g,{type:'market',card:{id:'mk15',kind:'savings',rate:1.05},
        impact:{options:[{id:'v_0_0',kind:'savings',pid:0,ix:0,price:11340}],forced:[]}});
      window.UiGame.saveState();window.UiGame.tryRestore();window.UiPending.showPending();g=window.Game.g;p=g.players[0];
      var cash=p.cash,buttons=[].slice.call(document.querySelectorAll('#modal [data-sell]'));
      ok(buttons.length===2 && buttons[0].textContent==='兑付' && q('#modal').textContent.indexOf('¥45,150')>=0,rule+' 旧行情恢复后按两种产品本金分别展示兑付金额');
      var oldButton=buttons[0],secondId=buttons[1].dataset.sell;oldButton.click();oldButton.onclick();
      ok(p.cash===cash+11340 && p.assets.savings.length===1 && p.assets.savings[0].cost===43000 && q('#modal [data-sell]').dataset.sell===secondId,rule+' 第一笔只收回 ¥11,340，重复旧按钮不卖掉第二笔，也不复用按钮编号');
      ok(q('#toastHost').textContent.indexOf('已兑付 高收益债基金')>=0 && q('#toastHost').textContent.indexOf('操作失败')<0,rule+' 成功兑付提示清晰，旧按钮不会产生失败误报');
      window.UiGame.tryRestore();window.UiPending.showPending();g=window.Game.g;p=g.players[0];
      ok(p.cash===cash+11340 && p.assets.savings.length===1,rule+' 点击后立即恢复，第一笔现金和持仓变动已保存，不重放交易');
      g.pending.impact.options[0].price=11340;q('#modal [data-sell]').click();
      ok(p.cash===cash+11340 && p.assets.savings.length===1 && q('#modal').textContent.indexOf('¥45,150')>=0,rule+' 串用第一笔金额被拒绝且自动刷新正确报价');
      q('#modal [data-sell]').click();
      ok(p.cash===cash+56490 && p.assets.savings.length===0 && !q('#modal [data-sell]'),rule+' 第二笔到账 ¥45,150，总计 ¥56,490，兑付完不残留按钮');
      ok(g.log.some(function(x){return x.text.indexOf('债权转让项目')>=0 && x.text.indexOf('本金 ¥43,000')>=0 && x.text.indexOf('收益 ¥2,150')>=0;}),rule+' 日志记录实际产品、本金、比例、到账和收益');
      mb('完成市场结算').click();ok(!g.pending,rule+' 兑付完成后正常结束行情');
      window.UI.closeModal();q('#toastHost').innerHTML='';
    });
  });

  step('V 自由圈当前持仓与旧档收入',function(){return true;},function(){
    OUT.push('');OUT.push('=== V. 自由圈收益归属 ===');
    ['101','202'].forEach(function(rule){
      window.UI.closeModal();window.startGame({rule:rule,mode:'solo',count:1,names:['分红归属'],seed:42});
      var E=window.Engine,g=window.Game.g,p=g.players[0];Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});p.cash=2000000;p.energy=100;
      p.assets.realEstate=[{nm:'收益测试房产',cost:1000000,dp:300000,cf:100000,rent:102870,orgContract:{fee:.2,upkeep:.55}}];
      E.registerProperty(g,p,p.assets.realEstate[0]);window.UiGame.renderAll();var cash=p.cash,escapeButton=q('#btnEscape');escapeButton.click();escapeButton.onclick();
      ok(p.inFT && p.cash===cash+8000000 && E.ftMonthly(p)===80000,rule+' 真实出圈奖励只发一次，分红按扣管理费后的持仓收入');
      var panel=q('#paneFinance [data-ft-income]').textContent;
      ok(panel.indexOf('房产净收入（已扣项目利息与机构管理费）')>=0 && panel.indexOf('¥960,000')>=0 && !/<\/?span|class=/.test(panel),rule+' 财务明细列出当前收入来源，没有代码标签');
      E.setPending(g,{type:'market',card:{kind:'realestate',prop:'收益测试房产',price:1200000}});window.UiPending.showPending();q('#modal [data-sell]').click();
      ok(p.assets.realEstate.length===0 && E.ftMonthly(p)===0 && q('#paneFinance [data-ft-income]').textContent.indexOf('当前持仓分红')>=0,rule+' 真实售房按钮执行后，房产和对应分红同时消失');
      mb('完成市场结算').click();var biz=window.FT_BUSINESSES[0];E.setPending(g,{type:'business'});window.UiPending.showPending();q('#modal [data-buy="'+biz.id+'"]').click();
      ok(E.ftMonthly(p)===biz.cf && p.ftGain===biz.cf && q('#paneFinance [data-ft-income]').textContent.indexOf('自由圈企业现金流')>=0,rule+' 购买自由圈企业只增加一份收入，财务和企业战绩一致');
      p.ftBase=80000;delete p.ftIncomeVersion;cash=p.cash;window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];
      ok(p.cash===cash && E.ftMonthly(p)===biz.cf && !!q('#paneFinance [data-ft-income-migration]'),rule+' 旧档只改未来分红，保留现金并明确显示迁移说明');
      window.UiGame.onMenu('finance');q('#modal [data-pid="0"]').click();
      ok(q('#modal [data-ft-income]').textContent.indexOf(E.money(E.annual(biz.cf)))>=0 && !!q('#modal [data-ft-income-migration]'),rule+' 玩家详情使用同一收入金额与旧档说明');window.UI.closeModal();
      window.UiGame.saveState();window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];
      ok(p.cash===cash && E.ftMonthly(p)===biz.cf,rule+' 再次恢复不补发收入或重复奖励');
      var expected=E.annual(E.ftFinance(p).cashflow),age=p.age;p.ftPos=0;var ld=E.movePlayer(g,p,1);
      ok(ld.collected===Math.max(0,expected) && ld.deficit===Math.max(0,-expected) && p.age===age+1,rule+' 下一次分红日仅按当前账本结算一年并长一岁');
      E.clearPending(g);window.UI.closeModal();q('#toastHost').innerHTML='';
    });
  });

  step('W 保存失败、备份与恢复校验',function(){return true;},function(){
    OUT.push('');OUT.push('=== W. 存档保护 ===');window.UI.closeModal();
    window.startGame({rule:'101',mode:'solo',count:1,names:['存档验证'],seed:42});
    var U=window.UiGame,S=window.SaveState,g=window.Game.g,p=g.players[0];
    U.saveState();var raw=localStorage.getItem(S.KEY),last=U.saveStatus.lastSuccess,original=Storage.prototype.setItem;
    p.cash+=987;Storage.prototype.setItem=function(key,value){if(key===S.KEY)throw new DOMException('空间不足','QuotaExceededError');return original.call(this,key,value);};
    try{
      ok(!U.saveState().ok && localStorage.getItem(S.KEY)===raw && U.saveStatus.lastSuccess===last,'保存配额不足时保留上次好档与成功时间');
      ok(q('#saveNotice').textContent.indexOf('进度未保存')>=0 && q('#paneSettings [data-save-error]').textContent.indexOf('空间不足')>=0,'常驻状态与设置都明确提示失败');
      C.backup=U.backupText();ok(S.prepare(C.backup).g.players[0].cash===p.cash,'无法本地保存时仍能生成当前完整备份');
      var before=JSON.stringify(g);ok(!U.importBackup(C.backup).ok && window.Game.g===g && JSON.stringify(g)===before && localStorage.getItem(S.KEY)===raw,'恢复时写入失败不替换当前游戏或原存档');
    }finally{Storage.prototype.setItem=original;}
    U.saveState();ok(U.saveStatus.state==='saved' && q('#saveNotice').textContent.indexOf('已保存')>=0,'再次自动保存成功后清除失败状态');
    var snapshot=JSON.stringify(window.Game.g),saved=localStorage.getItem(S.KEY);
    ['{',JSON.stringify({v:99}),window.UiSummary.exportJSON(g)].forEach(function(text){ok(!U.importBackup(text).ok && JSON.stringify(window.Game.g)===snapshot && localStorage.getItem(S.KEY)===saved,'损坏文件、未知版本或复盘报告拒绝恢复，原对局不变');});
    var get=Storage.prototype.getItem;Storage.prototype.getItem=function(key){if(key===S.KEY)throw new DOMException('不允许','SecurityError');return get.call(this,key);};
    try{ok(!U.tryRestore() && window.Game.g===g && U.saveStatus.state==='failed','存储被禁用时有错误状态，内存对局不丢失');}finally{Storage.prototype.getItem=get;}
    U.saveState();window.UI.closeModal();q('#toastHost').innerHTML='';
  });

  step('W 内部恢复异常回滚',function(){return true;},function(){
    var U=window.UiGame,S=window.SaveState,g=window.Game.g,raw=localStorage.getItem(S.KEY),snapshot=JSON.stringify(g);
    var candidate=JSON.parse(C.backup);candidate.g.pending={type:'rest',p:0};var show=window.UiPending.showPending;
    window.UiPending.showPending=function(){throw new Error('测试恢复界面异常');};
    try{ok(!U.importBackup(JSON.stringify(candidate)).ok && window.Game.g===g && JSON.stringify(g)===snapshot && localStorage.getItem(S.KEY)===raw,'恢复界面异常时回滚内存和本机记录，不替换为半恢复状态');}finally{window.UiPending.showPending=show;}
    U.saveState();window.UI.closeModal();q('#toastHost').innerHTML='';
  });

  step('X 掷骰动画中保存与恢复',function(){return true;},function(){
    OUT.push('');OUT.push('=== X. 掷骰中恢复 ===');
    window.startGame({rule:'101',mode:'solo',count:1,names:['骰子恢复'],seed:42});
    var E=window.Engine,U=window.UiGame,g=window.Game.g;g.players[0].cash=2000000;
    var copy=window.SaveState.prepare(U.backupText()).g;C.expectedDice=E.rollDice(copy,E.diceCount(copy,copy.players[0]));
    U.roll();ok(window.Game.animating && JSON.stringify(window.Game.pendingDice)===JSON.stringify(C.expectedDice),'真实掷骰已确定结果，动画只负责展示');
    var state=g.rngState.state;ok(U.saveState().ok,'动画中能保存待完成骰子');
    U.tryRestore();C.restoredRoll=window.Game.g;C.afterRollCash=C.restoredRoll.players[0].cash;C.afterRollPos=C.restoredRoll.players[0].pos;
    ok(window.Game.rolled && !window.Game.animating && window.Game.pendingDice===null && C.restoredRoll.rngState.state===state,'恢复只完成已掷出的结果，不重新消耗随机数');
    ok(JSON.stringify(C.restoredRoll.lastDice)===JSON.stringify(C.expectedDice) && C.afterRollPos===C.expectedDice.reduce(function(a,b){return a+b;},0),'恢复的骰子与移动位置保持一致');
  });
  step('X 旧动画回调不得重复移动',function(){return !window.Game.animating;},function(){
    window.UiGame.finishRoll(C.expectedDice);
    ok(C.restoredRoll.players[0].cash===C.afterRollCash && C.restoredRoll.players[0].pos===C.afterRollPos,'旧完成回调不重复移动或结算');
    window.UiGame.saveState();window.UiGame.tryRestore();
    ok(window.Game.rolled && window.Game.g.players[0].cash===C.afterRollCash && window.Game.g.players[0].pos===C.afterRollPos,'再次恢复保留已行动状态，不重放骰子');window.Engine.clearPending(window.Game.g);window.UI.closeModal();
  });

  step('Y 可达房产报价与年度复盘',function(){return true;},function(){
    OUT.push('');OUT.push('=== Y. 行情对应与复盘轨迹 ===');
    var E=window.Engine,A=window.Act,U=window.UiGame;
    ['m22','m23','m24','m26'].forEach(function(id){
      window.UI.closeModal();window.startGame({rule:'202',mode:'solo',seed:42,names:['报价核对']});
      var g=window.Game.g,p=g.players[0],card=window.DECK_MARKET_202.find(function(x){return x.id===id;}),deal=window.DECK_CAPGAIN.concat(window.DECK_CASHFLOW).find(function(x){return x.id===card.sourceCard;});
      Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});p.cash=10000000;p.energy=100;
      A.buyDeal(g,deal);var cash=p.cash;E.setPending(g,{type:'market',card:card});window.UiPending.showPending();
      ok(!!q('#modal [data-sell]') && q('#modal').textContent.indexOf(card.prop)>=0 && q('#modal').textContent.indexOf(E.money(card.price))>=0,id+' 报价卡与已购房产对应，能显示出售按钮');
      q('#modal [data-sell]').click();
      ok(p.assets.realEstate.length===0 && p.cash-cash===card.price-(deal.cost-deal.dp),id+' 真实卖出按整套报价扣项目融资');
      mb('完成市场结算').click();
    });
    var g=window.Game.g,p=g.players[0];p.inFT=true;p.cash=100000;p.track=[];p.age=20;E.trackRound(g);
    for(var age=21;age<=70;age++){p.age=age;p.cash=age*100;for(var j=0;j<3;j++){g.round++;E.trackRound(g);}}
    ok(p.track.length===51 && p.track[0].age===20 && p.track[0].cash===100000,'150轮采样后仍保留20岁起点，按年龄合并');
    ok(p.track[p.track.length-1].cf===E.ftFinance(p).cashflow,'自由圈轨迹现金流与实际分红账本一致');
    window.UiSummary.openSummary(0);
    ok(q('#modal').textContent.indexOf('按年龄聚合回合采样')>=0 && q('#modal').textContent.indexOf('20 岁 · '+E.money(p.track[0].net))>=0,'真实复盘显示年龄横轴和正确起点金额');
    window.UI.closeModal();U.saveState();U.tryRestore();p=window.Game.g.players[0];
    ok(p.track.length===51 && p.track[0].cash===100000,'存档恢复保留聚合轨迹，不补造或重复采样');
    E.clearPending(window.Game.g);window.UI.closeModal();
  });

  step('Z 高维护休养恢复',function(){return true;},function(){
    OUT.push('');OUT.push('=== Z. 强制休养可恢复行动 ===');
    window.UI.closeModal();window.startGame({rule:'101',mode:'solo',seed:42,names:['休养回归']});
    var E=window.Engine,U=window.UiGame,g=window.Game.g,p=g.players[0];p.age=61;p.cash=100000000;p.energy=1;p.pos=1;
    p.assets.business=Array.from({length:30},function(_,i){return {nm:'维护企业'+i,cost:1000,cf:0};});
    E.endTurn(g);U.renderAll();ok(p.pausedThisTurn && q('#btnRoll').disabled,'危机后的强制休养禁用掷骰');
    U.saveState();U.tryRestore();g=window.Game.g;p=g.players[0];window.UI.closeModal();
    ok(p.pausedThisTurn && p.skipTurns===1,'刷新保留已进入第一轮休养及剩余轮次');
    var crises=p.stats.crises;E.endTurn(g);E.endTurn(g);U.renderAll();
    ok(!p.pausedThisTurn && !q('#btnRoll').disabled,'两轮休养结束后真实掷骰按钮重新可用');
    ok(p.stats.crises===crises && p.energy===0,'休养仍扣维护精力，但不会重复续期');
    C.recoveryAge=p.age;q('#btnRoll').click();
  });
  step('Z 恢复后的实际掷骰',function(){return !window.Game.animating && window.Game.rolled;},function(){
    ok(window.Game.g.players[0].age===C.recoveryAge+1,'恢复后真实掷骰跨过发薪日，年龄能继续推进');
    window.Engine.clearPending(window.Game.g);window.UI.closeModal();
  });

  step('AA 毛租金与自由圈复盘',function(){return true;},function(){
    OUT.push('');OUT.push('=== AA. 毛租金逐次调整与复盘口径 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'solo',seed:42,names:['租金核对']});
    var g=window.Game.g,p=g.players[0];Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});p.cash=1000000;
    var r={nm:'租金测试商铺',cost:200000,dp:100000,projectDebt:100000,financingRate:.006,rent:1000,cf:400,orgContract:{fee:.2,upkeep:.55}};
    p.assets.realEstate.push(r);E.registerProperty(g,p,r);E.setPending(g,{type:'market',card:{kind:'rentDelta',pct:.2}});window.UiPending.showPending();
    ok(r.rent===1200 && r.cf===600 && E.finance(p).passive===480,'租金涨20%后为1200，扣利息600与管理费120，净收入480');
    window.UiPending.showPending();ok(r.rent===1200 && r.cf===600,'重复显示同次行情不会再次调整租金');
    mb('完成市场结算').click();E.setPending(g,{type:'market',card:{kind:'rentDelta',pct:-.2}});window.UiPending.showPending();
    ok(r.rent===960 && r.cf===360,'后续跌20%按1200继续调整，不回到首次净现金流基准');
    U.saveState();U.tryRestore();g=window.Game.g;p=g.players[0];r=p.assets.realEstate[0];
    ok(r.rent===960 && r.cf===360,'行情中保存恢复不重复调整或重算已发生现金');mb('完成市场结算').click();
    p.inFT=true;E.refreshLife(g,p);U.renderAll();var ft=E.ftFinance(p),out=JSON.parse(window.UiSummary.exportJSON(g)).players[0].metrics;
    ok(out.totalIncome===ft.income && out.totalExpenses===ft.expense && out.monthlyCashflow===ft.cashflow,'自由圈复盘导出收入、支出、现金流与实际账本一致');
    window.UiSummary.openSummary(0);ok(q('#modal').textContent.indexOf(E.money(ft.cashflow))>=0,'真实复盘显示当前自由圈现金流');window.UI.closeModal();
  });
  step('AA 旧机会卡的无租金属性',function(){return true;},function(){
    window.startGame({rule:'202',mode:'solo',seed:42,names:['无租金核对']});
    var E=window.Engine,g=window.Game.g,p=g.players[0];Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});p.cash=1000000;p.energy=100;
    var card=Object.assign({},window.DECK_CAPGAIN.find(function(x){return x.id==='cg14';}),{rent:717});
    E.setPending(g,{type:'opportunity202',deal:card,deckName:'capgain'});window.UiPending.showPending();
    ok(q('#modal').textContent.indexOf('无租金收入')>=0 && q('#modal').textContent.indexOf('¥717 / 月')<0,'旧卡缓存有租金字段时，界面仍明确无租金');
    q('#modal [data-buy]').click();var r=p.assets.realEstate[0];ok(r.capital && r.rent===0 && r.cf===0,'真实买入纯资本利得房产保持零租金');
    E.setPending(g,{type:'market',card:{kind:'rentDelta',pct:.3}});window.UiPending.showPending();
    ok(r.rent===0 && r.cf===0,'租金上涨行情不会让无租金房产产生收入');mb('完成市场结算').click();window.UI.closeModal();
  });

  step('AB 月净现金流与还贷真实交互',function(){return true;},function(){
    OUT.push('');OUT.push('=== AB. 贷款月供与净现金流 ===');
    var E=window.Engine,U=window.UiGame;
    [false,true].forEach(function(free){
      window.UI.closeModal();window.startGame({rule:'101',mode:'solo',seed:42,names:['月供核对']});
      var g=window.Game.g,p=g.players[0];p.cash=1000000;p.inFT=free;
      E.LOAN_KEYS.forEach(function(k){p.liabs[k]=0;p.loans[k]={base:0,due:0,periods:24};});
      p.assets.business.push({nm:'月供测试企业',cost:100000,cf:20000});E.refreshLife(g,p);U.renderAll();
      var monthly=E.settleCashflow(p),cash=p.cash;
      U.onMenu('loan');q('#loanAmt').value='10000';q('#modal [data-loan]').click();
      ok(p.cash===cash+10000 && E.settleCashflow(p)===monthly-100,(free?'自由圈':'内圈')+' 真实借款到账10000，月净额减少100');
      ok(q('#paneFinance [data-monthly-cashflow]').textContent.indexOf(E.money(monthly-100))>=0,'借款关闭面板后月净额立即刷新');
      U.onMenu('loan');q('#modal [data-pick=bank]').click();q('#ppAmt').value='2500';q('#ppAmt').dispatchEvent(new Event('input'));
      ok(q('#ppPreview').textContent.indexOf('无固定期数')>=0&&!/null|缩短期限/.test(q('#ppPreview').textContent),'信用贷部分还本预览无固定期数，不显示空期限');
      q('#modal [data-do]').click();var repayToast=q('#toastHost').lastElementChild.textContent;
      ok(p.liabs.bank===7500&&p.cash===cash+7500&&E.settleCashflow(p)===monthly-75,'部分还本2500后本金7500、月息75、月净额增加25');
      ok(repayToast.indexOf('剩余本金 ¥7,500')>=0&&repayToast.indexOf('月息由 ¥100 降至 ¥75')>=0&&repayToast.indexOf('月净现金流增加 ¥25')>=0&&!/null|剩余期限/.test(repayToast),'还款成功提示按信用贷本金和月息说明，不显示 null 年');
      ok(q('#modal [data-pick=bank]').parentElement.textContent.indexOf('随借随还')>=0&&!/null/.test(q('#modal').textContent),'还款后贷款列表仍显示随借随还');
      U.saveState();U.tryRestore();g=window.Game.g;p=g.players[0];
      ok(p.liabs.bank===7500&&E.loanInfo(p,'bank').remaining===null&&E.settleCashflow(p)===monthly-75,'部分还本保存恢复保留本金和利息，不虚构期限');
      U.onMenu('loan');q('#modal [data-pick=bank]').click();q('#modal [data-quick=all]').click();
      ok(q('#ppPreview').textContent.indexOf('未来一年支出减少')>=0 && q('#ppPreview').textContent.indexOf(E.money(900))>=0,'结清余款预览显示未来一年少扣900');
      q('#modal [data-do]').click();mb('关闭').click();
      ok(p.liabs.bank===0 && E.settleCashflow(p)===monthly && p.cash===cash,'真实结清恢复原月净额，生活费用不吞掉收益');
      ok(q('#paneFinance [data-monthly-cashflow]').textContent.indexOf(E.money(monthly))>=0,'结清后财务面板立即刷新');
      U.saveState();U.tryRestore();g=window.Game.g;p=g.players[0];
      ok(p.liabs.bank===0 && E.settleCashflow(p)===monthly,'保存恢复不恢复已结清的月供');
    });
    var g=window.Game.g,p=g.players[0];p.liabs.car=250;p.loans.car={base:250,due:100,periods:24};
    var plan=E.settlementPlan(p);U.renderAll();U.onMenu('loan');
    ok(q('#modal').textContent.indexOf(E.money(252))>=0,'只剩三期时贷款管家显示实际一年还款252');window.UI.closeModal();
    ok(q('#paneFinance').textContent.indexOf(E.money(plan.amount))>=0,'财务页年度净额包含年中结清，未按月初净额重复扣全年');
    var cash=p.cash;p.ftPos=0;var landed=E.movePlayer(g,p,1);E.resolveSpace(g,p,landed);window.UiPending.showPending();
    ok(p.cash-cash===plan.amount && p.liabs.car===0,'分红日实际入账与逐月预览一致，贷款同步结清');
    ok(q('#modal').textContent.indexOf(E.money(plan.amount))>=0,'结算弹窗显示实际全年净额');
    E.clearPending(g);window.UI.closeModal();
  });

  /* AC. 自动续局与迁移，没有任何手动备份或恢复入口。 */
  step('AC 仅自动保存与续局',function(){return true;},function(){
    var a=fresh(),U=window.UiGame,S=window.SaveState,p=a.p;
    ok(!document.querySelector('[data-save], [data-save-file], [data-repair-history], [data-repair-field], #btnSaveDetails'),'开局、设置与全局均无备份、导入或历史核对入口');
    ok(!U.openHistoryRepair&&!U.previewImport&&!U.downloadBackup,'手动恢复弹层与下载入口已移除');
    p.cash=123456;U.saveState();U.tryRestore();
    ok(window.Game.g.players[0].cash===123456&&q('#setupScreen').hidden,'有本地进度时自动进入原对局');
    var saved=localStorage.getItem(S.KEY);window.Game.g=null;q('#setupScreen').hidden=false;localStorage.removeItem(S.KEY);
    ok(!U.tryRestore()&&window.Game.g===null&&!q('#setupScreen').hidden,'无本地进度时显示新游戏设置，不出现恢复选项');
    localStorage.setItem(S.KEY,saved);U.tryRestore();
  });
  step('AC 自动凭据恢复与写入失败', function(){return true;}, function(){
    var a=fresh(),g=a.g,p=a.p,E=a.E,U=window.UiGame,S=window.SaveState,b=g.players[1];
    p.assets.stocks=[{symbol:'AC-COST',shares:3,cost:100}];b.cash=10000;
    var id=E.holdingId(g,p.assets.stocks[0]);window.Act.transferAsset(g,p,b,'stock',id,1001);
    b.assets.stocks[0].cost=100;var cash=b.cash;U.saveState();U.tryRestore();
    ok(window.Game.g.players[1].assets.stocks[0].cost===1001/3&&window.Game.g.players[1].cash===cash,'恢复时按唯一成交凭据自动修复成本，现金不重付');
    ok(JSON.parse(localStorage.getItem(S.REPAIR_BACKUP_KEY)).g.players[1].assets.stocks[0].cost===100,'自动修正同样保留修正前原档');
    var original=Storage.prototype.setItem,current=window.Game.g.players[0].cash,stored=localStorage.getItem(S.KEY);
    var plan=S.planRepair(U.backupText(),{kind:'cash',player:0,cash:current+777,evidence:'保存失败测试所用核对依据'});
    try{
      Storage.prototype.setItem=function(key,value){if(key===S.KEY)throw new DOMException('已满','QuotaExceededError');return original.call(this,key,value);};
      ok(!U.applyRepair(plan).ok,'修正前备份成功但新档写入失败时明确拒绝应用');
    }finally{Storage.prototype.setItem=original;}
    ok(window.Game.g.players[0].cash===current&&localStorage.getItem(S.KEY)===stored,'新档写入失败保留原对局与已保存记录');
  });

  step('AD 发薪日志年度对账', function(){return true;}, function(){
    var a=fresh(),g=a.g,p=a.p,E=a.E,U=window.UiGame;
    p.pos=1;E.movePlayer(g,p,1);
    p.assets.business.push({nm:'<img src=x onerror=alert(1)> 对账商店',cost:1000,cf:100});
    p.pos=1;E.movePlayer(g,p,1);U.renderAll();
    var detail=q('#paneLog .log__audit');
    ok(!!detail&&!detail.open,'发薪日志默认折叠明细，保留净额变化摘要');
    detail.querySelector('summary').click();
    ok(detail.open&&detail.textContent.indexOf('使年净额增加 ¥1,200')>=0,'点击展开可核对新增持仓的年度贡献');
    ok(q('#paneLog .log__item').textContent.indexOf('原因：新增持仓：')>=0,'无需展开即可看到年净额变化原因');
    ok(detail.querySelector('p').textContent.indexOf('与上次对账：')===0,'差额对账显示在完整账单之前');
    ok(detail.textContent.indexOf('年内月净额经过')>=0&&detail.textContent.indexOf('本年收支')>=0,'同一条日志包括收支等式与逐月经过');
    ok(!detail.querySelector('img')&&detail.textContent.indexOf('<img src=x')>=0,'资产名称按文本显示，不执行标记');
    var text=detail.textContent,cash=p.cash;U.saveState();U.tryRestore();
    ok(q('#paneLog .log__audit').textContent===text&&window.Game.g.players[0].cash===cash,'刷新续局保留原对账明细且不重复入账');
    var entry=window.Game.g.log[0],lines=entry.cashflowDetails,start=lines.findIndex(function(x){return x.indexOf('本年收支：')===0;});
    entry.cashflowDetails=lines.slice(start,start+2).concat(lines.slice(0,start),lines.slice(start+2));
    var raw=JSON.stringify(entry.cashflowDetails);U.renderAll();
    ok(q('#paneLog .log__audit p').textContent.indexOf('与上次对账：')===0,'旧日志重新打开也将对账原因前置');
    ok(JSON.stringify(entry.cashflowDetails)===raw,'旧日志展示调整不改写原凭据');
  });

  step('AE 复盘诊断机制与当前状态', function(){return true;}, function(){
    var a=fresh(),g=a.g,p=a.p,E=a.E;
    E.initTrack(p);p.stats.crises=10;p.stats.peakCash=1000000;p.cash=10;
    E.LOAN_KEYS.forEach(function(k){p.liabs[k]=0;});p.assets.business=[];
    window.UiSummary.openSummary(0);var text=q('#modal').textContent;
    ok(text.indexOf('精力降至零时触发危机')>=0,'真实复盘说明健康危机的精力触发机制');
    ok(text.indexOf('不代表历史危机发生时')>=0,'当前经营数据不冒充历史危机成因');
    ok(text.indexOf('当前现金 ¥10')>=0,'应急诊断使用当前现金，不使用历史现金峰值');
    ok(text.indexOf('当前个人贷款已结清')>=0&&text.indexOf('全程零负债')<0,'已结清贷款不描述为全程零负债');
    ok(!/运气|每 2—3 轮|每轮至少|只有一处/.test(text),'复盘移除运气归因与固定行动要求');
    ok(text.indexOf('先平衡精力')>=0,'下一局清单针对健康记录优先安排精力管理');
    window.UI.closeModal();
  });

  step('AF 打开模板现金报表', function(){return true;}, function(){
    var a=fresh();
    C.af={g:a.g,p:a.p,E:a.E,cash:a.p.cash,net:a.E.settleCashflow(a.p),at:Date.now()};
    q('[data-current-cash-report]').click();
    ok(title()==='查看现金报表'&&q('[data-cash-sheet]'),'点击现金报表入口打开模板式账单');
  });
  step('AF 模板现金报表交互与实时账本', function(){
    var m=q('#modal'),btn=q('[data-report-close]');
    if(!m||!btn)return false;
    var cs=window.getComputedStyle(m);
    var anims=m.getAnimations?m.getAnimations().filter(function(an){return an.playState==='running';}):[];
    if(anims.length){
      var elapsed=Date.now()-(C.af&&C.af.at||0);
      anims.forEach(function(an){
        var eff=an.effect&&an.effect.getComputedTiming?an.effect.getComputedTiming():null;
        var dur=eff&&isFinite(eff.duration)?Number(eff.duration):0;
        var finite=eff&&eff.iterations===1&&dur<=1000;
        if(finite&&an.currentTime===0&&elapsed>=Math.max(60,dur)) an.finish();
      });
      anims=m.getAnimations().filter(function(an){return an.playState==='running';});
      if(anims.length)return false;
      cs=window.getComputedStyle(m);
    }
    return cs.animationName==='none'||cs.transform==='none'||cs.transform==='matrix(1, 0, 0, 1, 0, 0)';
  }, function(){
    var a=C.af,g=a.g,p=a.p,E=a.E,U=window.UiGame,cash=a.cash,net=a.net;
    var closeBtn=q('[data-report-close]'),rect=closeBtn.getBoundingClientRect();
    ok(rect.top>=0&&rect.left>=0&&rect.right<=window.innerWidth&&rect.bottom<=window.innerHeight&&rect.width>0&&rect.height>0,'长报表的关闭按钮始终在窗口内（bottom='+Math.round(rect.bottom)+'/'+window.innerHeight+'）');
    var hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
    ok(!!hit&&(hit===closeBtn||closeBtn.contains(hit)),'长报表的关闭按钮位于视口内且未被遮挡可点击');
    ok(q('[data-report-monthly]').textContent===E.money(net)&&q('[data-report-annual]').textContent===E.money(E.settlementPlan(p).amount),'月净额与年净额读取实结账本');
    ok(q('[data-report-book-net]').textContent===E.money(E.netWorth(p))&&q('[data-report-value-net]').textContent===E.money(E.valuedNetWorth(g,p)),'资产负债表的账面和估值净资产正确');
    ok(window.Act.takeLoan(g,5000).ok,'为实时刷新验证增加信用贷');U.renderAll();
    ok(q('[data-report-cash]').textContent===E.money(cash+5000)&&q('[data-report-monthly]').textContent===E.money(net-50),'借款后已打开报表同步更新现金与月息');
    g.players[1].cash=123456;q('[data-cash-report-player]').value='1';q('[data-cash-report-player]').dispatchEvent(new Event('change'));
    ok(q('[data-report-cash]').textContent===E.money(123456),'切换玩家使用其独立账本');
    window.UI.Setup.showAll=false;U.renderAll();
    ok(!q('[data-cash-sheet]')&&q('[data-cash-report-content]').textContent.indexOf('已关闭对手财务明细')>=0,'隐藏对手明细时新报表不泄露账本');
    window.UI.Setup.showAll=true;window.UI.closeModal();U.showPlayerDetail(1);q('[data-cash-report]').click();
    ok(q('[data-cash-report-player]').value==='1','玩家详情中的报表入口默认选择该玩家');window.UI.closeModal();
    E.setPending(g,{type:'info',ico:'',title:'待处理报表测试',msg:'测试事件'});window.UiPending.showPending();U.onMenu('cash-report');
    window.UI.requestClose();ok(g.pending&&title().trim()==='待处理报表测试','关闭报表恢复待处理事件，不丢失回合');
    U.onMenu('cash-report');q('[data-report-close]').click();ok(g.pending&&title().trim()==='待处理报表测试','报表关闭按钮同样返回待处理事件');
    E.clearPending(g);window.UI.closeModal();
    q('[data-current-cash-report]').click();ok(!!q('[data-cash-sheet]'),'财务面板入口也可打开实时模板');window.UI.closeModal();
  });

  step('AG 截图商铺首付与机构选择直接生效',function(){return true;},function(){
    var E=window.Engine,A=window.Act,U=window.UiGame;
    window.startGame({rule:'202',mode:'solo',seed:42,names:['首付核对']});
    var g=window.Game.g,p=g.players[0],card=window.DECK_CASHFLOW.find(function(x){return x.id==='cf3';});
    Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});p.cash=696661;p.energy=35;
    E.setPending(g,{type:'opportunity202',deal:card,orgPartnerId:'balanced',useOrgPartner:false});U.renderAll();window.UiPending.showPending();
    ok(q('[name=orgPlan][value=independent]').checked&&q('#needCost').textContent===E.money(1161000)&&q('[data-buy]').disabled,'未启用的旧预选机构不冒充合伙；独立首付1161000，现金不足');
    ok(q('#purchaseFunding').textContent.indexOf(E.money(464339))>=0&&q('#purchaseCash').classList.contains('neg'),'独立购买显示实际现金缺口464339');
    ['balanced','capital','operator'].forEach(function(id){
      var plan=A.orgPartnerPlan(g,card,id);q('[name=orgPlan][value='+id+']').click();
      ok(g.pending.useOrgPartner&&g.pending.orgPartnerId===id&&q('#needCost').textContent===E.money(plan.mine)&&!q('[data-buy]').disabled,id+' 一次选择直接启用机构，按本人首付开放买入');
      ok(!q('#purchaseCash').classList.contains('neg')&&q('#purchaseFunding').textContent.indexOf('无需先贷款')>=0,id+' 现金状态与选定方案一致，无需额外贷款');
      ok(q('#dealOperatingPreview').textContent.indexOf(plan.contract.name)>=0,id+' 主区域的维护预览也使用所选机构');
    });
    q('[name=orgPlan][value=independent]').click();
    ok(!g.pending.useOrgPartner&&q('[data-buy]').disabled&&q('#needCost').textContent===E.money(1161000),'切回独立购买立即恢复整笔首付和按钮判断');
    q('[name=orgPlan][value=balanced]').click();p.energy=7;window.UiPending.showPending();
    ok(q('[data-buy]').disabled&&q('#purchaseFunding').textContent.indexOf('现金已足够，但精力不足')>=0,'现金足够时精力不足明确说明，不引导补借款');
    p.energy=35;window.UiPending.showPending();var bank=p.liabs.bank;q('[data-buy]').click();var item=p.assets.realEstate[0];
    ok(p.cash===116161&&p.liabs.bank===bank&&item.dp===580500&&item.share===.5&&item.cost===1290000,'无需先贷款，真实买入只扣580500，本人持有一半成本和权益');
    ok(E.projectDebt(item)===709500&&E.finance(p).inc.realEstate===3541,'剩余房款只登记对应项目融资，月净收入按一半份额计算');
    window.UI.closeModal();
  });

  step('AH 投资买入和放弃都保留独立行情决定',function(){return true;},function(){
    var E=window.Engine,A=window.Act,U=window.UiGame;
    window.startGame({rule:'202',mode:'solo',seed:42,names:['事项核对']});
    var g=window.Game.g,p=g.players[0],card=window.DECK_CASHFLOW.find(function(x){return x.id==='cf5';});
    Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});p.cash=720261;p.energy=29;
    E.setPending(g,{type:'opportunity202',deal:card,deckName:'cashflow',market:{id:'test-merger',kind:'business',rate:2.2}});U.renderAll();window.UiPending.showPending();
    var oldBuy=q('[data-buy]');oldBuy.click();
    ok(p.cash===462261&&g.pending.type==='market'&&g.pending.returnOpportunity.flow.decision==='bought','汽车经销店买入扣258000后，仍需单独处理并购行情');
    ok(q('#btnEndTurn').hidden&&q('[data-opportunity-progress]').textContent.indexOf('行情事项：待处理')>=0,'行情未决定时不能结束回合');
    var cash=p.cash;oldBuy.onclick();ok(p.cash===cash&&p.assets.business.length===1,'旧买入按钮不能重复购买');
    ok(q('[data-sell]')&&q('#modal').textContent.indexOf('汽车经销店')>=0,'同时行情按买入后的持仓生成交易，可出售刚买入企业');
    U.saveState();U.tryRestore();g=window.Game.g;p=g.players[0];
    ok(g.pending.type==='market'&&g.pending.returnOpportunity.flow.decision==='bought'&&p.cash===462261,'刷新后只恢复尚待处理的行情，不重放买入');
    q('[data-sell]').click();ok(p.cash===1029861&&p.assets.business.length===0,'并购行情实际到账567600，与购入成本倍率一致');
    mb('完成市场结算').click();ok(!g.pending,'投资和行情均完成才结束本环节');
    E.setPending(g,{type:'opportunity202',market:{kind:'stock',symbol:'TEST',price:25},choices:['capgain','cashflow']});window.UiPending.showPending();
    q('[data-skip]').click();ok(g.pending.type==='market'&&g.pending.returnOpportunity.flow.decision==='skipped','放弃投资仍需独立确认行情，不直接跳过');
    mb('完成市场结算').click();ok(!g.pending,'显式完成剩余行情后正常结束');
  });
  step('AI 方向缓存、先行情、返回与恢复',function(){return true;},function(){
    var E=window.Engine,U=window.UiGame;
    window.startGame({rule:'101',mode:'solo',seed:42,names:['比较核对']});
    var g=window.Game.g,p=g.players[0];p.energy=100;p.cash=1000000;
    E.setPending(g,{type:'opportunity',choices:['small','big']});window.UiPending.showPending();q('[data-k=small]').click();
    var small=g.pending.deal.id;q('[data-return-choices]').click();q('[data-k=big]').click();
    var big=g.pending.deal.id,energy=p.energy,rng=JSON.stringify(g.rngState);q('[data-return-choices]').click();q('[data-k=small]').click();
    ok(g.pending.deal.id===small&&p.energy===energy&&JSON.stringify(g.rngState)===rng,'小额与大额可以比较，返回原方向不换卡、不扣精力、不推进随机');
    U.saveState();U.tryRestore();g=window.Game.g;p=g.players[0];q('[data-return-choices]').click();q('[data-k=big]').click();
    ok(g.pending.deal.id===big&&p.energy===energy,'刷新恢复保留另一方向已经看过的卡片与研究费用');
    q('[data-pass]').click();ok(!g.pending,'101 比较后放弃只完成一笔投资决定，无行情即可结束');
    window.startGame({rule:'202',mode:'solo',seed:42,names:['先行情核对']});g=window.Game.g;p=g.players[0];p.energy=100;p.cash=1000000;
    Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});p.assets.realEstate.push({nm:'测试出租房',cost:100000,dp:50000,rent:1000,cf:795});
    E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow'],market:{kind:'rentDelta',pct:.1}});window.UiPending.showPending();q('[data-market]').click();
    ok(p.assets.realEstate[0].rent===1100,'先处理行情，租金冲击只生效一次');q('[data-market-back]').click();
    ok(g.pending.type==='opportunity202'&&!g.pending.flow.marketDone,'返回投资不冒充已完成行情');q('[data-market]').click();
    ok(p.assets.realEstate[0].rent===1100,'重复查看行情不叠加租金涨幅');mb('完成市场结算').click();
    ok(g.pending.type==='opportunity202'&&g.pending.flow.marketDone&&!g.pending.flow.decision&&q('[data-k=cashflow]'),'先完成行情后仍保留投资方向选择');
    U.saveState();U.tryRestore();g=window.Game.g;p=g.players[0];
    ok(g.pending.flow.marketDone&&p.assets.realEstate[0].rent===1100,'恢复保留已完成行情与未决定投资');q('[data-k=cashflow]').click();
    ok(!q('[data-market]')&&g.pending.flow.marketDone,'投资卡明确行情已处理，不要求重复结算');q('[data-pass]').click();ok(!g.pending,'最后投资决定完成后结束');
  });

  ['101','202'].forEach(function(rule){
    step('AJ '+rule+' 单人健康危机入口',function(){return true;},function(){
      OUT.push('');OUT.push('=== AJ. '+rule+' 单人休养与继续游戏 ===');
      window.UI.closeModal();window.startGame({rule:rule,mode:'solo',seed:42,names:['休养核对']});
      var g=window.Game.g,p=g.players[0],E=window.Engine,U=window.UiGame;
      Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});
      p.age=61;p.cash=100000000;p.energy=1;
      p.assets.business=Array.from({length:30},function(_,i){return {nm:'维护企业'+i,cost:1000,cf:0};});
      window.Game.rolled=true;U.renderAll();q('#btnEndTurn').click();
      C.rest={g:g,p:p,cash:p.cash,age:p.age,pos:p.pos,settled:p.settledYears,turn:g.turnNo,crises:p.stats.crises};
      ok(title().indexOf('健康危机')>=0&&p.pausedThisTurn&&p.skipTurns===1,'实际结束回合触发危机并进入第一轮休养');
      ok(q('#modal').textContent.indexOf('约半年')<0&&q('#modal').textContent.indexOf('康复期还剩 4 个回合')>=0,'医疗期限使用康复回合，不伪称半年');
      mb('查看休养安排').click();C.rest.button=q('#modal [data-pass]');C.rest.at=Date.now();
      ok(title().indexOf('强制休养中')>=0&&C.rest.button.textContent==='完成本轮休养','危机确认直接进入单人休养安排');
      ok(!/交给下一位|轮到/.test(q('#modal').textContent+q('#turnBar').textContent)&&q('#turnState').textContent.indexOf('剩余 2 轮')>=0,'单人不显示交棒，剩余轮数包含本轮');
      ok(q('#btnRoll').disabled&&q('#btnJobHunt').hidden&&q('#btnEndTurn').textContent==='完成本轮休养','休养禁用掷骰和求职，棋盘操作栏有同一恢复入口');
      ok(q('#modal').textContent.indexOf('本轮恢复 / 维护')>=0&&q('#modal').textContent.indexOf('不代表精力已经充足')>=0,'休养说明实际恢复与维护，超载不会被说成满血');
    });
    step('AJ '+rule+' 第一轮休养与防连点',function(){return Date.now()-C.rest.at>360;},function(){
      var R=C.rest,g=R.g,p=R.p;
      R.button.click();
      ok(g.turnNo===R.turn+1&&p.pausedThisTurn&&p.skipTurns===0&&mb('完成休养，继续游戏'),'第一轮只推进一次，第二轮明确结束休养');
      R.button.onclick();
      var second=q('#modal [data-pass]');second.click();
      ok(g.turnNo===R.turn+1&&!q('#modalHost').hidden&&second.isConnected,'旧按钮与连续点击不吞下一轮，防连点时面板保留');
      ok(p.cash===R.cash&&p.age===R.age&&p.pos===R.pos&&p.settledYears===R.settled,'休养不移动、不额外入账或结算、不长岁');
      window.UiGame.saveState();window.UiGame.tryRestore();R.g=window.Game.g;R.p=R.g.players[0];R.at=Date.now();
      ok(R.g.turnNo===R.turn+1&&R.p.pausedThisTurn&&R.p.skipTurns===0&&mb('完成休养，继续游戏'),'刷新直接恢复剩余休养，不重放危机或已完成轮次');
    });
    step('AJ '+rule+' 完成休养',function(){return Date.now()-C.rest.at>360;},function(){
      var R=C.rest,g=R.g,p=R.p;
      window.UI.requestClose();
      ok(q('#modalHost').hidden&&p.pausedThisTurn&&q('#btnEndTurn').textContent==='完成休养，继续游戏','关闭休养面板不跳过恢复，操作栏仍能继续');
      q('#btnEndTurn').click();
      ok(!p.pausedThisTurn&&!q('#btnRoll').disabled&&q('#btnEndTurn').hidden&&g.turnNo===R.turn+2,'两轮休养完成后仍由同一玩家继续掷骰');
      ok(p.stats.crises===R.crises&&p.energy===0&&p.crisisTurns===2&&p.medicalExp>0,'高维护不循环续期，强制休养结束仍如实保留康复期和精力');
      ok(p.cash===R.cash&&p.age===R.age&&p.pos===R.pos&&p.settledYears===R.settled,'完整恢复流程没有多发薪、多长岁或移动');
      ok(q('#toastHost').textContent.indexOf('强制休养已结束')>=0&&q('#toastHost').textContent.indexOf('康复期还剩 2 回合')>=0,'恢复提示区分可以行动与康复完成');
      window.UiGame.tryRestore();g=window.Game.g;p=g.players[0];
      ok(!p.pausedThisTurn&&q('#modalHost').hidden&&!q('#btnRoll').disabled&&g.turnNo===R.turn+2,'恢复完成立即保存，刷新不再重复休养');
    });
  });
  step('AJ 多人仍然交接',function(){return true;},function(){
    var r=fresh(),g=r.g,p=r.p;
    window.Engine.healthCrisis(g,p);window.Engine.markTurnPause(g);window.UiGame.renderAll();window.UiGame.pauseNotice(g);
    ok(mb('交给下一位')&&q('#turnState').textContent.indexOf('交给下一位')>=0,'多人保留暂停交棒提示');
    C.multiRest={g:g,at:Date.now(),round:g.round};
  });
  step('AJ 多人实际交棒',function(){return Date.now()-C.multiRest.at>360;},function(){
    mb('交给下一位').click();
    ok(C.multiRest.g.cur===1&&C.multiRest.g.round===C.multiRest.round&&!q('#btnRoll').disabled,'多人一次交棒仅轮到对手，不跳过他人行动');
    window.UI.closeModal();
  });

  step('AK 实时现金流日志',function(){return true;},function(){
    OUT.push('');OUT.push('=== AK. 月净额、涨跌幅与年度预期 ===');
    window.UI.closeModal();window.startGame({rule:'101',mode:'solo',seed:42,names:['日志核对']});
    var E=window.Engine,U=window.UiGame,A=window.Act,g=window.Game.g,p=g.players[0];p.cash=10000000;
    E.LOAN_KEYS.forEach(function(k){p.liabs[k]=0;p.loans[k]={base:0,due:0,periods:24};});U.renderAll();g.log=[];
    var net=E.settleCashflow(p),cash=p.cash;A.takeLoan(g,10000);U.renderAll();
    var row=g.log[0],text=q('[data-cashflow-summary]').textContent;
    ok(row.cashflowSummary.kind==='preview'&&row.cashflowSummary.to===net-100&&p.cash===cash+10000,'借款到账与新增月息分开，日志不重复发钱');
    ok(text.indexOf('信用贷本息')>=0&&text.indexOf('支出新增')>=0&&text.indexOf('尚未入账')>=0,'摘要直接展示月供变动与未来年净额');
    var before=JSON.stringify(g.log);U.renderAll();U.saveState();U.tryRestore();g=window.Game.g;p=g.players[0];
    ok(JSON.stringify(g.log)===before,'重绘和刷新保留原凭据，不追加重复日志');
    A.prepayLoan(g,'bank',2500,'settle');U.renderAll();text=q('[data-cashflow-summary]').textContent;
    ok(text.indexOf('¥100 → ¥75')>=0&&text.indexOf('−25.0%')>=0&&text.indexOf('+¥25')>=0,'科目显示支出下降25%，净额增加25，方向不混淆');
    p.medicalExp=E.settleCashflow(p)+1000;U.renderAll();text=q('[data-cashflow-summary]').textContent;
    ok(text.indexOf('由盈转亏')>=0&&text.indexOf('医疗费')>=0&&q('[data-cashflow-summary] .neg'),'转负时显示盈亏转换及导致亏损的医疗科目');
    p.medicalExp=0;p.age=27;p.energy=100;E.refreshLife(g,p);U.renderAll();p.pos=1;
    E.movePlayer(g,p,1);U.renderAll();text=q('[data-cashflow-summary]').textContent;
    ok(text.indexOf('本次年度实际净额')>=0&&text.indexOf('结算后下年预计变化')>=0&&text.indexOf('工资 / 养老金')>=0,'长岁后的工资变化直接显示，实结与下年预期分区');
    p.assets.business.push({nm:'<img src=x onerror=alert(1)>',cost:1000,cf:99});U.renderAll();
    ok(!q('[data-cashflow-summary] img')&&q('[data-cashflow-summary]').textContent.indexOf('<img')>=0,'摘要科目名称按文本展示，不执行资产名称中的代码');
    g.endAge=65;p.age=65;p.finished=true;delete p.cashflowPreview;U.saveState();U.tryRestore();g=window.Game.g;p=g.players[0];
    ok(g.endAge===70&&p.age===65&&!p.finished&&!q('#btnRoll').disabled,'旧档65岁等待状态延长后可继续至70岁');
    ok(q('#paneRules').textContent.indexOf('70 岁')>=0&&q('#paneSettings').textContent.indexOf('50 次年度结算')>=0,'续局规则与结算次数同步为70岁50年');
    window.UI.closeModal();
  });

  step('AL 强平缺口、灾害必选、并购限次与期权过期界面',function(){return true;},function(){
    OUT.push('');OUT.push('=== AL. 强平缺口、灾害必选、并购限次与期权过期 ===');
    var E=window.Engine,A=window.Act,U=window.UiGame;
    /* 01 强平补款与刷新恢复 */
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['强平甲','强平乙']});
    var g=window.Game.g,p1=g.players[1];
    Object.keys(p1.assets).forEach(function(k){p1.assets[k]=[];});
    p1.cash=1000;p1.shorts=[{symbol:'510300',shares:5000,price:3.5}];
    p1.assets.realEstate.push({nm:'测试变现公寓',dp:100000,cost:200000,cf:800,rent:1200,tier:'apt'});
    E.setPending(g,{type:'market',card:{id:'m-short-ui',kind:'stock',symbol:'510300',price:10},p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    ok(p1.cash===0&&g.pending&&g.pending.debtId&&g.pending.p===1&&g.pending.amount===31500,'强平亏损先扣净现金且不产生负现金，自动切入受影响玩家补款弹层');
    ok(q('[data-debt-amount]')&&q('[data-debt-amount]').textContent===E.money(31500),'强平补款弹层展示精确缺口');
    U.saveState();U.tryRestore();g=window.Game.g;p1=g.players[1];
    ok(p1.cash===0&&g.pending&&g.pending.debtId&&g.pending.amount===31500,'强平缺口刷新后按原缺口恢复且不重复强平');
    q('[data-sellone]').click();
    ok(p1.cash>=31500&&!q('[data-ok]').disabled,'受影响玩家变卖资产后可立即支付缺口');
    q('[data-ok]').click();
    ok(!E.hasPendingDebts(g)&&p1.cash>=0&&g.pending&&g.pending.type==='market','付清强平缺口后回到原市场行情结算');
    q('[data-ok]').click();ok(!g.pending,'原市场行情可正常结束');

    /* 03 灾害必选且单处限损 */
    window.startGame({rule:'202',mode:'solo',seed:42,names:['灾害核对']});
    g=window.Game.g;var p=g.players[0];
    Object.keys(p.assets).forEach(function(k){p.assets[k]=[];});
    p.assets.realEstate.push(
      {nm:'公寓甲',dp:100000,cost:300000,cf:1000,rent:1500,tier:'apt'},
      {nm:'公寓乙',dp:120000,cost:350000,cf:1200,rent:1700,tier:'apt'}
    );
    var m33=window.DECK_MARKET_202.find(function(x){return x.id==='m33';});
    E.setPending(g,{type:'market',card:m33,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    ok(q('[data-disaster-required]')&&q('[data-ok]').disabled,'M33 双公寓未选受灾房产前禁用完成市场结算');
    q('[data-sell]').click();
    ok(p.assets.realEstate.length===1&&!q('[data-sell]')&&!q('[data-ok]').disabled,'选损一处后不再提供第二处损毁并解锁完成市场结算');
    q('[data-ok]').click();ok(!g.pending,'灾害处理后正常结束行情');

    /* 04 并购限次择一 */
    p.assets.business=[
      {nm:'汽车经销店',cost:258000,cf:5500},
      {nm:'连锁餐饮集团',cost:180000,cf:3800}
    ];
    p.cash=10000;
    var m36=window.DECK_MARKET_202.find(function(x){return x.id==='m36';});
    E.setPending(g,{type:'market',card:m36,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    ok(q('[data-business-limit]')&&qs('[data-sell]').length===2,'M36 并购展示限次提示与两家可选企业');
    var firstSell=q('[data-sell]');firstSell.click();
    ok(p.cash===10000+567600&&p.assets.business.length===1&&p.assets.business[0].nm==='连锁餐饮集团','M36 出售汽车经销店实收567600并保留连锁餐饮集团');
    ok(!q('[data-sell]'),'M36 择一上限达成后不可再卖第二家');
    firstSell.onclick();ok(p.cash===10000+567600&&p.assets.business.length===1,'旧并购按钮重复点击不再扣减或入账');
    q('[data-ok]').click();

    /* 05 期权满3回合立即过期 */
    window.startGame({rule:'202',mode:'age',count:4,seed:42,names:['甲','乙','丙','丁']});
    g=window.Game.g;p=g.players[0];p.cash=100000;
    var cg7=window.DECK_CAPGAIN.find(function(x){return x.id==='cg7';});
    ok(A.buyDeal(g,cg7).ok&&p.options[0].expiresAt===3,'4人局第0回合买入CG7后到期回合为3');
    g.turnNo=3;E.expireOptions(g);U.renderAll();
    U.onMenu('short');
    ok(!q('[data-ex]')&&q('#modal').textContent.indexOf('持有期权')<0,'满3回合后做空期权面板不再显示已过期期权');
    window.UI.closeModal();
    var m7=window.DECK_MARKET_202.find(function(x){return x.id==='m07';});
    E.setPending(g,{type:'market',card:m7,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    ok(!q('[data-sell]'),'M07 出现时已过期 CG7 不再可按 11900 兑现');
    q('[data-ok]').click();
  });

  step('AM 终局只读、暂停封禁与单双人菜单布局',function(){return true;},function(){
    OUT.push('');OUT.push('=== AM. 终局只读、暂停封禁与菜单布局 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'solo',seed:42,names:['菜单核对']});
    var g=window.Game.g,p=g.players[0];U.renderAll();
    ok(q('#btnReport')&&!q('#railLeft [data-act="cash-report"]')&&!!q('[data-current-cash-report]'),'左侧栏仍保留财务报表总览，右侧财务面板保留查看现金报表入口');
    ok(q('#drawer [data-act="trade"]').hidden&&q('#drawer [data-act="buyout"]').hidden,'单人模式抽屉隐藏玩家间交易与买断对手资产');
    ok(!q('#paneSettings [data-act="trade"]')&&!q('#paneSettings [data-act="buyout"]'),'单人模式设置栏不展示玩家间交易与买断入口');

    /* 70岁终局只读 */
    p.age=70;p.settledYears=50;p.finished=true;g.over=true;g.winner=0;U.renderAll();
    ok(q('#paneSettings [data-act="loan"]').disabled&&q('#drawer [data-act="loan"]').disabled,'单人70岁终局后设置栏与抽屉的贷款入口均已禁用');
    var cashBefore=p.cash;U.onMenu('loan');
    ok(q('#modalHost').hidden&&p.cash===cashBefore,'终局点击贷款入口被拦截，不弹出贷款窗口也不改变现金');

    /* 多人暂停封禁与菜单恢复 */
    window.startGame({rule:'101',mode:'age',count:2,seed:42,names:['暂停甲','暂停乙']});
    g=window.Game.g;p=g.players[0];U.renderAll();
    ok(!q('#drawer [data-act="trade"]').hidden&&q('#drawer [data-act="buyout"]').hidden,'101 多人模式恢复玩家间交易并继续隐藏202专属买断入口');
    p.pausedThisTurn=true;U.renderAll();
    ok(q('#paneSettings [data-act="loan"]').disabled&&q('#paneSettings [data-act="trade"]').disabled,'多人暂停回合中设置栏禁用贷款与交易');
    U.onMenu('trade');ok(q('#modalHost').hidden,'多人暂停回合中无法通过菜单打开玩家间交易');

    window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['买断甲','买断乙']});
    g=window.Game.g;U.renderAll();
    ok(!q('#drawer [data-act="trade"]').hidden&&!q('#drawer [data-act="buyout"]').hidden,'202 多人模式抽屉同时显示玩家间交易与买断入口');
    ok(!!q('#paneSettings [data-act="buyout"]'),'202 多人模式设置栏显示买断入口');
  });

  step('AN 自由圈统一账本、终局口径与精确补贷',function(){return true;},function(){
    OUT.push('');OUT.push('=== AN. 自由圈统一账本、终局口径与精确补贷 ===');
    var E=window.Engine,A=window.Act,U=window.UiGame;
    /* 07 101 单人种子1 出圈后总览与现金报表一致 */
    window.UI.closeModal();window.startGame({rule:'101',mode:'solo',seed:1,names:['自由圈核对']});
    var g=window.Game.g,p=g.players[0];
    p.assets.business.push({nm:'测试稳定企业',cost:10000,cf:6000});
    ok(A.escapeRatRace(g).ok&&p.inFT,'101 单人种子1 购入6000被动企业后成功进入自由圈');
    U.renderAll();
    var expected=E.settleCashflow(p);
    ok(expected===4065,'101 单人种子1 自由圈月净额实结为 ¥4,065/月');
    U.onMenu('finance');
    ok(q('#modal').textContent.indexOf(E.money(expected))>=0&&q('#modal').textContent.indexOf('自由圈账本')>=0,'财务总览显示自由圈账本月净额 ¥4,065/月');
    window.UI.closeModal();
    q('[data-current-cash-report]').click();
    ok(q('[data-report-monthly]').textContent===E.money(expected),'实时现金报表月净额与财务总览一致');
    window.UI.closeModal();

    /* 08 终局战绩区分已实结与预期年净额 */
    E.buildSoloResult(g);U.winnerModal();
    var resTxt=q('#modal').textContent;
    ok(resTxt.indexOf('最近年度实结')>=0&&resTxt.indexOf('当前月净现金流')>=0&&resTxt.indexOf('未来年度预计净额')>=0,'单人终局战绩清楚区分实结年净额、当前月净额与未来一年预期');
    ok(resTxt.indexOf('尚未结算')>=0,'未经历发薪结算时明确标示尚未结算，不混为预期值');
    window.UI.closeModal();

    /* 09 精确1元补贷与防重复入账 */
    window.startGame({rule:'101',mode:'solo',seed:42,names:['补贷核对']});
    g=window.Game.g;p=g.players[0];p.cash=1000;
    E.setPending(g,{type:'doodad',card:{id:'dd-exact',nm:'精确补款测试',cost:2234},cost:{cost:2234,base:2234,added:0,factor:1,lv:1,levelName:'L1',why:'',kind:'basic',damp:1}});
    window.UiPending.showPending();
    q('[data-short-loan]').click();
    var inp=q('#loanAmt'),footBtns=qs('#modal .modal__foot button');
    ok(inp&&inp.value==='1234'&&inp.min==='1','现金1000应付2234时贷款中心按最小1元单位精确预填1234');
    ok(footBtns.length>=2&&footBtns[0].hasAttribute('data-loan')&&footBtns[1].hasAttribute('data-close'),'贷款弹窗页脚保持确认借款在前、关闭在后');
    footBtns[1].click();
    ok(g.pending&&g.pending.type==='doodad'&&title().indexOf('额外支出')>=0&&p.cash===1000,'取消借款返回原待处理卡片且不扣款不入账');
    q('[data-short-loan]').click();
    var borrowBtn=q('[data-loan]');borrowBtn.click();
    ok(p.cash===2234,'确认借款精确补足1234元至2234元');
    borrowBtn.onclick();
    ok(p.cash===2234,'旧确认借款按钮重复触发不二次放款');
    window.UI.closeModal();
  });

  step('AO 隐藏对手财务明细全链路脱敏',function(){return true;},function(){
    OUT.push('');OUT.push('=== AO. 隐藏对手财务明细全链路脱敏 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'101',mode:'age',count:2,seed:42,names:['透明甲','保密乙']});
    var g=window.Game.g,p1=g.players[1];
    p1.cash=765432;p1.assets.business.push({nm:'保密独有餐馆',cost:88888,cf:1234});
    p1.liabs.bank=25000;p1.pos=1;E.movePlayer(g,p1,1);
    E.log(g,p1.name+' 买下保密独有餐馆 ¥88,888','good',p1.name);
    var rawLen=g.log.length,rawJson=JSON.stringify(g.log);
    window.UI.Setup.showAll=false;U.renderAll();
    var logTxt=q('#paneLog').textContent;
    ok(logTxt.indexOf('已隐藏对手私有财务变动与明细')>=0&&logTxt.indexOf('¥88,888')<0&&logTxt.indexOf('保密独有餐馆')<0&&!q('#paneLog .log__audit'),'关闭显示对手财务明细后日志正文、摘要与对账折叠均隐藏对手私有项目与逐笔金额');
    U.onMenu('finance');
    var ovTxt=q('[data-overview-player="1"]').textContent;
    ok(ovTxt.indexOf('已隐藏对手财务明细')>=0&&ovTxt.indexOf('总支出')<0&&ovTxt.indexOf('工资')<0,'财务总览保留对手公开概览并隐藏私有收支科目');
    window.UI.closeModal();
    U.showPlayerDetail(1);
    var detTxt=q('#modal').textContent;
    ok(detTxt.indexOf('不显示对手财务明细')>=0&&detTxt.indexOf('保密独有餐馆')<0&&!q('[data-cash-report]'),'对手详情仅展示公开概览，隐藏独有项目与现金报表入口');
    window.UI.closeModal();
    var repHtml=window.UiSummary.reportHTML(g,1),repMd=window.UiSummary.exportMarkdown(g),repJs=window.UiSummary.exportJSON(g);
    ok(repHtml.indexOf('data-masked-summary')>=0&&repHtml.indexOf('保密独有餐馆')<0,'复盘HTML隐藏对手私有项目与收支明细');
    ok(repMd.indexOf('显示对手财务明细')>=0&&repMd.indexOf('保密独有餐馆')<0&&repJs.indexOf('"masked": true')>=0&&repJs.indexOf('保密独有餐馆')<0,'复盘 Markdown 与 JSON 导出同样隐藏对手私有明细');
    window.UI.Setup.showAll=true;U.renderAll();
    ok(g.log.length===rawLen&&JSON.stringify(g.log)===rawJson&&q('#paneLog').textContent.indexOf('¥88,888')>=0,'重新开启显示对手财务明细后完整历史日志原样恢复');
  });

  step('AP 202 多人自由圈买断对手资产',function(){return true;},function(){
    OUT.push('');OUT.push('=== AP. 202 多人自由圈买断对手资产 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['收购甲','标的乙']});
    var g=window.Game.g,p0=g.players[0],p1=g.players[1];
    p0.inFT=true;p0.cash=2000000;
    Object.keys(p1.assets).forEach(function(k){p1.assets[k]=[];});
    p1.cash=5000;
    p1.assets.business.push({nm:'目标餐馆',cost:100000,cf:2000});
    p1.assets.realEstate.push({nm:'目标商铺',dp:100000,cost:300000,cf:1500,rent:2500});
    p1.assets.stocks.push({symbol:'510300',shares:1000,cost:3.5});
    p1.assets.savings.push({nm:'目标存单',principal:20000,cost:20000,rate:0.03,cf:50});
    U.renderAll();
    U.onMenu('buyout');
    ok(title().indexOf('买断对手资产')>=0&&q('[data-buyout-pick="1"]'),'202 多人自由圈打开买断面板并列出可买断目标');
    q('[data-buyout-pick="1"]').click();
    ok(title().indexOf('确认买断')>=0&&q('#modal').textContent.indexOf('¥300,000')>=0,'点击目标进入二次确认弹层并核对1.5倍报价300000');
    q('[data-cancel]').click();
    ok(title().indexOf('买断对手资产')>=0&&!p1.out&&p0.cash===2000000,'取消二次确认返回列表且不修改任何资产或现金');
    q('[data-buyout-pick="1"]').click();
    var confirmBtn=q('[data-confirm-buyout]');confirmBtn.click();
    ok(p0.cash===1700000&&p1.cash===305000&&p1.out,'确认买断扣除1.5倍报价300000，对手入账并立即出局');
    ok(p0.assets.business.some(function(x){return x.nm==='目标餐馆';})&&p0.assets.realEstate.some(function(x){return x.nm==='目标商铺';}),'企业与房产已完整转移至买方名下');
    ok(p1.assets.business.length===0&&p1.assets.realEstate.length===0&&p1.assets.stocks.length===1&&p1.assets.savings.length===1,'股票与存款仍保留在目标玩家名下');
    confirmBtn.onclick();ok(p0.cash===1700000,'重复点击买断确认按钮不二次扣款');
    window.UI.closeModal();
  });

  step('AQ 二轮01与03：同时强平逐人清偿判胜与共有灾害约束',function(){return true;},function(){
    OUT.push('');OUT.push('=== AQ. 二轮01 同时强平逐人清偿与03 共有灾害界面 ===');
    var E=window.Engine,A=window.Act,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,p0=g.players[0],p1=g.players[1];
    E.recordQuote(g,'stocks',{symbol:'300999'},17,'测试');
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});pl.cash=4820;pl.energy=100;});
    p1.assets.realEstate.push({nm:'乙可变现公寓',dp:120000,cost:200000,cf:600,rent:1000,tier:'apt'});
    E.registerProperty(g,p1,E.stampAsset(g,p1.assets.realEstate[0]));
    g.cur=0;A.openShort(g,'300999',1000);g.cur=1;A.openShort(g,'300999',1000);g.cur=0;
    var m12=window.DECK_MARKET_202.find(function(x){return x.id==='m12';});
    E.setPending(g,{type:'market',card:m12,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    ok(g.pending.p===0&&g.pending.amount===53180,'同时强平先激活甲的 ¥53,180 欠款弹层');
    q('[data-bankrupt]').click();q('#modal [data-ok]').click();
    window.UI.closeModal();
    ok(!g.over&&g.winner===null&&g.pending&&g.pending.p===1&&g.pending.amount===53180,'甲破产关闭复盘后不提前判乙胜，继续要求乙处理 ¥53,180 欠款');
    U.saveState();U.tryRestore();g=window.Game.g;p1=g.players[1];
    ok(!g.over&&g.pending&&g.pending.p===1&&g.pending.amount===53180,'甲破产后刷新仍保留乙的精确欠款');
    window.UiPending.showPending();
    q('[data-sellone]').click();q('[data-ok]').click();
    ok(g.over&&g.winner===1&&!E.hasPendingDebts(g)&&!g.pending,'乙变卖资产付清 ¥53,180 后才判乙获胜且无残留欠款');
    window.UI.closeModal();

    /* 03 共有灾害界面 */
    window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    g=window.Game.g;p0=g.players[0];p1=g.players[1];
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});});
    var a={nm:'独有住宅A',dp:100000,cost:200000,rent:1000,cf:700,tier:'res'};
    var b0={nm:'共有住宅B（共有）',dp:100000,cost:200000,rent:1000,cf:700,tier:'res',share:0.5,joint:true};
    var b1={nm:'共有住宅B（共有）',dp:100000,cost:200000,rent:1000,cf:700,tier:'res',share:0.5,joint:true};
    p0.assets.realEstate.push(a,b0);p1.assets.realEstate.push(b1);
    E.registerProperty(g,p0,E.stampAsset(g,a));
    var pb=E.registerProperty(g,p0,E.stampAsset(g,b0));
    E.registerProperty(g,p1,E.stampAsset(g,b1),pb.id);
    var m34=window.DECK_MARKET_202.find(function(x){return x.id==='m34';});
    E.setPending(g,{type:'market',card:m34,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    ok(qs('[data-sell]').length===1&&!!q('[data-disaster-constraint]'),'M34 界面仅展示合法共有选项B并解释为何排除A');
    q('[data-sell]').click();
    ok(p0.assets.realEstate.length===1&&p0.assets.realEstate[0].nm==='独有住宅A'&&p1.assets.realEstate.length===0&&!q('[data-ok]').disabled,'损毁共有住宅B后甲保留A且乙无需再选，市场解锁完成');
    q('[data-ok]').click();ok(!g.pending,'共有灾害结算后正常结束');
  });

  step('AR 二轮06与09：关闭重放旧回调失效与精确1元输入步进',function(){return true;},function(){
    OUT.push('');OUT.push('=== AR. 二轮06与09 旧回调失效与精确1元借款 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'101',mode:'solo',seed:42,names:['回调核对']});
    var g=window.Game.g,p=g.players[0];p.cash=10000;
    var card={id:'dd-r2',nm:'二轮额外支出',cost:2234,scale:'basic'};
    var locked={base:2234,extraBase:0,cost:2234,extraPay:0,mult:1,factor:1,kind:'basic',damp:1,lv:1,levelName:'L1',why:'',added:0};
    E.setPending(g,{type:'doodad',card:card,cost:locked});
    window.UiPending.showPending();
    var okBtn=q('#modal [data-ok]'),oldDoodadFn=okBtn.onclick;
    okBtn.click();
    var logAfterFirst=g.log.length;
    ok(p.cash===7766&&p.stats.forcedCount===1,'额外支出首次点击正常扣款至 ¥7,766');
    E.setPending(g,{type:'info',title:'后续新事件',msg:'不能被旧回调清除'});window.UiPending.showPending();
    oldDoodadFn();
    ok(p.cash===7766&&p.stats.forcedCount===1&&g.log.length===logAfterFirst&&g.pending&&g.pending.title==='后续新事件','关闭后重放旧额外支出回调不重复扣款且不清除新待办');
    E.clearPending(g);window.UI.closeModal();

    /* 09 独立菜单贷款关闭后重放旧按钮失效 + step=1 校验 */
    U.onMenu('loan');
    var loanBtn=q('#modal [data-loan]'),oldLoanFn=loanBtn.onclick;
    var snapBefore=JSON.stringify({cash:p.cash,bank:p.liabs.bank,draws:p.loanDrawRounds,loans:p.stats.loans});
    q('#modal [data-close]').click();
    oldLoanFn();
    ok(JSON.stringify({cash:p.cash,bank:p.liabs.bank,draws:p.loanDrawRounds,loans:p.stats.loans})===snapBefore,'独立菜单打开贷款并关闭后重放旧确认回调零改动');
    p.cash=1000;
    E.setPending(g,{type:'doodad',card:{id:'dd-r2b',nm:'精确补贷测试',cost:2234,scale:'basic'},cost:{base:2234,extraBase:0,cost:2234,extraPay:0,mult:1,factor:1,kind:'basic',damp:1,lv:1,levelName:'L1',why:'',added:0}});
    window.UiPending.showPending();q('[data-short-loan]').click();
    var inp=q('#loanAmt');
    ok(inp.step==='1'&&inp.value==='1234'&&inp.validity.stepMismatch===false,'借款输入框允许1元步进且 ¥1,234 原生 stepMismatch 为 false');
    var b2=q('#modal [data-loan]'),oldConfirm2=b2.onclick;
    b2.click();
    ok(p.cash===2234,'精确补贷 ¥1,234 后现金恰为 ¥2,234');
    oldConfirm2();
    ok(p.cash===2234,'确认后重放旧借款回调不二次放款');
    E.clearPending(g);window.UI.closeModal();
  });

  step('AS 二轮10：前缀同名隐私保护与行情/强平本人交接',function(){return true;},function(){
    OUT.push('');OUT.push('=== AS. 二轮10 前缀同名隐私与行情/强平交接 ===');
    var E=window.Engine,A=window.Act,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['小明','小明2'],showAll:false});
    window.UI.Setup.showAll=false;
    var g=window.Game.g,p1=g.players[1];
    p1.assets.business=[{nm:'保密独有餐厅',cost:88888,cf:1500}];
    E.log(g,'小明2 买下 小明推荐的保密独有餐厅 ¥88,888','good',p1.name,{pid:1,scope:'private'});
    U.renderAll();
    var logText=q('#paneLog').textContent;
    ok(logText.indexOf('保密独有餐厅')<0&&logText.indexOf('¥88,888')<0,'小明与小明2在关闭对手明细时不会因姓名子串匹配泄露私有日志');
    var m36=window.DECK_MARKET_202.find(function(x){return x.id==='m36';});
    E.setPending(g,{type:'market',card:m36,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    ok(q('#modal').textContent.indexOf('保密独有餐厅')<0&&!!q('[data-reveal-opponent="1"]'),'行情弹窗默认隐藏对手持仓名称与金额并提供交由本人操作入口');
    q('[data-reveal-opponent="1"]').click();
    ok(q('#modal').textContent.indexOf('保密独有餐厅')>=0&&!!q('[data-sell]'),'点击交由本人查看后可正常操作对手行情，不阻塞流程');
    q('[data-ok]').click();
    /* 强平缺口对手本人交接确认 */
    E.queueCashDebt(g,{pid:1,amount:12345,totalLoss:12345,cashUsed:0,reason:'做空强平缺口',title:'强制平仓补款',source:'short-cover'});
    E.activatePendingDebt(g);window.UiPending.showPending();
    ok(!!q('[data-debt-handover]')&&q('#modal').textContent.indexOf('¥12,345')<0,'对手强平补款默认先展示交由本人确认门禁，不泄露对手欠款与资产');
    q('[data-debt-handover]').click();
    ok(q('[data-debt-amount]')&&q('[data-debt-amount]').textContent===E.money(12345),'对手本人确认交接后正常展示缺口与补款操作');
    g.pendingDebts=[];E.clearPending(g);window.UI.Setup.showAll=true;window.UI.closeModal();
  });

  step('AT 二轮12：买断取消旧回调失效与CG15土地排除',function(){return true;},function(){
    OUT.push('');OUT.push('=== AT. 二轮12 买断取消重放与CG15土地排除 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['收购甲','地块乙'],showAll:true});
    var g=window.Game.g,p0=g.players[0],p1=g.players[1];
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});});
    p0.inFT=true;p0.cash=1000000;
    var cg15=window.DECK_CAPGAIN.find(function(x){return x.id==='cg15';});
    var landRe={nm:cg15.nm,dp:cg15.dp,cost:cg15.cost,cf:0,rent:0,capital:true,tier:cg15.tier,opProfile:cg15.opProfile};
    p1.assets.realEstate.push(landRe);E.registerProperty(g,p1,E.stampAsset(g,landRe));
    p1.assets.business.push({nm:'合规小店',cost:10000,cf:300});
    U.renderAll();U.onMenu('buyout');
    ok(q('#modal').textContent.indexOf('¥15,000')>=0&&q('#modal').textContent.indexOf('¥43,538')<0,'买断列表排除 CG15 郊区小地块，仅按企业报价 ¥15,000');
    q('[data-buyout-pick="1"]').click();
    var cbtn=q('[data-confirm-buyout]'),oldBuyoutFn=cbtn.onclick;
    q('[data-cancel]').click();
    oldBuyoutFn();
    ok(!p1.out&&p0.cash===1000000&&p1.assets.business.length===1,'取消买断后重放旧确认回调零改动');
    q('[data-buyout-pick="1"]').click();q('[data-confirm-buyout]').click();
    ok(p1.out&&p0.cash===985000&&p0.assets.business.length===1&&p0.assets.realEstate.length===0&&p1.assets.realEstate.length===1&&p1.assets.realEstate[0].nm==='郊区小地块','买断成交只转移合规企业，CG15 郊区小地块保留在乙名下');
    window.UI.closeModal();
  });

  step('AU 三轮T1：现金转账输入校验、防截断取整与旧回调失效',function(){return true;},function(){
    OUT.push('');OUT.push('=== AU. 三轮T1 现金转账弹窗与边界 ===');
    var U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,p0=g.players[0],p1=g.players[1];
    p0.cash=10000;p1.cash=500;U.renderAll();
    U.onMenu('trade');q('#modal [data-cash]').click();
    var inp=q('#cashAmt'),btn=q('#modal [data-oid="1"]');
    var badVals=['-1000','0','0.5','','10001','15000'];
    var allRejected=true;
    badVals.forEach(function(v){
      inp.value=v;btn.click();
      if(p0.cash!==10000||p1.cash!==500) allRejected=false;
    });
    ok(allRejected&&!!q('#cashAmt'),'非法与超额转账金额全部拒绝、余额不变且保留弹窗可重试');
    var oldBtnFn=btn.onclick;
    inp.value='1000';btn.click();
    ok(p0.cash===9000&&p1.cash===1500,'合法转账 ¥1,000 精确守恒（¥9,000 / ¥1,500）');
    oldBtnFn();
    ok(p0.cash===9000&&p1.cash===1500,'确认后重放旧收款人按钮回调不得二次转账');
    U.onMenu('trade');q('#modal [data-cash]').click();
    var btn2=q('#modal [data-oid="1"]'),oldFn2=btn2.onclick;
    q('#modal [data-close]').click();oldFn2();
    ok(p0.cash===9000&&p1.cash===1500,'取消关闭后重放旧收款人按钮回调不得转账');
    U.onMenu('trade');q('#modal [data-cash]').click();
    q('#cashAmt').value='1000';q('#modal [data-oid="1"]').click();
    ok(p0.cash===8000&&p1.cash===2500,'再次主动发起相同金额 ¥1,000 正常成交');
    window.UI.closeModal();
  });

  step('AV 三轮T2：休养合购禁止与失格原子拒扣不降级',function(){return true;},function(){
    OUT.push('');OUT.push('=== AV. 三轮T2 休养禁合购与原子拒扣 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,p0=g.players[0],p1=g.players[1];
    p0.cash=999999;p1.cash=765432;p0.energy=100;p1.energy=100;
    p1.pausedThisTurn=true;
    var cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    E.setPending(g,{type:'opportunity202',deal:cf1,choices:['capgain','cashflow'],flow:{version:1,cards:{cashflow:cf1},view:'deal',decision:null,marketDone:true}});
    window.UiPending.showPending();
    ok(!q('[data-jp="1"]'),'乙休养期间合购界面不提供乙作为出资人');
    window.UI.closeModal();
    p1.pausedThisTurn=false;
    window.UiPending.showPending();
    var cb=q('[data-jp="1"]'),jamt=q('[data-jamt="1"]');
    cb.checked=true;cb.dispatchEvent(new Event('change'));
    jamt.value='100000';jamt.dispatchEvent(new Event('input'));
    p1.pausedThisTurn=true;
    q('[data-buy]').click();
    ok(p0.cash===999999&&p1.cash===765432&&g.pending&&g.pending.flow&&!g.pending.flow.decision,'勾选后失去资格时整笔合购拒绝，乙仍为 ¥765,432 且不降级为甲独购');
    p1.pausedThisTurn=false;
    q('[data-buy]').click();
    ok(p1.cash===665432&&p0.cash===999999-(cf1.dp-100000)&&!g.pending,'乙恢复后合法合购成功，乙余额 ¥665,432');
    window.UI.closeModal();
  });

  step('AW 三轮T3：信息框旧确定回调不清除新待办且不触发扣款',function(){return true;},function(){
    OUT.push('');OUT.push('=== AW. 三轮T3 信息框失效回调防护 ===');
    var E=window.Engine;
    window.UI.closeModal();window.startGame({rule:'101',mode:'solo',seed:42,names:['回调甲']});
    var g=window.Game.g,p=g.players[0];p.cash=10000;
    E.setPending(g,{type:'info',ico:'ℹ️',title:'普通提示',msg:'测试信息'});
    window.UiPending.showPending();
    var oldOkBtn=q('#modal [data-ok]'),oldInfoFn=oldOkBtn.onclick;
    oldOkBtn.click();
    ok(!g.pending,'普通信息框首次确定正常关闭待办');
    var dCard={id:'dd-250',nm:'新账单250',cost:250,scale:'basic'};
    var dLocked={base:250,extraBase:0,cost:250,extraPay:0,mult:1,factor:1,kind:'basic',damp:1,lv:1,levelName:'L1',why:'',added:0};
    E.setPending(g,{type:'doodad',card:dCard,cost:dLocked});
    window.UiPending.showPending();
    oldInfoFn();
    ok(g.pending&&g.pending.type==='doodad'&&p.cash===10000,'重放旧信息框确定回调不能清除新 ¥250 账单或扣款');
    q('#modal [data-ok]').click();
    ok(!g.pending&&p.cash===9750,'使用当前合法按钮正常支付 ¥250');
    window.UI.closeModal();
  });

  step('AX 三轮T7：共享设备余额隐藏、M34约束脱敏、三人M36单人交接与M12读档重交接',function(){return true;},function(){
    OUT.push('');OUT.push('=== AX. 三轮T7 共享设备隐私与交接 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:3,seed:42,names:['甲','乙','丙'],showAll:false});
    var g=window.Game.g,p0=g.players[0],p1=g.players[1],p2=g.players[2];
    p0.cash=999999;p1.cash=87654;p2.cash=12345;
    p0.assets.business.push({nm:'甲挂售小店',cost:20000,cf:400});
    U.renderAll();
    ok(q('#playerList').textContent.indexOf('87,654')<0,'关闭对手明细时玩家栏不展示乙余额 ¥87,654');
    U.onMenu('trade');
    ok(q('#modal').textContent.indexOf('87,654')<0,'玩家间交易弹窗不展示乙余额 ¥87,654');
    q('#modal [data-cash]').click();
    ok(q('#modal').textContent.indexOf('87,654')<0,'现金转账弹窗不展示乙余额 ¥87,654');
    window.UI.closeModal();
    U.onMenu('trade');q('#modal [data-sell]').click();
    ok(q('#modal').textContent.indexOf('87,654')<0,'选择买家弹窗不展示乙余额 ¥87,654');
    window.UI.closeModal();
    var cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    E.setPending(g,{type:'opportunity202',deal:cf1,choices:['capgain','cashflow'],flow:{version:1,cards:{cashflow:cf1},view:'deal',decision:null,marketDone:true}});
    window.UiPending.showPending();
    ok(q('#modal').textContent.indexOf('87,654')<0,'合购界面不展示乙余额 ¥87,654');
    E.clearPending(g);window.UI.closeModal();

    /* 场景2：M34 约束说明不得提前泄露乙的独有住宅名 */
    g.players.forEach(function(pl){pl.assets.realEstate=[];});
    var rSolo={nm:'乙绝密独有住宅',dp:100000,cost:200000,rent:1000,cf:600,tier:'res'};
    var rSh1={nm:'乙丙共有住宅（共有）',dp:100000,cost:200000,rent:1000,cf:600,tier:'res',share:0.5,joint:true};
    var rSh2={nm:'乙丙共有住宅（共有）',dp:100000,cost:200000,rent:1000,cf:600,tier:'res',share:0.5,joint:true};
    p1.assets.realEstate.push(rSolo,rSh1);p2.assets.realEstate.push(rSh2);
    E.registerProperty(g,p1,E.stampAsset(g,rSolo));
    var shProp=E.registerProperty(g,p1,E.stampAsset(g,rSh1));
    E.registerProperty(g,p2,E.stampAsset(g,rSh2),shProp.id);
    var m34=window.DECK_MARKET_202.find(function(x){return x.id==='m34';});
    E.setPending(g,{type:'market',card:m34,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    ok(q('#modal').textContent.indexOf('乙绝密独有住宅')<0,'M34 交接前约束说明不得提前写出乙的独有房名');
    q('[data-reveal-opponent="1"]').click();
    ok(q('#modal').textContent.indexOf('乙绝密独有住宅')>=0&&!!q('[data-sell]'),'交由乙本人后展示完整约束并允许完成共有选择');
    q('[data-sell]').click();q('[data-ok]').click();

    /* 场景3：三人 M36 先交乙再交丙，单人交接隔离 */
    p1.assets.business=[{nm:'乙保密餐馆',cost:10000,cf:300}];
    p2.assets.business=[{nm:'丙保密书店',cost:10000,cf:300}];
    var m36=window.DECK_MARKET_202.find(function(x){return x.id==='m36';});
    E.setPending(g,{type:'market',card:m36,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    q('[data-reveal-opponent="1"]').click();
    ok(q('#modal').textContent.indexOf('乙保密餐馆')>=0&&q('#modal').textContent.indexOf('丙保密书店')<0,'M36 交给乙后只见乙项目');
    q('[data-reveal-opponent="2"]').click();
    ok(q('#modal').textContent.indexOf('丙保密书店')>=0&&q('#modal').textContent.indexOf('乙保密餐馆')<0,'M36 再交给丙后只见丙项目，清除乙上一屏授权');
    q('[data-hide-opponents]').click();
    ok(q('#modal').textContent.indexOf('丙保密书店')<0&&q('#modal').textContent.indexOf('乙保密餐馆')<0,'交回当前玩家后彻底清除临时授权');
    q('[data-ok]').click();

    /* 场景4：M12 乙欠款交接 -> 变卖 -> 自动保存 -> 重载后须重新交接 */
    Object.keys(p1.assets).forEach(function(k){p1.assets[k]=[];});
    p1.cash=0;p1.assets.stocks=[{symbol:'600036',shares:100,cost:50}];
    E.queueCashDebt(g,{pid:1,amount:53180,totalLoss:58000,cashUsed:4820,reason:'做空强平',title:'强制平仓补款',source:'short-cover'});
    E.activatePendingDebt(g);window.UiPending.showPending();
    ok(!!q('[data-debt-handover]')&&q('#modal').textContent.indexOf('53,180')<0,'M12 乙欠款首次进入先走交接门禁');
    q('[data-debt-handover]').click();
    ok(q('#modal').textContent.indexOf('53,180')>=0&&!!q('[data-sellone]'),'乙接手后可见 ¥53,180 欠款与可变卖资产');
    q('[data-sellone]').click();
    U.saveState();U.tryRestore();
    ok(!!q('[data-debt-handover]')&&q('#modal').textContent.indexOf('53,180')<0,'变卖后重新加载须重新交接，不持久化临时授权');
    q('[data-debt-handover]').click();
    var p1After=window.Game.g.players[1];
    ok(q('#modal').textContent.indexOf('53,180')>=0&&q('#modal').textContent.indexOf(E.money(53180-p1After.cash))>=0&&!q('[data-sellone]')&&q('#modal').textContent.indexOf('600036')<0,'乙再次接手后显示准确剩余应付且已变卖资产不可再卖');
    window.Game.g.pendingDebts=[];E.clearPending(window.Game.g);window.UI.Setup.showAll=true;window.UI.closeModal();
  });

  step('AY 三轮T8：贷款管家区分当前月还款与未来一年实际还款合计',function(){return true;},function(){
    OUT.push('');OUT.push('=== AY. 三轮T8 贷款管家月供与年还款 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'101',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,p=g.players[0];
    U.onMenu('loan');
    var txt=q('#modal').textContent;
    ok(txt.indexOf('¥9,500 / ¥1,990')>=0&&txt.indexOf('¥23,880')>=0,'101 双人种子42 贷款管家正确显示月收入/月还款 ¥9,500 / ¥1,990 与年还款 ¥23,880');
    window.UI.closeModal();
    p.liabs.home=1000;E.ensureLoans(p);
    var mDue=E.finance(p).loanTotal,yDue=E.settlementPlan(p).loanTotal;
    U.onMenu('loan');
    var txt2=q('#modal').textContent;
    ok(yDue<mDue*12&&txt2.indexOf(E.money(mDue))>=0&&txt2.indexOf(E.money(yDue))>=0,'年内还清场景下当前月供与未来一年实际还款分别精确显示');
    window.UI.closeModal();
  });

  step('AZ 三轮T6：终龄排名净资产与后续共有灾害账面净资产区分展示',function(){return true;},function(){
    OUT.push('');OUT.push('=== AZ. 三轮T6 终龄排名与共有灾害分开核算 ===');
    var E=window.Engine,A=window.Act,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:3,seed:42,names:['甲','乙','丙'],showAll:true});
    var g=window.Game.g,p0=g.players[0],p1=g.players[1],p2=g.players[2];
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});E.LOAN_KEYS.forEach(function(k){pl.liabs[k]=0;});E.ensureLoans(pl);});
    var b0={nm:'共有住宅B（共有）',dp:193500,cost:387000,projectDebt:193500,rent:2000,cf:1200,share:0.5,joint:true,tier:'res'};
    var b1={nm:'共有住宅B（共有）',dp:193500,cost:387000,projectDebt:193500,rent:2000,cf:1200,share:0.5,joint:true,tier:'res'};
    p0.assets.realEstate.push(b0);p1.assets.realEstate.push(b1);
    var prop=E.registerProperty(g,p0,E.stampAsset(g,b0));E.registerProperty(g,p1,E.stampAsset(g,b1),prop.id);
    p0.cash=0;p0.liabs.home=236682;p2.cash=0;p2.liabs.home=120000;p1.cash=0;p1.liabs.home=493500;
    g.players.forEach(function(pl){E.ensureLoans(pl);});
    p0.age=70;p0.settledYears=50;g.cur=0;E.endTurn(g);
    var m34=window.DECK_MARKET_202.find(function(x){return x.id==='m34';});
    E.setPending(g,{type:'market',card:m34,p:1,title:'市场行情',ico:'📈'});
    g.pending.impact=A.marketImpact(g,m34);
    A.marketSell(g,A.marketOptions(g,m34,g.pending.impact)[0]);E.clearPending(g);
    p1.age=70;p1.settledYears=50;p2.age=70;p2.settledYears=50;E.endTurn(g);E.endTurn(g);
    U.winnerModal();
    var wTxt=q('#modal').textContent;
    ok(g.over&&g.winner===0&&wTxt.indexOf('-¥43,182')>=0&&wTxt.indexOf('-¥236,682')>=0&&wTxt.indexOf('终龄排名净资产')>=0,'终局战绩判甲获胜并清晰区分终龄排名净资产 -¥43,182 与当前账面 -¥236,682');
    window.UI.closeModal();
  });

  step('BA 四轮A：共有房产三档整元出资(100k/386k/386999)与M29整套统一口径',function(){return true;},function(){
    OUT.push('');OUT.push('=== BA. 四轮A 共有房产整元步长与M29统一口径 ===');
    var E=window.Engine,A=window.Act;
    var cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    var m29=window.DECK_MARKET_202.find(function(x){return x.id==='m29';});
    var tiers=[100000,386000,386999];
    var stepOk=true,allUnified=true;
    tiers.forEach(function(bAmt){
      window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
      var g=window.Game.g,p0=g.players[0],p1=g.players[1];
      g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});pl.energy=100;});
      p0.cash=999999;p1.cash=765432;
      E.setPending(g,{type:'opportunity202',deal:cf1,choices:['capgain','cashflow'],flow:{version:1,cards:{cashflow:cf1},view:'deal',decision:null,marketDone:true}});
      window.UiPending.showPending();
      var cb=q('[data-jp="1"]'),inp=q('[data-jamt="1"]');
      if(!inp||inp.step!=='1') stepOk=false;
      cb.checked=true;cb.dispatchEvent(new Event('change'));
      inp.value=String(bAmt);inp.dispatchEvent(new Event('input'));
      q('[data-buy]').click();
      var h0=p0.assets.realEstate[0],h1=p1.assets.realEstate[0];
      var prop=E.assetMarket(g).properties[h0.propertyId];
      if(!prop||prop.referencePrice!==1290000||prop.rent!==5375) allUnified=false;
      E.setPending(g,{type:'market',card:m29,p:0,title:'市场行情',ico:'📈'});
      window.UiPending.showPending();
      q('[data-ok]').click();
      if(prop.rent!==4300||(h0.rent+h1.rent)!==4300||(h0.cf+h1.cf)!==598) allUnified=false;
    });
    ok(stepOk,'[A] 合购出资输入框同步支持整元步长 step=1');
    ok(allUnified,'[A] 三档合购出资(100k/386k/386999)在界面买入并经M29后整套参考价/租金/月净额完全一致(¥1,290,000 / ¥4,300 / ¥598)');
    window.UI.closeModal();
  });

  step('BB 四轮B：玩家一览脱敏、M36最后一家出售后中性交接页与Esc撤销授权',function(){return true;},function(){
    OUT.push('');OUT.push('=== BB. 四轮B 玩家一览脱敏与M36中性交接 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:3,seed:42,names:['甲','乙','丙'],showAll:false});
    window.UI.Setup.showAll=false;
    var g=window.Game.g,p0=g.players[0],p1=g.players[1],p2=g.players[2];
    p0.cash=123456;p1.cash=87654;p2.cash=23456;
    var y1=E.settlementPlan(p1).amount;
    U.renderAll();U.onMenu('players');
    var listModal=q('#modal'),listText=listModal.textContent,listHtml=listModal.innerHTML;
    var y1Str=E.money(y1);
    ok(listText.indexOf('87,654')<0&&listHtml.indexOf('87654')<0&&listText.indexOf(y1Str)<0&&listText.indexOf('123,456')>=0,'[B] 关闭对手明细时玩家一览不展示乙现金与年结余（含HTML/属性），甲自身数值正确');
    q('#modal [data-pid="1"]').click();
    ok(q('#modal').textContent.indexOf('87,654')<0&&q('#modal').innerHTML.indexOf('87654')<0,'[B] 从玩家一览点进乙详情仍不泄露乙现金');
    window.UI.closeModal();
    window.UI.Setup.showAll=true;U.onMenu('players');
    ok(q('#modal').textContent.indexOf('87,654')>=0,'[B] 重新开启对手明细后玩家一览正常显示乙余额');
    window.UI.closeModal();

    /* 三人 M36：乙卖掉最后一家企业(成本 ¥258,000 -> ¥567,600，现金变 ¥569,887)立即切换中性交接页 */
    window.UI.Setup.showAll=false;
    p1.cash=2287;p1.assets.business=[{nm:'乙最后企业',cost:258000,cf:2150}];
    p2.cash=33333;p2.assets.business=[{nm:'丙待售企业',cost:10000,cf:300}];
    var m36=window.DECK_MARKET_202.find(function(x){return x.id==='m36';});
    E.setPending(g,{type:'market',card:m36,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    q('[data-reveal-opponent="1"]').click();
    ok(q('#modal').textContent.indexOf('乙最后企业')>=0,'[B] 乙接手M36后可见本人待售企业');
    q('[data-sell]').click();
    var neutralTxt=q('#modal').textContent;
    ok(p1.cash===569887&&!!q('[data-neutral-handover]')&&neutralTxt.indexOf('569,887')<0&&!!q('[data-reveal-opponent="2"]')&&!!q('[data-hide-opponents]')&&p2.assets.business.length===1,'[B] 乙卖出最后一家后立即切入中性交接页，隐藏 ¥569,887、保留交丙/交回入口且不代卖丙企业');
    q('[data-reveal-opponent="2"]').click();
    ok(q('#modal').textContent.indexOf('丙待售企业')>=0&&q('#modal').textContent.indexOf('569,887')<0,'[B] 交丙后只见丙企业且绝不见乙上一屏金额');
    /* Esc / 遮罩撤销临时交接授权 */
    window.UI.requestClose();
    ok(q('#modal').textContent.indexOf('丙待售企业')<0&&q('#modal').textContent.indexOf('33,333')<0,'[B] 遮罩/Esc 触发 requestClose 立即撤销M36临时授权并隐藏对手明细');
    q('[data-ok]').click();

    /* M12 强平缺口交接后 Esc 撤销 */
    E.queueCashDebt(g,{pid:1,amount:53180,totalLoss:58000,cashUsed:4820,reason:'强平',title:'强制平仓补款',source:'short-cover'});
    E.activatePendingDebt(g);window.UiPending.showPending();
    q('[data-debt-handover]').click();
    ok(q('#modal').textContent.indexOf('53,180')>=0,'[B] 乙确认强平交接后可见缺口');
    window.UI.requestClose();
    ok(!!q('[data-debt-handover]')&&q('#modal').textContent.indexOf('53,180')<0,'[B] 强平交接下 Esc/遮罩立即撤销授权回到交接门禁');
    g.pendingDebts=[];E.clearPending(g);window.UI.Setup.showAll=true;window.UI.closeModal();
  });

  step('BC 四轮C：机会转让失败连点零痕迹与补足现金后重试成功',function(){return true;},function(){
    OUT.push('');OUT.push('=== BC. 四轮C 机会转让失败无痕与重试成功 ===');
    var E=window.Engine;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:false});
    window.UI.Setup.showAll=false;
    var g=window.Game.g,p0=g.players[0],p1=g.players[1];
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});pl.energy=100;});
    p0.cash=10000;p1.cash=87654;
    var cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    var m36=window.DECK_MARKET_202.find(function(x){return x.id==='m36';});
    E.setPending(g,{type:'opportunity202',deal:cf1,market:m36,choices:['capgain','cashflow'],flow:{version:1,cards:{cashflow:cf1},view:'deal',decision:null,marketDone:false}});
    window.UiPending.showPending();
    var sellBtn=q('[data-sellto="1"]'),logBefore=g.log.length,msBefore=p0.milestones.length;
    q('[data-sp="1"]').value='1000';
    sellBtn.click();sellBtn.click();
    ok(p0.cash===10000&&p1.cash===87654&&p1.assets.realEstate.length===0&&p0.stats.dealsSold===0&&p0.stats.dealsSoldTotal===0&&g.log.length===logBefore&&p0.milestones.length===msBefore&&g.pending&&!g.pending.flow.decision,'[C] 乙资金不足付首付时连续点击转让两次完全零痕迹（dealsSold=0/¥0、无虚假日志与里程碑）');
    p1.cash=500000;
    var savedFn=sellBtn.onclick;
    sellBtn.click();
    ok(p0.cash===11000&&p1.cash===112000&&p1.assets.realEstate.length===1&&p0.stats.dealsSold===1&&p0.stats.dealsSoldTotal===1000&&g.pending&&g.pending.type==='market','[C] 补足乙现金至 ¥500,000 重试成功（甲 ¥11,000 / 乙 ¥112,000 / dealsSold=1），并进入未处理独立行情');
    savedFn();
    ok(p0.cash===11000&&p1.cash===112000&&p0.stats.dealsSold===1,'[C] 旧转让按钮重放无效');
    q('[data-ok]').click();window.UI.Setup.showAll=true;window.UI.closeModal();
  });

  step('BD 四轮D：合购完成并清空待办后重放旧确认回调零改动',function(){return true;},function(){
    OUT.push('');OUT.push('=== BD. 四轮D 合购旧按钮重放防护 ===');
    var E=window.Engine;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,p0=g.players[0],p1=g.players[1];
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});pl.cash=1000000;pl.energy=100;});
    var cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    E.setPending(g,{type:'opportunity202',deal:cf1,choices:['capgain','cashflow'],flow:{version:1,cards:{cashflow:cf1},view:'deal',decision:null,marketDone:true}});
    window.UiPending.showPending();
    q('[data-jp="1"]').checked=true;q('[data-jp="1"]').dispatchEvent(new Event('change'));
    q('[data-jamt="1"]').value='100000';q('[data-jamt="1"]').dispatchEvent(new Event('input'));
    var buyBtn=q('[data-buy]'),oldBuyFn=buyBtn.onclick;
    buyBtn.click();
    ok(p0.cash===713000&&p1.cash===900000&&p0.assets.realEstate.length===1&&p1.assets.realEstate.length===1&&!g.pending,'[D] 首笔合购正常落账（¥713,000 / ¥900,000）');
    oldBuyFn();
    ok(p0.cash===713000&&p1.cash===900000&&p0.assets.realEstate.length===1&&p1.assets.realEstate.length===1,'[D] 清空待办尚未换人重放旧合购回调零改动');
    window.UI.closeModal();
  });

  step('BE 四轮E：再次挂牌返回后旧确认承接按钮失效与连续同名taxaudit',function(){return true;},function(){
    OUT.push('');OUT.push('=== BE. 四轮E 再次挂牌旧按钮重放与连续同名自由圈事件 ===');
    var E=window.Engine,A=window.Act;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,p0=g.players[0];
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});pl.cash=2000000;pl.energy=100;});
    var cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    var m27=window.DECK_MARKET_202.find(function(x){return x.id==='m27';});
    var m36=window.DECK_MARKET_202.find(function(x){return x.id==='m36';});
    E.setPending(g,{type:'opportunity202',deal:cf1,choices:['capgain','cashflow'],flow:{version:1,cards:{cashflow:cf1},view:'deal',decision:null,marketDone:true}});
    A.buyDeal(g,cf1);E.clearPending(g);
    E.setPending(g,{type:'market',card:m27});g.pending.impact=A.marketImpact(g,m27);
    A.marketSell(g,A.marketOptions(g,m27,g.pending.impact)[0]);E.clearPending(g);
    g.turnNo++;
    var cashBefore=p0.cash;
    E.setPending(g,{type:'opportunity202',market:m36,choices:['capgain','cashflow'],flow:{version:1,cards:{},view:'choices',decision:null,marketDone:false}});
    window.UiPending.showPending();
    q('[data-property-market]').click();
    var staleBuyBtn=q('[data-buy-listing]'),staleBuyFn=staleBuyBtn.onclick;
    q('[data-back]').click();
    ok(!g.pending.propertyMarket&&!!q('[data-property-market]'),'[E] 点击返回后已回到投资方向选择页');
    staleBuyFn();
    ok(p0.cash===cashBefore&&p0.assets.realEstate.length===0&&E.propertyListings(g).length===1&&g.pending.type==='opportunity202','[E] 重放旧确认承接按钮不得扣 ¥580,500、增房产、改挂牌或跳入行情');
    q('[data-property-market]').click();
    q('[data-buy-listing]').click();
    ok(p0.cash===cashBefore-580500&&p0.assets.realEstate.length===1&&E.propertyListings(g).length===0,'[E] 重新进入挂牌页使用有效按钮可正常承接一次');
    q('[data-ok]').click();window.UI.closeModal();

    /* 连续两张 taxaudit ¥1,000 */
    window.startGame({rule:'202',mode:'solo',seed:42,names:['甲']});
    g=window.Game.g;p0=g.players[0];p0.inFT=true;p0.cash=10000;
    var ev=window.FT_EVENTS.taxaudit;
    E.setPending(g,{type:'ftEvent',key:'taxaudit',ev:ev,amount:1000});
    window.UiPending.showPending();
    var firstBtn=q('#modal [data-ok]'),firstFn=firstBtn.onclick;
    firstBtn.click();
    ok(p0.cash===9000&&p0.stats.forcedCount===1,'[E] 第一张 taxaudit ¥1,000 支付后余 ¥9,000');
    E.setPending(g,{type:'ftEvent',key:'taxaudit',ev:ev,amount:1000});
    window.UiPending.showPending();
    firstFn();
    ok(p0.cash===9000&&p0.stats.forcedCount===1&&g.pending&&g.pending.type==='ftEvent','[E] 重放第一张按钮不能消费第二张同名 taxaudit');
    q('#modal [data-ok]').click();
    ok(p0.cash===8000&&p0.stats.forcedCount===2&&!g.pending,'[E] 使用第二张合法按钮后余 ¥8,000、统计 2 次');
    window.UI.closeModal();
  });

  step('BF 四轮I：终龄竞赛排名 [1,1] 与 [1,3,1] 战绩及导出展示',function(){return true;},function(){
    OUT.push('');OUT.push('=== BF. 四轮I 终龄竞赛排名与并列展示 ===');
    var E=window.Engine,U=window.UiGame,Su=window.UiSummary;
    window.UI.closeModal();window.startGame({rule:'101',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g;
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});E.LOAN_KEYS.forEach(function(k){pl.liabs[k]=0;});E.ensureLoans(pl);pl.cash=1000000;pl.age=70;pl.settledYears=50;});
    E.endTurn(g);E.endTurn(g);
    U.winnerModal();
    var posEls=qs('[data-rank-pos]').map(function(el){return +el.dataset.rankPos;});
    var jsonOut=JSON.parse(Su.exportJSON(g));
    ok(q('#modal').textContent.indexOf('并列第一')>=0&&posEls.length===2&&posEls[0]===1&&posEls[1]===1&&jsonOut.players[0].rank.position===1&&jsonOut.players[1].rank.position===1,'[I] 双人 ¥1,000,000 并列战绩与导出均显示竞赛排名 [1, 1] 与并列第一');
    window.UI.closeModal();
  });

  step('BG 四轮K：贷款管家 ¥1,004 尾款月=年与按钮顺序复核',function(){return true;},function(){
    OUT.push('');OUT.push('=== BG. 四轮K 贷款管家尾款月=年与按钮顺序 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'101',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,p0=g.players[0];
    E.LOAN_KEYS.forEach(function(k){p0.liabs[k]=0;});
    p0.liabs.home=1000;E.ensureLoans(p0);
    U.onMenu('loan');
    var txt=q('#modal').textContent;
    var footBtns=qs('#modal .modal__foot button');
    var confirmIdx=footBtns.findIndex(function(b){return b.hasAttribute('data-loan');});
    var closeIdx=footBtns.findIndex(function(b){return b.hasAttribute('data-close');});
    ok(txt.indexOf('¥9,500 / ¥1,004')>=0&&txt.indexOf('未来一年实际还款合计')>=0&&txt.indexOf('¥1,004')>=0,'[K] 仅余 ¥1,004 尾款时现有月还款与未来一年实际还款合计均为 ¥1,004');
    ok(confirmIdx>=0&&closeIdx>confirmIdx,'[K] 贷款管家页脚保持确认在前、关闭在后');
    window.UI.closeModal();
    OUT.push('ROUND4_ALL_GROUPS_COMPLETE');
  });

  step('BH 五轮A：真实旧合购实体纠错与三人 ¥187k/¥100k/¥100k 估值守恒',function(){return true;},function(){
    OUT.push('');OUT.push('=== BH. 五轮A 旧合购纠错与三人尾差 ===');
    var E=window.Engine,A=window.Act,S=window.SaveState;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:3,seed:42,names:['甲','乙','丙'],showAll:true});
    var g=window.Game.g,cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    var m29=window.DECK_MARKET_202.find(function(x){return x.id==='m29';});
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});pl.cash=1000000;pl.energy=100;});
    g.decks.cashflow.draw.push(cf1);
    E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow']});
    window.UiPending.showPending();q('[data-k="cashflow"]').click();
    q('[data-jp="1"]').checked=true;q('[data-jp="1"]').dispatchEvent(new Event('change'));
    q('[data-jp="2"]').checked=true;q('[data-jp="2"]').dispatchEvent(new Event('change'));
    q('[data-jamt="1"]').value='100000';q('[data-jamt="1"]').dispatchEvent(new Event('input'));
    q('[data-jamt="2"]').value='100000';q('[data-jamt="2"]').dispatchEvent(new Event('input'));
    q('[data-buy]').click();
    var hs=g.players.map(function(pl){return pl.assets.realEstate[0];});
    var initValSum=hs.reduce(function(s,h){return s+E.propertyValue(g,h);},0);
    E.setPending(g,{type:'market',card:m29,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();q('[data-ok]').click();
    var postValSum=hs.reduce(function(s,h){return s+E.propertyValue(g,h);},0);
    var postCfSum=hs.reduce(function(s,h){return s+h.cf;},0);
    ok(initValSum===1290000&&postValSum===1083600&&postCfSum===598,'[R5-A] 三人合购 ¥187k/¥100k/¥100k 初始估值守恒 ¥1,290,000、M29 后估值 ¥1,083,600 且月净额 ¥598');
    window.UI.closeModal();
  });

  step('BI 五轮C：CG3 同标的先投资后转让与先行情后转让六组全通过',function(){return true;},function(){
    OUT.push('');OUT.push('=== BI. 五轮C 同标的股票双顺序转让 ===');
    var E=window.Engine,allOk=true;
    var specs=[['m12',75],['m09',17],['m36',13]];
    specs.forEach(function(sp){
      [false,true].forEach(function(first){
        window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:false});
        var g=window.Game.g,p0=g.players[0],p1=g.players[1];
        g.players.forEach(function(pl){pl.cash=100000;pl.energy=100;pl.assets.stocks=[];pl.shorts=[];});
        g.decks.capgain.draw.push(window.DECK_CAPGAIN.find(function(x){return x.id==='cg3';}));
        var P=E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow'],market:window.DECK_MARKET_202.find(function(x){return x.id===sp[0];})});
        window.UiPending.showPending();
        if(first){q('[data-market]').click();q('[data-ok]').click();}
        q('[data-k="capgain"]').click();
        var prevTxt=q('#needCost').textContent;
        q('[data-sellto="1"]').click();
        var st=p1.assets.stocks[0];
        if(prevTxt!==E.money(sp[1]*100)||p0.cash!==101000||p1.cash!==99000-sp[1]*100||!st||st.symbol!=='300999'||st.cost!==sp[1]||st.shares!==100||P.flow.decision!=='transferred') allOk=false;
        if(!first&&q('#modal [data-ok]')) q('#modal [data-ok]').click();
      });
    });
    ok(allOk,'[R5-C] CG3 × M12/M09/M36 先投资后转让与先行情后转让全部 6 组在界面点击成功成交且报价/持仓/余额精确一致');
    window.UI.Setup.showAll=true;window.UI.closeModal();
  });

  step('BJ 五轮D：合购请求跨恢复与重抽同卡拒旧且当次新卡可成交',function(){return true;},function(){
    OUT.push('');OUT.push('=== BJ. 五轮D 合购跨恢复与同卡新机会身份绑定 ===');
    var E=window.Engine,A=window.Act,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});pl.cash=1000000;pl.energy=100;});
    g.decks.cashflow.draw.push(cf1);
    E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow'],market:window.DECK_MARKET_202.find(function(x){return x.id==='m36';})});
    window.UiPending.showPending();q('[data-k="cashflow"]').click();
    var oldDeal=g.pending.deal,oldBuyBtn=q('[data-buy]'),oldBuyFn=oldBuyBtn.onclick;
    U.saveState();U.tryRestore();
    var gR=window.Game.g;
    oldBuyFn();
    var rejectedOldDeal=!A.buyDealJoint(gR,oldDeal,[{id:1,amt:100000}]).ok;
    q('[data-jp="1"]').checked=true;q('[data-jp="1"]').dispatchEvent(new Event('change'));
    q('[data-jamt="1"]').value='100000';q('[data-jamt="1"]').dispatchEvent(new Event('input'));
    q('[data-buy]').click();
    ok(rejectedOldDeal&&gR.players[0].cash===713000&&gR.players[1].cash===900000,'[R5-D] 恢复后旧合购按钮与旧卡对象均拒绝，当前界面按钮合法合购成功一次（¥713,000 / ¥900,000）');
    if(q('#modal [data-ok]')) q('#modal [data-ok]').click();
    window.UI.closeModal();
  });

  step('BK 五轮E：缺 pendingId 旧档自由圈税务事件恢复后可点击接受结果',function(){return true;},function(){
    OUT.push('');OUT.push('=== BK. 五轮E 缺号旧档税务事件恢复与续局防重放 ===');
    var E=window.Engine,U=window.UiGame,S=window.SaveState;
    window.UI.closeModal();window.startGame({rule:'202',mode:'solo',seed:42,names:['甲']});
    var g=window.Game.g,p=g.players[0];p.inFT=true;p.cash=20000;
    E.resolveSpace(g,p,{space:{t:'taxaudit'},deficit:0});
    var rawObj=JSON.parse(S.encode(g,{rolled:true,pendingDice:null},true));
    delete rawObj.g.pending.pendingId;
    localStorage.setItem(S.KEY,JSON.stringify(rawObj));
    window.UI.closeModal();U.tryRestore();
    var gR=window.Game.g,hasId=!!(gR.pending&&gR.pending.pendingId);
    var okBtn=q('#modal [data-ok]'),oldFn=okBtn.onclick;
    okBtn.click();
    oldFn();
    ok(hasId&&gR.players[0].cash===10000&&!gR.pending&&gR.players[0].stats.forcedCount===1,'[R5-E] 缺 pendingId 旧档恢复自动补齐编号，点击接受结果扣款 ¥10,000 清空待办且重放不二次扣款');
    window.UI.closeModal();
  });

  step('BL 五轮F：残缺空 impact 旧行情恢复后预览零写入且可正常结算',function(){return true;},function(){
    OUT.push('');OUT.push('=== BL. 五轮F 旧行情空 impact 只读预览 ===');
    var E=window.Engine,A=window.Act,S=window.SaveState;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,m36=window.DECK_MARKET_202.find(function(x){return x.id==='m36';});
    g.players[0].cash=1000000;g.players[0].assets.business=[{nm:'旧档企业',cost:258000,cf:2150}];
    E.setPending(g,{type:'market',card:m36,impact:{}});
    var gR=S.prepare(S.encode(g,{rolled:true,pendingDice:null},true)).g;
    var snapBefore=JSON.stringify(gR),nextBefore=E.assetMarket(gR).next;
    var pre=A.marketOptions(gR,m36);
    var pureOk=(JSON.stringify(gR)===snapBefore&&E.assetMarket(gR).next===nextBefore&&pre.length===1&&!A.marketSell(gR,pre[0]).ok);
    window.Game.g=gR;window.UiPending.showPending();
    q('#modal [data-sell]').click();
    ok(pureOk&&gR.players[0].cash===1567600,'[R5-F] 残缺 impact 旧档恢复后预览逐字节零写入，进入界面正式应用后点击卖出实收 ¥567,600');
    q('#modal [data-ok]').click();window.UI.closeModal();
  });

  step('BM 五轮G：M27 融资变更旧按钮拒扣且刷新重报成交 + 存档不泄漏 sessionToken',function(){return true;},function(){
    OUT.push('');OUT.push('=== BM. 五轮G 融资变更旧报价失效与存档无许可泄漏 ===');
    var E=window.Engine,A=window.Act,S=window.SaveState;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,p=g.players[0],cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';}),m27=window.DECK_MARKET_202.find(function(x){return x.id==='m27';});
    p.cash=1000000;p.energy=100;p.assets.realEstate=[];
    g.decks.cashflow.draw.push(cf1);
    E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow']});
    var d=A.chooseDeck(g,'cashflow');A.buyDeal(g,d.card);E.clearPending(g);
    E.setPending(g,{type:'market',card:m27,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    var raw=S.encode(g,{rolled:true,pendingDice:null},true);
    var noLeak=(raw.indexOf('"sessionToken"')<0&&raw.indexOf(E.sessionToken(g))<0);
    var cashBefore=p.cash;
    p.assets.realEstate[0].projectDebt=913000;
    q('#modal [data-sell]').click();
    var rejectedOld=(p.cash===cashBefore&&p.assets.realEstate.length===1&&q('#modal').textContent.indexOf('¥1,022,000')>=0);
    q('#modal [data-sell]').click();
    ok(noLeak&&rejectedOld&&p.cash===cashBefore+1022000&&p.assets.realEstate.length===0,'[R5-G] 存档零 sessionToken 泄漏；M27 融资变为 ¥913,000 后旧按钮拒扣并刷新展示 ¥1,022,000，重新点击成交一次');
    q('#modal [data-ok]').click();window.UI.closeModal();
  });

  step('BN 五轮I：真实 69→70 破产后战绩/复盘/导出均列胜者乙第 1 且甲标已出局',function(){return true;},function(){
    OUT.push('');OUT.push('=== BN. 五轮I 破产者与胜者统一排名 ===');
    var E=window.Engine,A=window.Act,U=window.UiGame,Su=window.UiSummary;
    window.UI.closeModal();window.startGame({rule:'101',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,a=g.players[0],b=g.players[1];
    g.players.forEach(function(pl){Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});E.LOAN_KEYS.forEach(function(k){pl.liabs[k]=0;});E.ensureLoans(pl);});
    b.cash=0;b.liabs.home=500000;E.ensureLoans(b);b.age=70;b.settledYears=50;b.finished=true;E.recordFinalRank(g,b,'age-settlement');
    a.age=69;a.settledAge=69;a.settledYears=49;a.joblessNeed=3;a.joblessProgress=0;E.refreshLife(g,a);a.cash=100;
    a.pos=(window.RAT_RACE.findIndex(function(s){return s.t==='paycheck';})-1+window.RAT_RACE.length)%window.RAT_RACE.length;
    var ld=E.movePlayer(g,a,1);E.resolveSpace(g,a,ld);
    A.declareBankruptcy(g,a);
    U.winnerModal();
    var wTxt=q('#modal').textContent;
    var rows=qs('#modal [data-score-player]');
    var firstPid=rows.length?+rows[0].dataset.scorePlayer:-1;
    var js=JSON.parse(Su.exportJSON(g)),md=Su.exportMarkdown(g);
    ok(g.winner===1&&firstPid===1&&wTxt.indexOf('第 null 名')<0&&wTxt.indexOf('已出局')>=0&&js.players[1].rank.position===1&&js.players[0].rank.position===null&&md.indexOf('第 null 名')<0,'[R5-I] 69→70 破产后战绩首行展示胜者乙第 1 名、甲标已出局且 JSON/Markdown 均无第 null 名');
    window.UI.closeModal();
  });

  step('BO 六轮A：CF2 三人合购 M28 界面逐份出售整元守恒 ¥2,795,000 + 旧档认输残留不覆盖 M29',function(){return true;},function(){
    OUT.push('');OUT.push('=== BO. 六轮A 共有房产出售整元守恒与认输旧档保护 ===');
    var E=window.Engine,A=window.Act,S=window.SaveState;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:3,seed:42,names:['甲','乙','丙'],showAll:true});
    var g=window.Game.g,cf2=window.DECK_CASHFLOW.find(function(x){return x.id==='cf2';}),m28=window.DECK_MARKET_202.find(function(x){return x.id==='m28';});
    g.players.forEach(function(pl){pl.cash=2000000;pl.energy=100;Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});});
    g.decks.cashflow.draw.push(cf2);
    E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow']});
    window.UiPending.showPending();
    q('#modal [data-k="cashflow"]').click();
    for(var j=1;j<3;j++){
      q('#modal [data-jp="'+j+'"]').click();
      var inp=q('#modal [data-jamt="'+j+'"]');inp.value='100001';inp.dispatchEvent(new Event('input'));
    }
    q('#modal [data-buy]').click();
    E.setPending(g,{type:'market',card:m28,p:0,title:'市场行情',ico:'📈'});
    window.UiPending.showPending();
    var vals=g.players.map(function(pl){return E.propertyValue(g,pl.assets.realEstate[0]);});
    for(var k=0;k<3;k++)q('#modal [data-sell]').click();
    var sold=g.assetMarket.trades.filter(function(t){return t.type==='卖出';}).map(function(t){return t.price;});
    var sumSold=sold.reduce(function(a,b){return a+b;},0);
    q('#modal [data-ok]').click();window.UI.closeModal();
    ok(sumSold===2795000&&vals.join(',')==='2072770,361115,361115'&&sold.join(',')==='2072770,361115,361115','[R6-A] CF2 三人合购 M28 界面逐份卖出毛价 ¥2,072,770/¥361,115/¥361,115 与估值完全守恒 ¥2,795,000');
  });

  step('BP 六轮C/S：CG4 配 M12 选 200 股明示受让 100 股及费用实时刷新，原卡不可改价且隐私不泄露余额',function(){return true;},function(){
    OUT.push('');OUT.push('=== BP. 六轮C/S 股票受让数量与费用明细及原卡保护 ===');
    var E=window.Engine,A=window.Act;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:false});
    var g=window.Game.g,cg4=window.DECK_CAPGAIN.find(function(x){return x.id==='cg4';}),m12=window.DECK_MARKET_202.find(function(x){return x.id==='m12';});
    g.players.forEach(function(pl){pl.cash=2000000;pl.energy=100;Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});});
    g.decks.capgain.draw.push(cg4);
    E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow'],market:m12});
    window.UiPending.showPending();
    q('#modal [data-market]').click();q('#modal [data-ok]').click();q('#modal [data-k="capgain"]').click();
    var imm=(Reflect.set(g.pending.deal,'price',1)===false&&g.pending.deal.price===75);
    q('#modal [data-plus]').click();
    var qtyVal=q('#modal #qty').value,needTxt=q('#modal #needCost').textContent;
    var sumEl=q('#modal [data-sell-summary="1"]');
    var sumBefore=sumEl?sumEl.textContent:'';
    var spInp=q('#modal [data-sp="1"]');
    spInp.value='0';spInp.dispatchEvent(new Event('input'));
    var sumZero=sumEl?sumEl.textContent:'';
    spInp.value='1000';spInp.dispatchEvent(new Event('input'));
    var sum1000=sumEl?sumEl.textContent:'';
    var sellRowTxt=(q('#modal [data-sellto="1"]').closest('.rowlist').innerText||'');
    var noCashLeak=(sellRowTxt.indexOf('2,000,000')<0);
    var btn=q('#modal [data-sellto="1"]');btn.click();btn.click();
    ok(imm&&qtyVal==='200'&&needTxt==='¥15,000'&&sumBefore.indexOf('100 股')>=0&&sumBefore.indexOf('¥8,500')>=0&&sumZero.indexOf('¥7,500')>=0&&sum1000.indexOf('¥8,500')>=0&&noCashLeak&&g.players[0].cash===2001000&&g.players[1].cash===1991500&&g.players[1].assets.stocks[0].shares===100,'[R6-C] CG4×M12 选 200 股明示受让 100 股与 ¥7,500+¥1,000=¥8,500 并随费用实时刷新，原卡不可改价且隐私隐藏对手余额');
    window.UI.closeModal();
  });

  step('BQ 六轮D：CF1 原卡不可原地改首付，正常界面合购成功一次且连点/旧按钮无效',function(){return true;},function(){
    OUT.push('');OUT.push('=== BQ. 六轮D 合购原卡不可改价保护 ===');
    var E=window.Engine,A=window.Act;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';});
    g.players.forEach(function(pl){pl.cash=1000000;pl.energy=100;Object.keys(pl.assets).forEach(function(k){pl.assets[k]=[];});});
    g.decks.cashflow.draw.push(cf1);
    E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow']});
    window.UiPending.showPending();
    q('#modal [data-k="cashflow"]').click();
    var card=g.pending.deal;
    var frozen=(Reflect.set(card,'dp',100001)===false&&card.dp===387000);
    var fakeRejected=(A.buyDealJoint(g,Object.assign({},card,{dp:100001}),[{id:1,amt:100000}]).ok===false);
    q('#modal [data-jp="1"]').click();
    var inp=q('#modal [data-jamt="1"]');inp.value='100000';inp.dispatchEvent(new Event('input'));
    var buyBtn=q('#modal [data-buy]');buyBtn.click();buyBtn.click();
    ok(frozen&&fakeRejected&&g.players[0].cash===713000&&g.players[1].cash===900000&&g.players[0].assets.realEstate.length===1,'[R6-D] CF1 原卡首付冻结不可改且复制篡改拒扣，界面合购一次准确扣至 ¥713,000/¥900,000');
    window.UI.closeModal();
  });

  step('BR 六轮E：_consumed=true 已付款税务待办恢复推进不卡死，未付对照正常付款且同轮新建待办不撞号',function(){return true;},function(){
    OUT.push('');OUT.push('=== BR. 六轮E 已付待办恢复清理与同轮唯一编号 ===');
    var E=window.Engine,A=window.Act,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'solo',count:1,seed:42,names:['甲'],showAll:true});
    var g=window.Game.g,p=g.players[0];p.inFT=true;p.cash=20000;
    E.resolveSpace(g,p,{space:{t:'taxaudit'},deficit:0});
    var ev=g.pending;
    A.ftEvent(g,ev.key,ev.amount,{pendingId:ev.pendingId,sessionToken:E.sessionToken(g)});
    U.saveState();var rOk=U.tryRestore();
    var afterPaidCleared=(rOk&&window.Game.g.pending===null&&window.Game.g.players[0].cash===10000&&window.Game.g.players[0].stats.forcedCount===1);
    var p2=E.setPending(window.Game.g,{type:'ftEvent',key:'taxaudit',ev:window.FT_EVENTS.taxaudit,amount:1000});
    var uniq=(p2.pendingId&&p2.pendingId!==ev.pendingId);
    window.UiPending.showPending();
    q('#modal [data-ok]').click();
    ok(afterPaidCleared&&uniq&&window.Game.g.players[0].cash===9000&&window.Game.g.players[0].stats.forcedCount===2&&window.Game.g.pending===null,'[R6-E] 已付 _consumed=true 待办恢复自动清理不卡死，同轮新事件编号唯一并成功付款一次');
    window.UI.closeModal();
  });

  step('BS 六轮F：残缺 {applied:true}/{used:{0:1}} 行情双恢复纯只读预览不增 next，正式执行后正常成交',function(){return true;},function(){
    OUT.push('');OUT.push('=== BS. 六轮F 残缺行情双恢复纯只读预览 ===');
    var E=window.Engine,A=window.Act,S=window.SaveState;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,m36=window.DECK_MARKET_202.find(function(x){return x.id==='m36';});
    g.players[0].cash=1000000;g.players[0].assets.business=[{nm:'汽车经销店',cost:258000,cf:2150}];
    E.setPending(g,{type:'market',card:m36,impact:{applied:true}});
    var gR=S.prepare(S.encode(g,{rolled:true},true)).g;
    gR=S.prepare(S.encode(gR,{rolled:true},true)).g;
    var snap0=JSON.stringify(gR),n0=gR.assetMarket.next;
    var preOpts=A.marketOptions(gR,m36);
    var pure1=(JSON.stringify(gR)===snap0&&gR.assetMarket.next===n0&&preOpts.length===1&&A.marketSell(gR,preOpts[0]).ok===false);
    var imp=A.marketImpact(gR,m36);
    var soldOk=(A.marketSell(gR,imp.options[0]).ok===true&&gR.players[0].cash===1567600);
    // 已用名额残缺对象预览 0 选项且不写字段
    var gU=window.Game.g;gU.players[0].assets.business=[{nm:'汽车经销店',cost:258000,cf:2150}];
    E.setPending(gU,{type:'opportunity202',market:m36,choices:['capgain','cashflow'],impact:{used:{0:1}}});
    A.opportunityState(gU);
    var gUR=S.prepare(S.encode(gU,{rolled:true},true)).g;
    var snapU=JSON.stringify(gUR);
    var usedOpts=A.marketOptions(gUR,m36);
    var pure2=(JSON.stringify(gUR)===snapU&&usedOpts.length===0);
    ok(pure1&&soldOk&&pure2,'[R6-F] {applied:true} 与 {used:{0:1}} 残缺行情恢复后预览逐字节纯只读，正式应用后合法成交 ¥567,600');
    window.UI.closeModal();
  });

  step('BT 六轮G：重复 holdingId 两套 CF1 恢复去重，点第二项准确卖第二套到账 ¥1,022,000 保留第一套',function(){return true;},function(){
    OUT.push('');OUT.push('=== BT. 六轮G 重复持仓号恢复去重与精准出售 ===');
    var E=window.Engine,U=window.UiGame;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g,p=g.players[0],cf1=window.DECK_CASHFLOW.find(function(x){return x.id==='cf1';}),m27=window.DECK_MARKET_202.find(function(x){return x.id==='m27';});
    p.cash=2000000;p.energy=100;p.assets.realEstate=[];
    for(var n=0;n<2;n++){
      g.decks.cashflow.draw.push(cf1);
      E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow']});
      window.UiPending.showPending();q('#modal [data-k="cashflow"]').click();q('#modal [data-buy]').click();
    }
    p.assets.realEstate[1].projectDebt=913000;
    p.assets.realEstate[1].holdingId=p.assets.realEstate[0].holdingId;
    var p0Id=p.assets.realEstate[0].propertyId;
    E.setPending(g,{type:'market',card:m27,p:0,title:'市场行情',ico:'📈'});
    U.saveState();U.tryRestore();
    var p2=window.Game.g.players[0];
    var btns=qs('#modal [data-sell]');
    var ids=btns.map(function(b){return b.dataset.sell;});
    var before=p2.cash;
    btns[1].click();
    ok(btns.length===2&&ids[0]!==ids[1]&&p2.cash-before===1022000&&p2.assets.realEstate.length===1&&p2.assets.realEstate[0].propertyId===p0Id,'[R6-G] 重复 holdingId 恢复自动去重，点击第二个出售按钮准确卖出第二套到账 ¥1,022,000 并保留第一套');
    q('#modal [data-ok]').click();window.UI.closeModal();
  });

  step('热修复：跨年共有房产日志、嵌套清偿和单人投资提示',function(){return true;},function(){
    var E=window.Engine,A=window.Act,U=window.UiGame,UI=window.UI;
    UI.closeModal();
    window.startGame({rule:'202',mode:'age',count:3,seed:42,names:['甲','乙','丙'],showAll:false});
    var g=window.Game.g;
    g.players.forEach(function(p){p.cash=1000000;p.energy=100;p.assets.realEstate=[];});
    g.decks.cashflow.draw.push(window.DECK_CASHFLOW.find(function(c){return c.id==='cf1';}));
    E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow']});
    A.buyDealJoint(g,A.chooseDeck(g,'cashflow').card,[{id:1,amt:386999}]);
    E.clearPending(g);E.endTurn(g);
    g.players[1].age=21;
    var prop=g.assetMarket.properties[g.players[1].assets.realEstate[0].propertyId];
    delete prop.wholeCost;delete prop.wholeDp;prop.rent=0;
    U.saveState();U.tryRestore();g=window.Game.g;UI.activeTab('log');
    ok(q('#paneLog').textContent.includes('旧档共有房产')&&g.players[1].assets.realEstate[0].cf===1673,'共有人能核对跨年修复日志，月租净额 ¥1,673');
    E.endTurn(g);U.renderAll();UI.activeTab('log');
    ok(g.cur===2&&!q('#paneLog').textContent.includes('旧档共有房产')&&q('#paneLog [data-masked-log]'),'非参与人看不到旧档修复日志中的房名和金额');

    UI.closeModal();
    window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    g=window.Game.g;
    var x=g.players[0];x.inFT=true;x.cash=20000;
    E.resolveSpace(g,x,{space:{t:'taxaudit'},deficit:0});
    A.ftEvent(g,g.pending.key,g.pending.amount,{sessionToken:E.sessionToken(g),pendingId:g.pending.pendingId});
    g.pending.returnPending={type:'info',title:'待确认',msg:'后续事项',p:0};
    E.queueCashDebt(g,{pid:0,amount:300});E.activatePendingDebt(g);U.saveState();U.tryRestore();
    q('#modal [data-ok]').click();g=window.Game.g;
    ok(g.players[0].cash===9700&&g.pending&&g.pending.type==='info'&&q('#modal').textContent.includes('后续事项'),'还清欠款后跳过已缴税务并显示后续确认');
    q('#modal [data-ok]').click();
    ok(!g.pending&&g.players[0].cash===9700,'确认后待办清空且不重复扣款');

    UI.closeModal();
    window.startGame({rule:'202',mode:'solo',count:1,seed:42,names:['甲'],showAll:true});
    g=window.Game.g;
    g.decks.capgain.draw.push(window.DECK_CAPGAIN.find(function(c){return c.id==='cg4';}));
    E.setPending(g,{type:'opportunity202',choices:['capgain','cashflow'],market:window.DECK_MARKET_202.find(function(c){return c.id==='m12';})});
    window.UiPending.showPending();q('#modal [data-k="capgain"]').click();
    ok(q('#modal #qty')&&!q('#modal [data-sellto]')&&!q('#modal').textContent.includes('卖给其他玩家'),'单人股票卡不显示多人转让提示和按钮');
    UI.closeModal();
  });

  step('BU 六轮I：主动认输确认框、规则说明、复盘、Markdown 与 JSON 全流程统一「不计入有效名次」',function(){return true;},function(){
    OUT.push('');OUT.push('=== BU. 六轮I 主动认输全流程统一口径 ===');
    var U=window.UiGame,Su=window.UiSummary;
    window.UI.closeModal();window.startGame({rule:'202',mode:'age',count:2,seed:42,names:['甲','乙'],showAll:true});
    var g=window.Game.g;
    var rulesEl=document.querySelector('#paneRules');var rulesTxt=rulesEl?rulesEl.textContent:'';
    U.onMenu('surrender');var dlgTxt=q('#modal .modal__body').textContent;
    q('#modal [data-ok]').click();
    var js=JSON.parse(Su.exportJSON(g)),md=Su.exportMarkdown(g);
    var allTxt=rulesTxt+dlgTxt+md;
    ok(g.players[0].out&&g.players[0].outReason==='主动认输'&&js.players[0].rank.eligible===false&&js.players[0].rank.position===null&&js.players[0].rank.of===1&&rulesTxt.indexOf('不计入有效名次')>=0&&dlgTxt.indexOf('不计入有效名次')>=0&&md.indexOf('不计入有效名次')>=0&&!/按净资产计入排名|第 null 名/.test(allTxt),'[R6-I] 规则说明、认输确认框、复盘、Markdown 与 JSON 全流程统一「不计入有效名次」且无旧文案矛盾');
    window.UI.closeModal();
    OUT.push('ROUND6_UI_COMPLETE');
    OUT.push('ROUND5_ALL_GROUPS_COMPLETE');
  });

  /* ---------------- 状态机驱动 ---------------- */
  var timer = setInterval(function(){
    if(i >= STEPS.length){
      clearInterval(timer);
      var d = document.createElement('pre'); d.id = 'DIAG'; d.textContent = OUT.join('\n');
      document.body.appendChild(d); return;
    }
    guard++;
    if(guard > 500){
      clearInterval(timer);
      var e = document.createElement('pre'); e.id = 'DIAG';
      e.textContent = OUT.join('\n') + '\n\n⛔ 卡在第 ' + (i+1) + ' 步：' + STEPS[i].desc + '（当前弹层：' + title() + '）';
      document.body.appendChild(e); return;
    }
    var s = STEPS[i];
    var ready = false;
    try{ ready = s.w(); }catch(err){ ready = true; OUT.push('   ⚠️ 等待条件抛错：' + err.message); }
    if(!ready) return;
    i++; guard = 0;
    try{ s.fn(); }catch(err){ OUT.push('   ❌ 步骤「' + s.desc + '」抛异常：' + err.message); }
  }, 60);
});
