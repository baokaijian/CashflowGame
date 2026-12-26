/* 第四批：真实开局、多职业、固定种子；只审计，不改价格。可用 --baseline <ref> 比较。 */
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),cp=require('node:child_process'),crypto=require('node:crypto');
const ROOT=path.join(__dirname,'..');
const CORE_FILES=['js/data-careers.js','js/data-board.js','js/data-cards-101.js','js/data-cards-202.js','js/engine.js','js/engine-actions.js'];
function load(ref){
  const c=vm.createContext({console});c.window=c;
  for(const file of CORE_FILES){
    vm.runInContext(ref?cp.execFileSync('git',['show',ref+':'+file],{cwd:ROOT,encoding:'utf8'}):fs.readFileSync(path.join(ROOT,file),'utf8'),c);
  }
  return c;
}
function gitSha(ref){
  try{
    return cp.execFileSync('git',['rev-parse','--verify',ref+'^{commit}'],{cwd:ROOT,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  }catch(e){
    throw Error(`无效的基线提交引用：${ref}`);
  }
}
function runBaselineInTemp(ref){
  const commit=gitSha(ref);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cashflow-baseline-'));
  try{
    fs.mkdirSync(path.join(tmp,'js'),{recursive:true});
    fs.mkdirSync(path.join(tmp,'tools'),{recursive:true});
    for(const file of [...CORE_FILES,'tools/audit-balance.js']){
      let content;
      try{ content=cp.execFileSync('git',['show',commit+':'+file],{cwd:ROOT,encoding:'utf8',stdio:['ignore','pipe','pipe']}); }
      catch(e){ throw Error(`基线提交 ${ref}（${commit.slice(0,7)}）缺少必要文件：${file}`); }
      fs.writeFileSync(path.join(tmp,file),content,'utf8');
    }
    const outFile=path.join(tmp,'baseline-out.json');
    cp.execFileSync(process.execPath,[path.join(tmp,'tools/audit-balance.js'),'--out',outFile],{cwd:tmp,encoding:'utf8',stdio:['ignore','pipe','pipe']});
    const parsed=JSON.parse(fs.readFileSync(outFile,'utf8'));
    const toolHash=crypto.createHash('sha256').update(fs.readFileSync(path.join(tmp,'tools/audit-balance.js'))).digest('hex');
    const bCtx=load(commit);
    return {
      commit,
      toolHash,
      decks:{
        market101:bCtx.DECK_MARKET_101.length,
        market202:bCtx.DECK_MARKET_202.length,
        offers:offers(bCtx).length
      },
      data:parsed
    };
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
function samples(c){
  const groups=new Map(c.CAREERS.map(x=>[x.name,[]]));
  for(let seed=20260920;[...groups.values()].some(x=>x.length<6);seed++){
    if(seed>20270920)throw Error('未能生成完整职业样本');
    const g=c.Engine.newGame({rule:'101',mode:'solo',seed});
    const list=groups.get(g.players[0].job.name);if(list.length<6)list.push(seed);
  }
  return [...groups].flatMap(([career,seeds])=>seeds.map(seed=>({career,seed})));
}
function run(c,sample,rule,policy){
  const E=c.Engine,A=c.Act,g=E.newGame({rule,mode:'solo',seed:sample.seed}),p=g.players[0];
  if(p.job.name!==sample.career)throw Error('职业样本发生改变');
  let turns=0,reward=0,ftAt=null,unresolvedNegCash=false,deadlock=false;
  let firstInvestAge=null,firstInvestTurn=null,firstDeficitAge=null,firstDeficitTurn=null;
  const trades=[],seen={};
  function markDeficit(){
    if(firstDeficitAge===null){firstDeficitAge=p.age;firstDeficitTurn=turns;}
  }
  function markInvest(){
    if(firstInvestAge===null){firstInvestAge=p.age;firstInvestTurn=turns;}
  }
  function fund(amount,target=p){
    if(target.cash>=amount)return true;
    const fill=E.loanFillPlan(g,target,amount-target.cash);
    if(fill.suggested>0)A.takeLoan(g,fill.suggested,target.id);
    for(const x of E.sellableAssets(target,g).sort((a,b)=>a.value-b.value)){
      if(target.cash>=amount)break;
      if(x.value>0)E.liquidate(g,target,x.key,x.i,x.assetId);
    }
    return target.cash>=amount;
  }
  function market(P,card,execute=true,applied=false){
    if(!applied || !E.isMarketImpactApplied(g,P,card)){
      seen[card.id]=(seen[card.id]||0)+1;
      P.impact=A.marketImpact(g,card);
      if(E.hasPendingDebts(g))E.activatePendingDebt(g);
    }
    if(E.hasPendingDebts(g))return;
    if(!execute)return;
    for(const opt of A.marketOptions(g,card,P.impact)){
      const asset=opt.kind==='realestate'?p.assets.realEstate.find(x=>x.holdingId===opt.assetId):null;
      const plan=asset?E.propertySettlement(g,asset,opt.wholePrice):null;
      const must=['disaster','land-disaster'].includes(opt.kind);
      const sell=policy==='realize' && (plan?plan.gain>0:['business','savings','fund','stock','collectible','land'].includes(opt.kind));
      if(must||sell){
        const before=p.cash,r=A.marketSell(g,opt);
        if(r.ok&&must)break;
        if(r.ok&&asset)trades.push({card:card.id,property:asset.nm,age:p.age,heldYears:asset.heldYears,cost:asset.cost,down:asset.dp,price:plan.price,debt:plan.debt,proceeds:p.cash-before,gain:plan.gain,equityReturn:+(plan.gain/asset.dp).toFixed(4)});
      }
    }
  }
  function handle(){
    let guard=0;
    while(g.pending&&!p.out&&guard++<40){
      if(E.hasPendingDebts(g)&&!(g.pending&&g.pending.debtId))E.activatePendingDebt(g);
      const P=g.pending;
      switch(P.type){
        case 'deficit':
          markDeficit();
          if(P.debtId){
            const target=g.players[P.p];
            if(!fund(P.amount,target)||!A.payCashDebt(g,P.debtId).ok)E.declareBankruptcy(g,target);
            continue;
          }
          if(!fund(P.amount)||!A.payDeficit(g,P.amount).ok){E.declareBankruptcy(g,p);E.clearPending(g);break;}
          E.clearPending(g);if(P.landed)E.resolveSpace(g,p,{...P.landed,deficit:0});continue;
        case 'opportunity':case 'opportunity202':{
          const deck=rule==='101'?(p.cash<180000?'small':'big'):(p.cash<160000?'capgain':'cashflow');
          const r=A.chooseDeck(g,deck),d=r.card;
          if(P.market&&!P.impact)market(P,P.market,false);
          if(E.hasPendingDebts(g))continue;
          if(r.ok){
            const need=A.dealCost(g,d),reserve=Math.max(20000,E.finance(p).totalExpenses*6);
            // 两策略采用相同买入规则；realize 另买纯资本利得房产并接受当期卖出报价。
            const flow=d.kind==='savings'?d.interest:d.cf;
            let bought=false;
            if((flow>0||(policy==='realize'&&d.capital))&&p.cash-need>=reserve)bought=A.buyDeal(g,d).ok;
            else if(d.joint&&p.cash-need*.5>=reserve)bought=A.buyDealWithOrg(g,d).ok;
            if(bought)markInvest();
            else if(P.flow&&!P.flow.decision)A.decideOpportunity(g,'skipped');
          } else if(P.flow&&!P.flow.decision){
            A.decideOpportunity(g,'skipped');
          }
          if(P.market){
            market(P,P.market,true,true);
            if(E.hasPendingDebts(g))continue;
            const chk=A.canCompleteMarket(g,P);
            if(!chk.ok)throw Error('未满足市场结束条件：'+chk.msg);
            if(P.flow)P.flow.marketDone=true;
          }
          break;
        }
        case 'market':
          market(P,P.card);
          if(E.hasPendingDebts(g))continue;
          if(!A.canCompleteMarket(g,P).ok)throw Error('未满足市场结束条件：'+A.canCompleteMarket(g,P).msg);
          break;
        case 'doodad':
          if(p.cash<P.cost.cost)markDeficit();
          if(!fund(P.cost.cost)||!A.payDoodad(g,P.card,P.cost).ok)E.declareBankruptcy(g,p);
          break;
        case 'downsized':A.doDownsized(g,P.amount);break;
        case 'baby':A.addBaby(g);break;
        case 'charity':A.doCharity(g,false);break;
        case 'rest':if(p.energy<50&&p.cash>10000)A.vacation(g);break;
        case 'business':{
          const b=[...c.FT_BUSINESSES].reverse().find(b=>p.cash-b.cost>Math.max(20000,E.ftFinance(p).expense*6));
          if(b&&A.buyFTBusiness(g,b.id).ok)markInvest();
          break;
        }
        case 'dream':if(!p.dreamOwned&&P.dream.id===p.dreamIdx)A.buyDream(g);break;
        case 'ftEvent':
          if(p.cash<P.amount)markDeficit();
          if(!fund(P.amount)||!A.ftEvent(g,P.key,P.amount,{pendingId:P.pendingId,sessionToken:E.sessionToken(g)}).ok)E.declareBankruptcy(g,p);
          break;
      }
      if(!E.hasPendingDebts(g))E.clearPending(g);
    }
    if(guard>=40){deadlock=true;throw Error('待处理事件未结束');}
  }
  while(!g.over&&turns++<500){
    E.beginTurn(g);handle();
    if(p.cash<0||E.hasPendingDebts(g))unresolvedNegCash=true;
    if(p.out||g.over)break;
    if(E.isJobless(p)&&!p.pausedThisTurn&&!E.lifeComplete(g,p))A.huntJob(g);
    if(!p.pausedThisTurn&&!E.lifeComplete(g,p)){
      const dice=E.rollDice(g,E.diceCount(g,p));
      E.resolveSpace(g,p,E.movePlayer(g,p,dice.reduce((a,b)=>a+b,0)));handle();
      if(!p.out&&!g.pending&&!E.hasPendingDebts(g)&&!E.lifeComplete(g,p)&&E.escapeProgress(g,p).canEscape&&!p.inFT){
        const r=A.escapeRatRace(g);if(r.ok){reward=r.buyout;ftAt=E.ftFinance(p);}
      }
    }
    E.endTurn(g);
    if(p.cash<0)unresolvedNegCash=true;
  }
  const state=JSON.stringify({p,market:g.market,rng:g.rngState,decks:g.decks},(k,v)=>['track','trackVersion','trackLegacy','historyIncomplete'].includes(k)||typeof v==='function'?undefined:v);
  return {rule,policy,...sample,escapeAge:p.escapeAge,escapePassive:p.escapePassive,bankrupt:p.out,capped:!g.over&&!p.out,deadlock,unresolvedNegCash,endAge:p.age,turns:Math.min(turns,500),firstInvestAge,firstInvestTurn,firstDeficitAge,firstDeficitTurn,energy:p.energy,upkeep:E.energyUpkeep(p),reward,ftAt,cash:p.cash,net:E.netWorth(p),dream:p.dreamOwned,rewardCoversDream:reward>=c.DREAMS[p.dreamIdx].cost,empire:p.ftGain>=E.empireTarget(),trades,seen,
    firstTrackAge:p.track[0]?.age,trackPoints:p.track.length,digest:crypto.createHash('sha256').update(state).digest('hex')};
}
function offers(c){
  const pfEstate = c.PORTFOLIOS.flatMap(pf=>(pf.realEstate||[]).map(re=>({id:'portfolio:'+pf.nm,kind:'realestate',...re})));
  const sources={101:[...c.DECK_SMALL,...c.DECK_BIG],202:[...c.DECK_CAPGAIN,...c.DECK_CASHFLOW,...pfEstate]};
  return ['101','202'].flatMap(rule=>(rule==='101'?c.DECK_MARKET_101:c.DECK_MARKET_202).filter(x=>x.kind==='realestate').map(m=>{
    const d=sources[rule].find(x=>x.kind==='realestate'&&x.nm===m.prop);
    return {rule,id:m.id,property:m.prop,price:m.price,buyCard:d?.id||null,cost:d?.cost||null,down:d?.dp||null,equityReturn:d?+((m.price-d.cost)/d.dp).toFixed(4):null};
  }));
}
const median=a=>a.length?[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)]:null;
const statsOf=a=>a.length?{count:a.length,median:median(a),min:Math.min(...a),max:Math.max(...a)}:{count:0,median:null,min:null,max:null};
const LOW_INCOME_202=['公司文员','货运司机','汽修技师','小区保安'];
function summarizeLowIncome202(rows){
  return LOW_INCOME_202.map(career=>{
    const sub=rows.filter(x=>x.rule==='202'&&x.career===career);
    const invAges=sub.filter(x=>x.firstInvestAge!=null).map(x=>x.firstInvestAge);
    const invTurns=sub.filter(x=>x.firstInvestTurn!=null).map(x=>x.firstInvestTurn);
    const defAges=sub.filter(x=>x.firstDeficitAge!=null).map(x=>x.firstDeficitAge);
    const defTurns=sub.filter(x=>x.firstDeficitTurn!=null).map(x=>x.firstDeficitTurn);
    const investedCases=[];
    let deficitOnly=0,investOnly=0,deficitBeforeInvest=0,investBeforeDeficit=0,sameTurn=0,neither=0;
    for(const r of sub){
      const hi=r.firstInvestTurn!=null,hd=r.firstDeficitTurn!=null;
      let order='neither';
      if(!hi&&!hd){neither++;order='neither';}
      else if(hd&&!hi){deficitOnly++;order='deficitOnly';}
      else if(hi&&!hd){investOnly++;order='investOnly';}
      else if(r.firstDeficitTurn<r.firstInvestTurn){deficitBeforeInvest++;order='deficitBeforeInvest';}
      else if(r.firstInvestTurn<r.firstDeficitTurn){investBeforeDeficit++;order='investBeforeDeficit';}
      else {sameTurn++;order='sameTurn';}
      if(hi){
        investedCases.push({
          rule:r.rule,policy:r.policy,career:r.career,seed:r.seed,
          firstInvestAge:r.firstInvestAge,firstInvestTurn:r.firstInvestTurn,
          firstDeficitAge:r.firstDeficitAge,firstDeficitTurn:r.firstDeficitTurn,
          order
        });
      }
    }
    return {
      career,games:sub.length,
      escapes:sub.filter(x=>x.escapeAge!=null).length,
      bankrupt:sub.filter(x=>x.bankrupt).length,
      survivedNoEscape:sub.filter(x=>x.escapeAge==null&&!x.bankrupt).length,
      investedGames:invAges.length,neverInvested:sub.length-invAges.length,
      firstInvestAge:statsOf(invAges),firstInvestTurn:statsOf(invTurns),
      deficitGames:defAges.length,neverDeficit:sub.length-defAges.length,
      firstDeficitAge:statsOf(defAges),firstDeficitTurn:statsOf(defTurns),
      orderCounts:{deficitOnly,investOnly,deficitBeforeInvest,investBeforeDeficit,sameTurn,neither},
      investedCases
    };
  });
}
function summarize(rows){
  return ['101','202'].flatMap(rule=>['hold','realize'].map(policy=>{
    const r=rows.filter(x=>x.rule===rule&&x.policy===policy),escaped=r.filter(x=>x.escapeAge!=null);
    return {rule,policy,games:r.length,escapes:escaped.length,medianEscapeAge:median(escaped.map(x=>x.escapeAge)),bankrupt:r.filter(x=>x.bankrupt).length,capped:r.filter(x=>x.capped).length,deadlocks:r.filter(x=>x.deadlock).length,unresolvedNegCash:r.filter(x=>x.unresolvedNegCash).length,dreams:r.filter(x=>x.dream).length,empires:r.filter(x=>x.empire).length,propertySales:r.reduce((s,x)=>s+x.trades.length,0),medianNet:median(r.map(x=>x.net)),medianReward:median(escaped.map(x=>x.reward)),rewardCoversDream:escaped.filter(x=>x.rewardCoversDream).length,negativeFTAtEscape:escaped.filter(x=>x.ftAt.cashflow<0).length};
  }));
}
function audit(baseline){
  const c=load(),cases=samples(c),rows=[];
  for(const rule of ['101','202'])for(const policy of ['hold','realize'])for(const s of cases)rows.push(run(c,s,rule,policy));
  const curSummary=summarize(rows);
  const curDecks={market101:c.DECK_MARKET_101.length,market202:c.DECK_MARKET_202.length,offers:offers(c).length};
  const curToolHash=crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,'tools/audit-balance.js'))).digest('hex');
  let comparison=null;
  if(baseline){
    const base=runBaselineInTemp(baseline);
    const bData=base.data;
    const samplesMatch=JSON.stringify(bData.samples)===JSON.stringify(cases);
    const bRows=Array.isArray(bData.rows)?bData.rows:null;
    const changedOutcomes=bRows&&bRows.length===rows.length
      ? bRows.filter((x,i)=>['cash','net','escapeAge','bankrupt','capped','dream','empire','reward'].some(k=>x[k]!==rows[i][k])).length
      : null;
    const bCareers=Array.isArray(bData.careers)?bData.careers:[];
    const careerDiff=c.CAREERS.map(career=>({
      career:career.name,
      before:bCareers.filter(x=>x.career===career.name),
      after:summarize(rows.filter(x=>x.career===career.name))
    }));
    const metricNotes=[];
    if(base.toolHash!==curToolHash) metricNotes.push('基线使用对应提交自带的 tools/audit-balance.js 在独立临时目录运行，审计工具逻辑存在演进');
    if(base.decks.market101!==curDecks.market101||base.decks.market202!==curDecks.market202){
      metricNotes.push(`牌库规模变化：101 行情 ${base.decks.market101}→${curDecks.market101} 张，202 行情 ${base.decks.market202}→${curDecks.market202} 张，房产报价 ${base.decks.offers}→${curDecks.offers} 张`);
    }
    if(!bRows) metricNotes.push('基线版本输出未包含逐局 rows 明细，changedOutcomes 记为 null，已按 summary 与 careers 汇总对照');
    if(!(bData.summary&&bData.summary[0]&&'deadlocks' in bData.summary[0])){
      metricNotes.push('基线版本未单独统计 deadlocks / unresolvedNegCash / firstInvest / firstDeficit 字段');
    }
    comparison={
      baseline,
      baselineCommit:base.commit,
      isolatedExecution:true,
      samplesMatch,
      games:bData.summary.reduce((s,x)=>s+(x.games||0),0),
      toolChanged:base.toolHash!==curToolHash,
      decksBefore:base.decks,
      decksAfter:curDecks,
      metricNotes,
      changedOutcomes,
      summary:bData.summary,
      summaryAfter:curSummary,
      careers:careerDiff,
      lostOpeningBefore:bRows?bRows.filter(x=>x.firstTrackAge>20).length:null,
      lostOpeningAfter:rows.filter(x=>x.firstTrackAge>20).length
    };
  }
  return {method:'500-turn cap reported separately; 6 natural-opening seeds per career, 12 careers, 101/202, hold/realize; reserve 6 months or 20000; exact loan fill + real mandatory market rules; no options/shorts, no optimal-play claim',samples:cases,cappedCases:rows.filter(x=>x.capped).map(({rule,policy,career,seed,endAge,turns,energy,upkeep})=>({rule,policy,career,seed,endAge,turns,energy,upkeep})),offers:offers(c),summary:curSummary,lowIncome202:summarizeLowIncome202(rows),comparison,careers:c.CAREERS.flatMap(x=>summarize(rows.filter(r=>r.career===x.name)).map(s=>({career:x.name,...s}))),rows:rows.map(({seen,trades,...rest})=>({...rest,tradeCount:trades.length})),witnesses:rows.filter(x=>x.trades.length).map(({rule,policy,career,seed,trades})=>({rule,policy,career,seed,trades}))};
}
if(require.main===module){
  const args=process.argv.slice(2),i=args.indexOf('--baseline'),out=args.indexOf('--out'),result=audit(i<0?null:args[i+1]);
  if(out>=0)fs.writeFileSync(args[out+1],JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify({summary:result.summary,lowIncome202:result.lowIncome202,comparison:result.comparison?{baseline:result.comparison.baseline,baselineCommit:result.comparison.baselineCommit,samplesMatch:result.comparison.samplesMatch,toolChanged:result.comparison.toolChanged,decksBefore:result.comparison.decksBefore,decksAfter:result.comparison.decksAfter,metricNotes:result.comparison.metricNotes,changedOutcomes:result.comparison.changedOutcomes,summary:result.comparison.summary}:null,offers:result.offers},null,2));
}
module.exports={load,samples,run,offers,summarize,summarizeLowIncome202,audit};
