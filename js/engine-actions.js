/* ==========================================================================
   engine-actions.js — 玩家操作（买卡、卖出、贷款、期权、做空、交易、出圈、买断）
   ========================================================================== */
(function(){
'use strict';
const E = window.Engine;
const money = E.money;
const log = E.log;

/* ------------------------------ 支付 / 现金检查 ------------------------------ */
function canPay(p, amount){ return p.cash >= amount; }
function pay(p, amount){ p.cash -= amount; return p.cash; }
function guardAction(g, p, action){
  const reason = E.actionBlockReason(g, p, action);
  return reason ? { ok:false, msg:reason } : null;
}

/* ------------------------------ 精力校验 ------------------------------ */
/* 精力是独立于现金的第二重约束（对应现实中「有没有时间管」）。
   不足时返回一条【可执行】的提示，而不是静默失败 —— 玩家必须知道怎么恢复：
   精力靠回合自然恢复，也可以停在「起点」选择休假。 */
function energyCost(kind){
  const c = (window.ENERGY.buyCost || {})[kind];
  return typeof c === 'number' ? c : 0;
}
/* 卡片 kind → 精力成本的键。界面与逻辑共用这一份映射，
   避免「界面显示 14 点、实际只扣 10 点」这类两套口径的问题。 */
const KIND_ENERGY = { stock:'stocks', collectible:'collectibles', land:'lands', savings:'savings',
                      business:'business', realestate:'realEstate', option:'option', straddle:'option' };
function dealEnergy(card){ return energyCost(KIND_ENERGY[card && card.kind]); }
function needEnergy(p, need, what){
  const n = Math.max(0, Math.round(need || 0));
  if(!n) return { ok:true, cost:0 };
  const r = E.spendEnergy(p, n);
  if(r.ok) return { ok:true, cost:n };
  return { ok:false, cost:n, lack:r.lack,
    msg:`精力不足：${what}需要 ${r.need} 点精力（当前 ${Math.round(p.energy)}，还差 ${r.lack} 点）。` +
        `精力每回合自然恢复，也可以停在「起点」选择休假。` };
}

/* ------------------------------ 投资机会格：选择牌堆 & 买卡 ------------------------------ */
/* 考察投资机会：先付出「研究时间」（精力）才看得到项目。
   借鉴财富流的「考察费」，但真正昂贵的从来不是那 100 / 500 元，而是时间 ——
   所以这里收的是精力，而且【放弃机会也不退还】：研究过了就是沉没成本，这符合现实。 */
function opportunityState(g){
  const P=g.pending;
  if(!P||!['opportunity','opportunity202'].includes(P.type))return null;
  if(!P.flow){
    P.flow={version:1,cards:{},decision:P.purchaseDone?'bought':null,marketDone:!P.market,view:P.deal?'deal':'choices'};
    if(P.deal){
      const known=['small','big','capgain','cashflow'].find(k=>P.deal.id&&g.decks[k].draw.concat(g.decks[k].disc).some(c=>c.id===P.deal.id));
      const deck=P.deckName||P.deal.deck||known||(g.rule==='202'?'cashflow':'small');
      P.flow.cards[deck]=P.deal;P.deckName=deck;
    }
  }
  return P.flow;
}
function decideOpportunity(g,decision){
  const flow=opportunityState(g);if(!flow)return;
  if(!flow.decision)flow.decision=decision;
}
function investmentClosed(g){
  const P=g.pending,flow=P&&(P.flow||(P.returnOpportunity&&P.returnOpportunity.flow));
  return !!(flow&&flow.decision);
}
function chooseDeck(g, deckName){
  const p = E.current(g);
  const blk = guardAction(g, p, 'deal');
  if(blk) return blk;
  if(g.pending&&!['opportunity','opportunity202'].includes(g.pending.type))return {ok:false,msg:'请先返回投资选择再考察方向。'};
  const allowed=g.rule==='202'?['capgain','cashflow']:['small','big'];
  if(!allowed.includes(deckName))return {ok:false,msg:'当前规则不支持此投资方向。'};
  const flow=opportunityState(g);
  if(flow&&flow.decision)return {ok:false,msg:'本次投资已决定，请完成剩余行情事项。'};
  if(flow&&flow.cards[deckName]){
    g.pending.deal=flow.cards[deckName];g.pending.deckName=deckName;flow.view='deal';
    return {ok:true,card:g.pending.deal,energyCost:0,revisited:true};
  }
  const NAMES = { small:'小额理财', big:'大额置业', capgain:'杠杆交易', cashflow:'大额现金流' };
  const cost = (window.ENERGY.dealCost || {})[deckName] || 0;
  const en = needEnergy(p, cost, `考察「${NAMES[deckName] || deckName}」`);
  if(!en.ok) return { ok:false, msg:en.msg, lack:en.lack, need:en.cost };
  E.bump(p, 'dealsSeen');
  const card = E.drawDeal(g, deckName);
  if(g.pending) { g.pending.deal = card; g.pending.deckName = deckName; E.bindDeal(g, g.pending, card); }
  if(flow){flow.cards[deckName]=card;flow.view='deal';}
  return { ok:true, card, energyCost:cost };
}
/* 一次性拿到全部可执行的方案（含联合购买） */
function dealCost(g, card, qty){
  card=E.priceDeal(g,card);
  const q = qty || card.min || 1;
  if(card.kind === 'stock') return card.price * q;
  if(card.kind === 'collectible' && card.unit) return card.price * q;
  if(card.kind === 'option' || card.kind === 'straddle') return (card.premium||0) * 100;
  return card.dp || card.cost || 0;
}
function optionId(g){
  let id;
  do{ id='option-'+(++E.assetMarket(g).next); }while(g.players.some(p=>p.options.some(o=>o.id===id)));
  return id;
}
function sameDealFields(a, b){
  if(!a || !b) return false;
  if(a === b) return true;
  const keys = ['id','kind','nm','cost','dp','cf','rent','price','interest','capital','joint','tier','opProfile','symbol','unit','min','max','dir','strike','premium'];
  return keys.every(k=>a[k] === b[k]);
}
function sameLockedDeal(locked, incoming, g, P){
  if(!locked || !incoming) return false;
  const base = (g && P && E.lockedDealTerms) ? (E.lockedDealTerms(g, P, locked) || locked) : locked;
  if(sameDealFields(base, incoming)) return true;
  if(g){
    const priced = E.priceDeal(g, base);
    if(priced && priced !== base && sameDealFields(priced, incoming)) return true;
  }
  return false;
}
/* 所有买入使用当前考察绑定的条款和有效报价。无待办的独立模拟仍可直接使用牌库原卡。 */
function purchaseTerms(g,card){
  if(!g || !card || g.over || E.hasPendingDebts(g)) return null;
  const P=g.pending;
  if(!P){
    if(E.isBoundDeal(card)) return null;
    const original=card.id && [window.DECK_SMALL,window.DECK_BIG,window.DECK_CAPGAIN,window.DECK_CASHFLOW]
      .flat().find(c=>c.id===card.id);
    if(original && !sameLockedDeal(original,card,g,null)) return null;
    return E.priceDeal(g,original || card);
  }
  if(!['opportunity','opportunity202'].includes(P.type) || P.p!==g.cur || P.propertyMarket ||
      P.purchaseDone || investmentClosed(g) || !P.deal || (P.flow && P.flow.view==='choices' && P.deckName) ||
      !E.dealMatchesPending(g,P,card) || !sameLockedDeal(P.deal,card,g,P)) return null;
  return E.priceDeal(g,E.lockedDealTerms(g,P,P.deal));
}
function buyDeal(g, card, exec){
  const terms=purchaseTerms(g,card);
  if(!terms) return {ok:false,msg:'投资机会已变更或已结束，请重新查看当前卡片。'};
  return executePurchase(g,terms,exec);
}
function executePurchase(g,card,exec,transfer=false){
  const p = E.current(g);
  const blk = guardAction(g, p, 'deal');
  if(blk) return blk;
  exec = exec || {};
  const qty = exec.qty === undefined ? (card.min || 1) : exec.qty;
  const cost = dealCost(g, card, qty);
  if(!Number.isFinite(cost)||cost<0 || !Number.isInteger(qty)||qty<=0)
    return {ok:false,msg:'购买金额或数量无效。'};
  if((card.kind==='stock'||card.unit) && ((card.min!=null && qty<card.min)||(card.max!=null && qty>card.max)))
    return {ok:false,msg:'购买数量超出该机会的范围。'};
  if(!canPay(p, cost)) return { ok:false, msg:'现金不足，可先向银行贷款或把投资卡卖给其他玩家。' };
  /* 买入前先校验精力（筹建 / 跑手续的时间成本）—— 在扣现金之前拦下，避免扣了钱又做不成 */
  const en = needEnergy(p, dealEnergy(card), `买入「${card.nm || card.symbol || '资产'}」`);
  if(!en.ok) return { ok:false, msg:en.msg, lack:en.lack, need:en.cost };
  pay(p, cost);
  const base = card.base || card.nm || card.symbol;
  switch(card.kind){
    case 'stock':{
      const sym = E.canonicalSymbol(card.symbol);
      p.stockPrice = p.stockPrice || {}; p.stockPrice[sym] = card.price;
      addStock(p, sym, qty, card.price);
      if(!E.quoteOf(g,'stocks',{symbol:sym})) E.recordQuote(g,'stocks',{symbol:sym},card.price,'最近买入价');
      log(g, `${p.name} 以 ${money(card.price)}/股 买入 ${sym} ${qty} 股，支出 ${money(cost)}`, 'info', p.name);
      break;
    }
    case 'collectible':
      if(card.unit){ addCollectible(p, card.nm, qty, card.price); p.collectPrice = card.price;
        if(!E.quoteOf(g,'collectibles',card)) E.recordQuote(g,'collectibles',card,card.price,'最近买入价');
        log(g, `${p.name} 买入 ${card.nm} ${qty} 单位，支出 ${money(cost)}`, 'info', p.name); }
      else { addCollectible(p, card.nm, 1, card.cost);
        log(g, `${p.name} 买入 ${card.nm}，支出 ${money(cost)}`, 'info', p.name); }
      break;
    case 'land':
      p.assets.lands.push({ nm:card.nm, cost });
      log(g, `${p.name} 买入 ${card.nm}，支出 ${money(cost)}`, 'info', p.name);
      break;
    case 'savings':
      p.assets.savings.push({ nm:card.nm, cost, interest:card.interest });
      log(g, `${p.name} 认购 ${card.nm}，支出 ${money(cost)}，月现金流 +${money(card.interest)}`, 'good', p.name);
      break;
    case 'business':
      p.assets.business.push({ nm:card.nm, opProfile:card.opProfile, tier:card.tier, cost, cf:card.cf });
      log(g, `${p.name} 投资 ${card.nm}，支出 ${money(cost)}，月现金流 +${money(card.cf)}`, 'good', p.name);
      break;
    case 'realestate':{
      const share = 1; // 份额买入走机构 / 联合购买 / 再挂牌专用入口。
      const item = { nm:card.nm, capital:!!card.capital, opProfile:card.opProfile, tier:card.tier, dp:cost, cost:card.cost, cf:Math.round(card.cf*share), rent:card.capital?0:(card.rent||0), share, joint:!!(exec.partners&&exec.partners.length) };
      p.assets.realEstate.push(item);
      E.registerProperty(g, p, item, null, { wholeCost:card.cost, wholeDp:cost, rent:card.capital?0:(card.rent||0), capital:!!card.capital });
      log(g, `${p.name} 买入 ${card.nm}，首付 ${money(cost)}，月现金流 +${money(Math.round(card.cf*share))}`, 'good', p.name);
      break;
    }
    case 'option':{
      const sym = E.canonicalSymbol(card.symbol);
      p.options.push({ id:optionId(g), symbol:sym, dir:card.dir,
        strike:card.strike, premium:card.premium, shares:100, expiresAt:g.turnNo+3, label:card.nm });
      log(g, `${p.name} 买入 ${card.nm}（权利金 ${money(cost)}，3 回合内有效）`, 'info', p.name);
      break;
    }
    case 'straddle':{
      const sym = E.canonicalSymbol(card.symbol);
      p.options.push({ id:optionId(g), symbol:sym, dir:'call',
        strike:card.strike, premium:card.premium/2, shares:100, expiresAt:g.turnNo+3, label:sym+' 跨式·看涨' });
      p.options.push({ id:optionId(g), symbol:sym, dir:'put',
        strike:card.strike, premium:card.premium/2, shares:100, expiresAt:g.turnNo+3, label:sym+' 跨式·看跌' });
      log(g, `${p.name} 建立 ${sym} 跨式期权（权利金 ${money(cost)}）`, 'info', p.name);
      break;
    }
  }
  /* ★ 给本次买入的资产打上「买入轮次」—— 抵押物折旧依赖持有年数。
     放在 switch 之后一次遍历，而不是在每个分支里手写：
     addStock / addCollectible 两个辅助函数也在此覆盖之内，漏不掉。
     stampAsset 只标记尚无 buyRound 的项，所以不会覆盖已持有资产的原始轮次。 */
  ['stocks','collectibles','lands','savings','business','realEstate']
    .forEach(k => (p.assets[k] || []).forEach(it => E.stampAsset(g, it, k)));

  const cfAdd = Math.round((card.cf || 0) * (exec.share || 1));
  E.bump(p, 'dealsBought'); E.bump(p, 'investTotal', cost); E.bump(p, 'cfGained', cfAdd);
  E.milestone(g, p, `第 ${g.round} 轮投入 ${money(cost)} 买入「${card.nm || card.symbol || '资产'}」` +
    (cfAdd ? `，月现金流 +${money(cfAdd)}` : ''), cfAdd > 0 ? 'good' : 'info');
  if(!transfer && g.pending && g.pending.p === p.id) decideOpportunity(g,'bought');
  return { ok:true, cost };
}
function addStock(p, symbol, shares, price){
  const sym = E.canonicalSymbol(symbol);
  const ex = p.assets.stocks.find(s=>E.canonicalSymbol(s.symbol)===sym);
  if(ex){ ex.symbol = sym; ex.cost = Math.round((ex.cost*ex.shares + price*shares)/(ex.shares+shares)*100)/100; ex.shares += shares; }
  else p.assets.stocks.push({ symbol:sym, shares, cost:price });
}
function addCollectible(p, nm, qty, price){
  const ex = p.assets.collectibles.find(c=>c.nm===nm);
  if(ex){ ex.qty += qty; ex.cost += price*qty; }
  else p.assets.collectibles.push({ nm, qty, cost:price*qty });
}

/* ------------------------------ 投资卡转让（玩家间交易） ------------------------------ */
function sellOpportunity(g, card, buyerId, price){
  if(!g || g.over) return { ok:false, msg:'本局已结束，不能转让投资机会。' };
  if(E.hasPendingDebts(g)) return { ok:false, msg:'存在未处理的资金缺口，请先完成补款。' };
  if(E.isSolo(g) || g.players.length < 2) return { ok:false, msg:'单人模式不支持投资卡转让。' };
  if(investmentClosed(g)) return { ok:false, msg:'本次投资已决定，不能重复转让。' };
  const seller = E.current(g);
  const blk = guardAction(g, seller, 'trade');
  if(blk) return blk;
  const P = g.pending;
  if(!P || !['opportunity','opportunity202'].includes(P.type) || P.p !== seller.id || P.propertyMarket){
    return { ok:false, msg:'当前没有待决定的投资机会，不能转让。' };
  }
  if(P.flow && P.flow.view === 'choices') return { ok:false, msg:'请先选定当前投资机会卡片后再转让。' };
  if(!P.deal || !E.dealMatchesPending(g, P, card) || !sameLockedDeal(P.deal, card, g, P)){
    return { ok:false, msg:'提交的投资卡与当前待决定机会不一致，已拒绝转让。' };
  }
  if(!Number.isInteger(buyerId)) return { ok:false, msg:'受让玩家身份无效。' };
  const buyer = g.players[buyerId];
  if(!buyer || buyer.out || buyer.finished || E.lifeComplete(g, buyer) || buyer.id===seller.id) return { ok:false, msg:'请选择其他仍在行动的玩家。' };
  const buyerBlk = guardAction(g, buyer, 'deal');
  if(buyerBlk) return { ok:false, msg:`${buyer.name} 当前不可受让该机会：${buyerBlk.msg}` };
  if(typeof price !== 'number' || !Number.isSafeInteger(price) || price < 0){
    return { ok:false, msg:'转让费须为非负整数。' };
  }
  const baseTerms = (E.lockedDealTerms && E.lockedDealTerms(g, P, P.deal)) || P.deal;
  const lockedCard = E.priceDeal(g, baseTerms);
  const dCost = dealCost(g, lockedCard, lockedCard.min || 1);
  if(!Number.isFinite(dCost) || dCost < 0) return { ok:false, msg:'投资机会金额无效，无法转让。' };
  if(buyer.cash < price + dCost){
    return { ok:false, msg:`${buyer.name} 当前资金不足以支付转让费并承接该投资机会。` };
  }
  const eNeed = dealEnergy(lockedCard);
  if(Math.round(buyer.energy) < eNeed){
    return { ok:false, msg:`${buyer.name} 当前精力不足，无法承接该投资机会。` };
  }
  /* 一次性原子执行：买家实际买入成功后才记录卖方统计、里程碑与日志；任何失败均零痕迹回滚 */
  pay(buyer, price); pay(seller, -price);
  const r = buyDealFor(g, buyer, lockedCard);
  if(!r.ok){
    buyer.cash += price; seller.cash -= price;
    return { ok:false, msg:`${buyer.name} 无力执行该机会：${r.msg}` };
  }
  E.bump(seller, 'dealsSold'); E.bump(seller, 'dealsSoldTotal', price);
  E.milestone(g, seller, `第 ${g.round} 轮把投资卡「${lockedCard.nm || lockedCard.symbol || '投资机会'}」以 ${money(price)} 转让给 ${buyer.name}，换取现金`, 'good');
  log(g, `${buyer.name} 以 ${money(price)} 向 ${seller.name} 购买投资卡【${lockedCard.nm||lockedCard.symbol||'投资机会'}】`, 'info', seller.name, { scope:'shared', participants:[seller.id, buyer.id], pid:seller.id });
  if(P.flow) decideOpportunity(g, 'transferred'); else E.clearPending(g);
  return { ok:true, price, dealCost:r.cost };
}
/* 让指定玩家执行某张卡（供机会转让使用） */
function buyDealFor(g, p, card){
  const bak = g.cur; g.cur = p.id;
  try{
    return executePurchase(g, card, {}, true);
  }finally{
    g.cur = bak;
  }
}

/* ------------------------------ 行情卡结算 ------------------------------ */
function marketBusinessLimit(card){
  if(!card || card.kind !== 'business') return Infinity;
  if(Number.isInteger(card.maxPerPlayer) && card.maxPerPlayer > 0) return card.maxPerPlayer;
  if(['mk11','m36','m37'].includes(card.id) || (typeof card.note === 'string' && card.note.includes('择一'))) return 1;
  return Infinity;
}
function matchDisasterAsset(kind, item, card){
  return E.matchDisasterAsset(kind, item, card);
}
function ensureMarketImpact(g, impact){
  if(!impact) return null;
  if(!impact.id) impact.id = 'mkt-' + (++E.assetMarket(g).next);
  if(!impact.used || typeof impact.used !== 'object') impact.used = {};
  if(!impact.disaster || typeof impact.disaster !== 'object') impact.disaster = { resolved:{}, destroyedProperties:[], exemptions:{} };
  if(!impact.disaster.resolved || typeof impact.disaster.resolved !== 'object') impact.disaster.resolved = {};
  if(!impact.disaster.exemptions || typeof impact.disaster.exemptions !== 'object') impact.disaster.exemptions = {};
  if(!Array.isArray(impact.disaster.destroyedProperties)) impact.disaster.destroyedProperties = [];
  if(!Array.isArray(impact.shortfalls)) impact.shortfalls = [];
  return impact;
}
function activeMarketContext(g, createIfMissing){
  const P = g && g.pending;
  if(!P || !g || g.over) return null;
  if(P.type === 'market' && P.card && !P._completed){
    if(!createIfMissing) return { pending:P, card:P.card, impact:P.impact || null };
    if(!P.impact) P.impact = ensureMarketImpact(g, { forced:[], shortfalls:[], options:[], note:'', applied:false });
    return { pending:P, card:P.card, impact:ensureMarketImpact(g, P.impact) };
  }
  if(P.type === 'opportunity202' && P.market && !(P.flow && P.flow.marketDone)){
    if(!createIfMissing) return { pending:P, card:P.market, impact:P.impact || null };
    if(!P.impact) P.impact = ensureMarketImpact(g, { forced:[], shortfalls:[], options:[], note:'', applied:false });
    return { pending:P, card:P.market, impact:ensureMarketImpact(g, P.impact) };
  }
  return null;
}
function sameMarketCard(a, b){
  if(!a || !b) return false;
  if(a === b) return true;
  if((a.id || '') !== (b.id || '')) return false;
  return a.kind === b.kind && a.symbol === b.symbol && a.prop === b.prop && a.target === b.target
    && a.price === b.price && a.rate === b.rate && a.pct === b.pct;
}

/* 强制平仓 + 租金波动 + 可交易清单（严格绑定当前活跃待处理行情，禁止无待办重放或错价篡改，单次幂等） */
function marketImpact(g, card){
  if(!g || g.over) return { ok:false, blocked:true, forced:[], shortfalls:[], options:[], note:'本局已结束，当前为只读状态，不能执行行情结算。', applied:false };
  if(!card) return { ok:false, blocked:true, forced:[], shortfalls:[], options:[], note:'', applied:false };
  if(card.kind === 'rentDelta' && (!Number.isFinite(card.pct) || card.pct < -1)){
    return { ok:false, blocked:true, forced:[], shortfalls:[], options:[], note:'租金调整比例无效，本次未执行。', applied:false };
  }
  const existingCtx = activeMarketContext(g, false);
  if(!existingCtx || !sameMarketCard(existingCtx.card, card)){
    return { ok:false, blocked:true, forced:[], shortfalls:[], options:[], note:'当前没有匹配该卡片的活跃市场行情（已结束或报价参数不一致），本次未执行。', applied:false };
  }
  const lockedCard = existingCtx.card;
  const stampMarketAssets = ()=>{
    g.players.forEach(p=>{
      if(!p || p.out || p.finished) return;
      (p.assets.realEstate || []).forEach(re=>{
        if(lockedCard.kind === 'disaster' ? matchDisasterAsset('realEstate', re, lockedCard) : (lockedCard.kind === 'realestate' && matchProp(re, lockedCard.prop))){
          propertyId(g, re);
        }
      });
      if(lockedCard.kind === 'disaster'){
        (p.assets.lands || []).forEach(l=>{ if(matchDisasterAsset('lands', l, lockedCard)) E.holdingId(g, l); });
      } else if(lockedCard.kind === 'stock'){
        const sym = E.canonicalSymbol(lockedCard.symbol);
        (p.assets.stocks || []).forEach(s=>{ if(E.canonicalSymbol(s.symbol) === sym) E.holdingId(g, s); });
      } else if(lockedCard.kind === 'business'){
        (p.assets.business || []).forEach(b=>E.holdingId(g, b));
      } else if(lockedCard.kind === 'collectible'){
        (p.assets.collectibles || []).forEach(c=>{ if(matchProp(c, lockedCard.prop)) E.holdingId(g, c); });
      } else if(lockedCard.kind === 'land'){
        (p.assets.lands || []).forEach(l=>E.holdingId(g, l));
      } else if(lockedCard.kind === 'savings'){
        ['savings','funds'].forEach(k=>(p.assets[k] || []).forEach(s=>E.holdingId(g, s)));
      }
    });
  };
  if(E.isMarketImpactApplied(g, existingCtx.pending, lockedCard)){
    const imp = ensureMarketImpact(g, existingCtx.impact);
    imp.applied = true;
    imp.gameId = g.gameId;
    imp.cardId = lockedCard.id || imp.cardId || '';
    stampMarketAssets();
    if(lockedCard.kind === 'disaster' && imp.disaster){
      const plan = E.disasterPlan(g, lockedCard, imp);
      imp.disaster.blockedReasons = plan.blockedReasons;
      imp.disaster.blockedInfo = plan.blockedInfo;
    }
    imp.options = marketOptions(g, lockedCard, imp);
    return imp;
  }
  const out = ensureMarketImpact(g, { forced:[], shortfalls:[], options:[], note:'', applied:true, gameId:g.gameId, cardId:lockedCard.id || '' });
  applyMarketQuote(g, lockedCard);
  card = lockedCard;

  /* 1) 股票报价 → 做空者强制买回平仓（亏损超出现金时登记待处理缺口，绝不产生负现金） */
  if(card.kind === 'stock'){
    const sym = E.canonicalSymbol(card.symbol);
    g.players.forEach(p=>{
      if(p.out || p.finished) return;
      const pos = p.shorts.filter(s=>E.canonicalSymbol(s.symbol)===sym);
      if(pos.length){
        let netDiff = 0;
        pos.forEach(s=>{
          const diff = (s.price - card.price) * s.shares;
          netDiff += diff;
          const txt = `${p.name} 做空 ${sym} ${s.shares} 股被强制平仓（${money(s.price)} → ${money(card.price)}），${diff>=0?'获利':'亏损'} ${money(Math.abs(diff))}`;
          out.forced.push({ pid:p.id, who:p.name, text:txt, diff, good:diff>=0 });
          log(g, txt, diff>=0?'good':'bad', p.name, { pid:p.id, scope:'private' });
        });
        p.shorts = p.shorts.filter(s=>E.canonicalSymbol(s.symbol)!==sym);
        if(netDiff >= 0){
          p.cash += netDiff;
        } else {
          const loss = Math.round(-netDiff);
          const cashUsed = Math.min(Math.max(0, p.cash), loss);
          p.cash -= cashUsed;
          const owe = loss - cashUsed;
          if(owe > 0){
            const debt = E.queueCashDebt(g, {
              pid: p.id, amount: owe, totalLoss: loss, cashUsed,
              symbol: sym, price: card.price,
              reason: `做空 ${sym} 强制平仓亏损 ${money(loss)}（已抵扣可用现金 ${money(cashUsed)}，尚缺 ${money(owe)}）`,
              title: '强制平仓补款', source: 'short-cover'
            });
            out.shortfalls.push({ debtId:debt.id, pid:p.id, name:p.name, amount:owe, totalLoss:loss, cashUsed, symbol:sym, price:card.price });
            log(g, `${p.name} 强制平仓损失 ${money(loss)}，已扣除可用现金 ${money(cashUsed)}，尚欠 ${money(owe)} 需通过借款、变卖资产或破产清算处理`, 'bad', p.name, { pid:p.id, scope:'private' });
          }
        }
      }
      p.stockPrice = p.stockPrice||{}; p.stockPrice[sym] = card.price;
    });
  }
  /* 2) 租金随市场波动（202） */
  if(card.kind === 'rentDelta'){
    if(!Number.isFinite(card.pct)||card.pct < -1){out.note='租金调整比例无效，本次未执行。';return out;}
    g.players.forEach(p=>p.assets.realEstate.forEach(re=>E.registerProperty(g,p,re)));
    /* ★ 租金与估值联动：租金下行通常意味着片区需求走弱，估值也会跟着下调 ——
       现实中这两者的相关性很强（这也是「租金回报率」能作为估值锚的原因）。
       联动强度取 MARKET.rentToValue（房价对租金的弹性小于 1：
       租金跌 20% 时房价通常不会立刻跌 20%，因为房价里还含预期与稀缺性）。 */
    const k = (window.MARKET && window.MARKET.rentToValue) || 0.8;
    E.bumpMarket(g, 'realEstate', 1 + card.pct * k);
    // 每个实体只调整一次毛租金；按实体整套计算总租金与总利息后按份额/融资分配元级尾差，避免小份额反推失真，也不将已售挂牌份额租金发给原持有人。
    const allProps = E.assetMarket(g).properties;
    Object.values(allProps).forEach(prop=>{
      if(prop.destroyed || prop.legacyIncomplete) return;
      prop.rent = prop.capital ? 0 : Math.max(0, Math.round(prop.rent * (1 + card.pct)));
    });
    const byProp = new Map();
    g.players.forEach(p=>{
      if(p.out || p.finished) return;
      p.assets.realEstate.forEach(re=>{
        const arr = byProp.get(re.propertyId) || [];
        arr.push(re);
        byProp.set(re.propertyId, arr);
      });
    });
    byProp.forEach((holders, pidProp)=>{
      const prop = allProps[pidProp];
      if(!prop) return;
      if(prop.capital){
        holders.forEach(re=>{ re.rent = 0; re.cf = 0; });
        return;
      }
      if(prop.legacyIncomplete){
        holders.forEach(re=>{
          re.rent = Math.max(0, Math.round((re.rent || 0) * (1 + card.pct)));
          re.cf = re.rent - Math.round(E.projectDebt(re) * re.financingRate);
        });
        return;
      }
      E.applyPropertyRent(holders,prop.rent);
    });
    out.note = `全体出租房产租金收入 ${card.pct>0?'+':''}${Math.round(card.pct*100)}%`
             + `，房产估值联动 ${card.pct>0?'+':''}${Math.round(card.pct*k*100)}%`;
  }
  /* 若当前 pending 就是该行情，则立刻挂接已生效的 impact 并标记 quoteRecorded。 */
  if(g.pending){
    if(g.pending.type === 'market' && sameMarketCard(g.pending.card, card)){
      g.pending.impact = out;
      g.pending.quoteRecorded = true;
    } else if(g.pending.type === 'opportunity202' && sameMarketCard(g.pending.market, card)){
      g.pending.impact = out;
      g.pending.quoteRecorded = true;
    }
  }
  /* 3) 补齐相关持仓编号并生成可执行交易清单 */
  stampMarketAssets();
  if(card.kind === 'disaster' && out.disaster){
    const plan = E.disasterPlan(g, card, out);
    out.disaster.blockedReasons = plan.blockedReasons;
    out.disaster.blockedInfo = plan.blockedInfo;
  }
  out.options = marketOptions(g, card, out);
  return out;
}

function matchProp(re, prop){
  if(!prop) return true;
  return (re.nm||'').indexOf(prop) >= 0 || (prop||'').indexOf(re.nm||'') >= 0;
}
/* 写入统一行情，不执行强平、扣款等事件副作用，可用于恢复旧 pending。 */
function applyMarketQuote(g,card){
  if(!g || g.over || !card) return;
  if(card.kind==='stock') E.recordQuote(g,'stocks',{symbol:E.canonicalSymbol(card.symbol)},card.price,'行情报价');
  const mapping={realestate:'realEstate',collectible:'collectibles',land:'lands',business:'business',savings:'savings'};
  const kind=mapping[card.kind];
  if(!kind) return;
  if(kind==='realEstate') Object.values(E.assetMarket(g).properties).forEach(prop=>{
    if(!prop.destroyed && matchProp(prop,card.prop)) E.recordQuote(g,kind,prop,card.price,'行情报价');
  });
  if(kind==='collectibles' && card.prop) E.recordQuote(g,kind,{nm:card.prop},card.price,'行情报价');
  g.players.forEach(p=>{
    if(p.out||p.finished) return;
    const kinds=kind==='savings'?['savings','funds']:[kind];
    kinds.forEach(k=>(p.assets[k]||[]).forEach(item=>{
      if((k==='realEstate'||k==='collectibles')&&!matchProp(item,card.prop)) return;
      const price=(card.kind==='business'||card.kind==='savings')?Math.round(item.cost*(card.rate==null?1:card.rate)):card.price;
      const q=E.recordQuote(g,k,item,price,'行情报价');
      if(q && (card.kind==='business'||card.kind==='savings')) q.rate=card.rate==null?1:card.rate;
    }));
  });
}
/* 交易使用持久编号定位房产，不能依赖筛选顺序或出售后会变化的数组下标。
   旧存档在首次生成行情选项时补编号；编号和序号随对局保存。 */
function propertyId(g, re){
  const p=g.players.find(player=>player.assets.realEstate.includes(re));
  E.registerProperty(g,p,re);
  return re.holdingId;
}
/* 行情卡报整套价格；cost / dp 已是本人份额，报价只在这里折算一次。 */
function propertySale(g,re, wholePrice){
  const share = re.share == null ? 1 : re.share;
  if(!Number.isFinite(share) || share < 0 || share > 1 || !Number.isFinite(wholePrice) || wholePrice < 0) return null;
  return E.propertySettlement(g,re,wholePrice);
}
const issuedMarketQuotes = new WeakMap();
// 行情生效后新加入、尚无持仓号的项目只绑定到本次预览对象。正式成交后才可写入编号。
const previewItems = new WeakMap();
function recordIssuedQuote(g, opt){
  if(!g || !opt || !opt.marketId || !opt.sessionToken || !opt.id) return;
  let map = issuedMarketQuotes.get(g);
  if(!map){ map = new Map(); issuedMarketQuotes.set(g, map); }
  const key = `${opt.marketId}|${opt.sessionToken}|${opt.id}`;
  map.set(key, Object.freeze({
    id: opt.id, pid: opt.pid, kind: opt.kind, assetId: opt.assetId || null,
    propertyId: opt.propertyId || null, optionId: opt.optionId || null,
    symbol: opt.symbol || null, assetKind: opt.assetKind || null,
    share: opt.share, wholePrice: opt.wholePrice, price: opt.price,
    debt: opt.debt, fee: opt.fee, proceeds: opt.proceeds,
    principal: opt.principal, rate: opt.rate,
    marketId: opt.marketId, gameId: opt.gameId, sessionToken: opt.sessionToken, cardId: opt.cardId || ''
  }));
}
function lookupIssuedQuote(g, opt){
  if(!g || !opt || !opt.marketId || !opt.sessionToken || !opt.id) return null;
  const map = issuedMarketQuotes.get(g);
  if(!map) return null;
  return map.get(`${opt.marketId}|${opt.sessionToken}|${opt.id}`) || null;
}
function marketOptions(g, card, impact){
  const list = [];
  if(!g || g.over || !card) return list;
  const ctx = activeMarketContext(g, false);
  const matchesCtx = !!(ctx && sameMarketCard(ctx.card, card));
  const rawImp = impact || (matchesCtx ? ctx.impact : null);
  const applied = !!(rawImp && (rawImp.applied === true || (matchesCtx && E.isMarketImpactApplied(g, ctx.pending, card))));
  /* 彻底纯只读：绝不调用 ensureMarketImpact、E.holdingId 或 propertyId，绝不向 rawImp 或 g.assetMarket 写入任何字段或推进 next。 */
  const marketId = (rawImp && rawImp.id) || null;
  const gameId = g.gameId || null;
  const sessionToken = (applied && marketId) ? E.sessionToken(g) : null;
  const bizLimit = marketBusinessLimit(card);
  const cardId = card.id || '';
  const usedMap = (rawImp && rawImp.used && typeof rawImp.used === 'object') ? rawImp.used : null;
  const peekHoldingId = (item, fallback) => {
    if(item && item.holdingId) return item.holdingId;
    return fallback;
  };
  const previewSale = (re, wholePrice) => {
    const share = re.share == null ? 1 : re.share;
    if(!Number.isFinite(share) || share < 0 || share > 1 || !Number.isFinite(wholePrice) || wholePrice < 0) return null;
    return E.propertySettlement(g, re, wholePrice);
  };
  const pushOpt = (o,item) => {
    if(matchesCtx && ctx.impact===rawImp && applied && item && !item.holdingId){
      previewItems.set(o,{item,impact:rawImp,pid:o.pid,assetId:o.assetId});
    }
    if(matchesCtx && ctx.impact===rawImp && applied && marketId && sessionToken && o.kind==='realestate') recordIssuedQuote(g, o);
    list.push(o);
  };
  if(card.kind === 'disaster'){
    const plan = E.disasterPlan(g, card, rawImp);
    plan.entities.forEach(ent=>{
      if(!plan.allowedEntityIds.has(ent.key)) return;
      const ownerNames = [...ent.owners].map(pid=>g.players[pid] ? g.players[pid].name : '').filter(Boolean);
      const sharedNote = ownerNames.length > 1 ? `（共有：${ownerNames.join('、')}，损毁后一次性计入全部共有人）` : '';
      if(ent.kind === 'disaster'){
        const first = ent.items[0];
        pushOpt({
          id:`x_${first.pid}_${first.assetId || first.ix}`, pid:first.pid, pname:ownerNames.join(' / '), ico:'💥',
          label:`${ent.label} 受灾`,
          sub:`选择该房产承受损失（资产归零；每人本轮最多损毁一处）${sharedNote}`,
          kind:'disaster', assetId:first.assetId, propertyId:ent.propertyId, entityKey:ent.key,
          owners:[...ent.owners], ix:first.ix, marketId, gameId, sessionToken, cardId, marketTurn:g.turnNo
        });
      } else {
        const first = ent.items[0];
        pushOpt({
          id:`x_${first.pid}_${first.assetId || first.ix}`, pid:first.pid, pname:first.pname, ico:'💥',
          label:`${ent.label} 受灾`,
          sub:`选择该土地承受损失（资产归零；每人本轮最多损毁一处）`,
          kind:'land-disaster', assetId:first.assetId, entityKey:ent.key,
          owners:[first.pid], ix:first.ix, marketId, gameId, sessionToken, cardId, marketTurn:g.turnNo
        });
      }
    });
    return list;
  }
  g.players.forEach(p=>{
    if(p.out || p.finished || E.isPaused(p)) return;
    switch(card.kind){
      case 'stock':{
        const sym = E.canonicalSymbol(card.symbol);
        p.assets.stocks.filter(s=>E.canonicalSymbol(s.symbol)===sym).forEach((s, ix)=>{
          const profit = (card.price - s.cost) * s.shares;
          const hid = peekHoldingId(s, `pv-s-${p.id}-${ix}`);
          pushOpt({ id:`s_${p.id}_${hid}`, pid:p.id, pname:p.name, ico:'📈',
            label:`${sym} 股票 ${s.shares} 股`, sub:`成本 ${money(s.cost)} → 现价 ${money(card.price)}（${profit>=0?'+':''}${money(profit)}）`,
            price:card.price, max:s.shares, kind:'stock', assetId:hid, symbol:sym, marketId, gameId, sessionToken, cardId, marketTurn:g.turnNo });
        });
        p.options.filter(o=>E.canonicalSymbol(o.symbol)===sym && E.optionActive(g,o)).forEach(o=>{
          const intrinsic = o.dir==='call' ? Math.max(0, card.price-o.strike) : Math.max(0, o.strike-card.price);
          pushOpt({ id:`o_${o.id}`, pid:p.id, pname:p.name, ico:'📜',
            label:o.label, sub:`行权价 ${money(o.strike)} · 现价 ${money(card.price)} · 内在价值 ${money(intrinsic*100)}`,
            kind:'option', optionId:o.id, intrinsic, marketId, gameId, sessionToken, cardId, marketTurn:g.turnNo });
        });
        break;
      }
      case 'realestate':
        p.assets.realEstate.forEach((re,ix)=>{
          if(!matchProp(re, card.prop)) return;
          const sale = previewSale(re, card.price);
          if(!sale) return;
          const assetId = peekHoldingId(re, `pv-r-${p.id}-${ix}`);
          pushOpt({ id:`r_${p.id}_${assetId}`, pid:p.id, pname:p.name, ico:'🏠',
            label:re.nm, sub:`整套报价 ${money(card.price)} · 本人份额 ${(sale.share*100).toFixed(1)}% → 本人成交款 ${money(sale.price)}；偿还项目融资 ${money(sale.debt)}，交易费用 ${money(sale.fee)}；${sale.proceeds >= 0 ? '实际收回' : '需补款'} ${money(Math.abs(sale.proceeds))}`,
            kind:'realestate', prop:re.nm, price:sale.price, wholePrice:card.price, share:sale.share, debt:sale.debt, fee:sale.fee, proceeds:sale.proceeds, propertyId:re.propertyId || null, assetId, ix, marketId, gameId, sessionToken, cardId, marketTurn:g.turnNo });
        });
        break;
      case 'business':{
        const used = usedMap ? (usedMap[p.id] || 0) : 0;
        if(used >= bizLimit) break;
        p.assets.business.forEach((b,ix)=>{
          const price = Math.round(b.cost*card.rate);
          const hid = peekHoldingId(b, `pv-b-${p.id}-${ix}`);
          pushOpt({ id:`b_${p.id}_${hid}`, pid:p.id, pname:p.name, ico:'🏪',
            label:b.nm, sub:`购入 ${money(b.cost)} → 收购价 ${money(price)}（${money(price-b.cost)}）${isFinite(bizLimit)?` · 本次限售 ${bizLimit} 家`:''}`,
            kind:'business', assetId:hid, ix, price, marketId, gameId, sessionToken, cardId, marketTurn:g.turnNo },b);
        });
        break;
      }
      case 'collectible':
        p.assets.collectibles.forEach((c,ix)=>{
          if(!matchProp(c,card.prop)) return;
          const hid = peekHoldingId(c, `pv-c-${p.id}-${ix}`);
          pushOpt({ id:`c_${p.id}_${hid}`, pid:p.id, pname:p.name, ico:'🪙',
            label:`${c.nm} × ${c.qty||1}`, sub:`成本 ${money(c.cost)} → 报价 ${money(card.price)}/单位（合计 ${money(card.price*(c.qty||1))}）`,
            kind:'collectible', assetId:hid, ix, price:card.price, max:c.qty||1, marketId, gameId, sessionToken, cardId, marketTurn:g.turnNo });
        });
        break;
      case 'land':
        p.assets.lands.forEach((l,ix)=>{
          const hid = peekHoldingId(l, `pv-l-${p.id}-${ix}`);
          pushOpt({ id:`l_${p.id}_${hid}`, pid:p.id, pname:p.name, ico:'🌾',
            label:l.nm, sub:`成本 ${money(l.cost)} → 收购价 ${money(card.price)}（${money(card.price-l.cost)}）`,
            kind:'land', assetId:hid, ix, price:card.price, marketId, gameId, sessionToken, cardId, marketTurn:g.turnNo });
        });
        break;
      case 'savings':
        ['savings','funds'].forEach(assetKind=>p.assets[assetKind].forEach((s, ix)=>{
          const rate=card.rate==null?1:card.rate,price=Math.round(s.cost*rate),assetId=peekHoldingId(s, `pv-v-${p.id}-${assetKind}-${ix}`);
          pushOpt({ id:`v_${p.id}_${assetId}`, pid:p.id, pname:p.name, ico:'🏦',
            label:s.nm, sub:`本金 ${money(s.cost)} → 到期兑现 ${money(price)}`,
            kind:'savings', assetKind, assetId, principal:s.cost, rate, marketTurn:g.turnNo, price, marketId, gameId, sessionToken, cardId },s);
        }));
        break;
    }
  });
  return list;
}

function marketPendingDisasters(g, card, impact){
  if(!card || card.kind !== 'disaster') return [];
  const plan = E.disasterPlan(g, card, impact || null);
  return plan.pendingPids.map(pid=>({ pid, name:g.players[pid] ? g.players[pid].name : '' }));
}

function canCompleteMarket(g, pending){
  if(E.hasPendingDebts(g)) return { ok:false, msg:'仍有未处理的强制平仓资金缺口，请先完成补款或清算。' };
  const P = pending || (g && g.pending);
  const card = P && (P.type === 'market' ? P.card : P.type === 'opportunity202' ? P.market : null);
  const needsForced = !!(card && (card.kind === 'stock' || card.kind === 'rentDelta' || card.kind === 'disaster'));
  if(needsForced && !E.isMarketImpactApplied(g, P, card)){
    return { ok:false, missing:[], msg:'当前行情尚未执行正式结算（强制影响尚未生效），不能跳过或完成。' };
  }
  const imp = (P && P.impact && P.impact.applied === true) ? P.impact : null;
  if(card && card.kind === 'disaster'){
    const missing = marketPendingDisasters(g, card, imp);
    if(missing.length) return { ok:false, missing, msg:`仍有玩家未选择受灾损毁的资产（${missing.map(x=>x.name).join('、')}），请先确认损失后再完成市场结算。` };
  }
  return { ok:true, missing:[] };
}

/* 执行交易（内部实现，记账统一交给下面的 marketSell 包装） */
function doMarketSell(g, opt){
  if(!opt || !g || g.over) return {ok:false,msg:'本局已结束或当前无法执行市场交易。'};
  if(E.hasPendingDebts(g)) return {ok:false,msg:'请先处理强制平仓资金缺口，再执行其他市场交易。'};
  const ctx = activeMarketContext(g, false);
  const P = ctx ? ctx.pending : null;
  const card = ctx ? ctx.card : null;
  if(!P || !card){
    return { ok:false, msg:'当前没有进行中的市场行情，旧报价已失效。' };
  }
  const isApplied = !!(ctx && ctx.impact && ctx.impact.id && E.isMarketImpactApplied(g, P, card));
  if(!isApplied){
    return { ok:false, msg:'当前行情尚未执行正式结算，预览选项不可成交。' };
  }
  if(!opt.gameId || opt.gameId !== g.gameId){
    return { ok:false, msg:'该交易选项不属于当前对局，不能跨局成交。' };
  }
  if(!opt.sessionToken || opt.sessionToken !== E.sessionToken(g)){
    return { ok:false, msg:'当前对局已恢复或会话已更新，旧操作凭据已失效，请重新查看行情。' };
  }
  const expectedMarketId = ctx.impact.id;
  if(!opt.marketId || opt.marketId !== expectedMarketId){
    return { ok:false, msg:'该交易选项已过期或不属于当前行情实例，请重新查看当前行情。' };
  }
  const kindMatch = (opt.kind === 'option' && card.kind === 'stock')
    || (opt.kind === 'land-disaster' && card.kind === 'disaster')
    || (opt.kind === card.kind);
  if(!kindMatch) return { ok:false, msg:'交易类型与当前市场行情不匹配。' };
  if(!['option','disaster','land-disaster'].includes(opt.kind) && (!Number.isFinite(opt.price)||opt.price<0))
    return {ok:false,msg:'成交金额无效，请重新查看行情。'};
  const preview = previewItems.get(opt);
  const matchesHolding = item=>preview
    ? preview.impact===ctx.impact && preview.pid===opt.pid && preview.assetId===opt.assetId &&
      preview.item===item && !item.holdingId
    : !!item.holdingId && item.holdingId===opt.assetId;
  const p = g.players[opt.pid];
  if(!p || p.out || p.finished) return { ok:false, msg:'该玩家已不能参与交易。' };
  if(!['disaster','land-disaster'].includes(opt.kind) && E.isPaused(p)){
    return { ok:false, msg:`${p.name} 处于暂停 / 休养状态，不能主动参与市场变现。` };
  }
  const getImpact = () => {
    if(!P.impact) P.impact = ensureMarketImpact(g, { id:expectedMarketId, forced:[], shortfalls:[], options:[], note:'', applied:true, gameId:g.gameId, cardId:card.id || '' });
    return ensureMarketImpact(g, P.impact);
  };
  switch(opt.kind){
    case 'stock':{
      const sym = E.canonicalSymbol(card.symbol);
      if(E.canonicalSymbol(opt.symbol) !== sym) return { ok:false, msg:'股票标的与当前行情不一致。' };
      const s = p.assets.stocks.find(x=>x.holdingId===opt.assetId && E.canonicalSymbol(x.symbol)===sym);
      if(!s) return { ok:false, msg:'该股票持仓已不存在，请重新查看行情。' };
      const realPrice = card.price;
      if(!Number.isFinite(realPrice) || realPrice < 0 || opt.price !== realPrice)
        return { ok:false, msg:'股票报价已变化，请重新查看行情。' };
      const qty = opt.qty == null ? s.shares : opt.qty;
      if(!Number.isInteger(qty) || qty <= 0 || qty > s.shares) return { ok:false, msg:'卖出股数无效。' };
      const proceeds = qty * realPrice;
      const cost = qty * s.cost;
      p.cash += proceeds; s.shares -= qty;
      if(s.shares<=0) p.assets.stocks = p.assets.stocks.filter(x=>x!==s);
      log(g, `${p.name} 卖出 ${sym} ${qty} 股，收入 ${money(proceeds)}（${proceeds-cost>=0?'资本利得':'资本亏损'} ${money(Math.abs(proceeds-cost))}）`, proceeds>=cost?'good':'bad', p.name, { pid:p.id, scope:'private' });
      return { ok:true, proceeds, text:`收入 ${money(proceeds)}` };
    }
    case 'option':{
      const sym = E.canonicalSymbol(card.symbol);
      const o = p.options.find(x=>x.id===opt.optionId);
      if(!o || E.canonicalSymbol(o.symbol) !== sym) return { ok:false, msg:'期权不存在或与当前行情不匹配。' };
      if(!E.optionActive(g, o)){
        E.expireOptions(g);
        return { ok:false, msg:'该期权已到期作废，无法行权。' };
      }
      const realIntrinsic = o.dir==='call' ? Math.max(0, card.price - o.strike) : Math.max(0, o.strike - card.price);
      if(opt.intrinsic !== realIntrinsic) return { ok:false, msg:'期权行权报价已变化，请重新查看行情。' };
      const gain = realIntrinsic * o.shares;
      p.cash += gain;
      p.options = p.options.filter(x=>x!==o);
      log(g, `${p.name} 行使 ${o.label}，获得 ${money(gain)}`, gain>0?'good':'bad', p.name, { pid:p.id, scope:'private' });
      return { ok:true, proceeds:gain, text:`行权获得 ${money(gain)}` };
    }
    case 'realestate':{
      if(!opt.assetId || typeof opt.assetId !== 'string') return { ok:false, msg:'房产持仓编号缺失，请重新查看行情。' };
      if(!opt.propertyId || typeof opt.propertyId !== 'string') return { ok:false, msg:'房产实体编号缺失，不能省略产权标识成交。' };
      const expectedOptId = `r_${p.id}_${opt.assetId}`;
      if(opt.id !== expectedOptId) return { ok:false, msg:'报价编号与目标持仓不一致，请重新查看行情。' };
      const issued = lookupIssuedQuote(g, opt);
      if(!issued) return {ok:false,msg:'本次行情尚未为该持仓出价，请刷新报价后再确认。'};
      if(issued.cardId!==(card.id || '') || issued.gameId!==g.gameId || issued.pid !== opt.pid || issued.kind !== 'realestate' || issued.assetId !== opt.assetId
          || issued.propertyId !== opt.propertyId || issued.wholePrice !== opt.wholePrice
          || issued.price !== opt.price || issued.share !== opt.share
          || issued.debt !== opt.debt || issued.fee !== opt.fee || issued.proceeds !== opt.proceeds){
        return { ok:false, msg:'交易请求与原始锁定报价不一致，已拒绝成交。' };
      }
      const matches = [];
      p.assets.realEstate.forEach((item, i)=>{ if(item && item.holdingId === opt.assetId) matches.push({ item, i }); });
      if(matches.length === 0) return { ok:false, msg:'该房产已不在名下，请重新查看行情。' };
      if(matches.length > 1) return { ok:false, msg:'检测到重复的房产持仓编号，无法唯一定位目标房产，请刷新行情后再操作。' };
      const ix = matches[0].i, re = matches[0].item;
      if(!matchProp(re, card.prop)) return { ok:false, msg:'该房产与当前收购行情不匹配。' };
      if(opt.propertyId !== re.propertyId) return { ok:false, msg:'房产实体身份与报价不一致，请重新查看行情。' };
      if(opt.wholePrice !== card.price) return { ok:false, msg:'房产整套报价已变化，请重新查看行情。' };
      const sale = propertySale(g, re, card.price);
      if(!sale || opt.price !== sale.price) return { ok:false, msg:'房产份额或报价无效。' };
      if(opt.share !== sale.share || opt.debt !== sale.debt || opt.fee !== sale.fee || opt.proceeds !== sale.proceeds){
        return { ok:false, msg:'房产项目融资、交易费用、份额或净回款已变化，请重新查看当前行情后再确认。' };
      }
      if(sale.proceeds < 0 && !canPay(p, -sale.proceeds))
        return { ok:false, msg:`售房款不足偿还项目融资，还需补款 ${money(-sale.proceeds)}，请先筹足现金。` };
      p.cash += sale.proceeds;
      E.recordPropertySale(g, p, re, sale, card.price);
      p.assets.realEstate.splice(ix,1);
      const text = `${sale.proceeds >= 0 ? '实际收回' : '补款'} ${money(Math.abs(sale.proceeds))}`;
      log(g, `${p.name} 出售 ${re.nm}：整套报价 ${money(card.price)} × 本人份额 ${(sale.share*100).toFixed(1)}% = ${money(sale.price)}，偿还项目融资 ${money(sale.debt)}、交易费用 ${money(sale.fee)}，${text}`, sale.gain>=0?'good':'bad', p.name, { pid:p.id, scope:'private' });
      return { ok:true, proceeds:sale.proceeds, text };
    }
    case 'business':{
      const bizLimit = marketBusinessLimit(card);
      const usedNow = (P.impact && P.impact.used && P.impact.used[p.id]) || 0;
      if(usedNow >= bizLimit)
        return { ok:false, msg:`本次行情每位玩家最多可出售 ${bizLimit} 家经营项目，你的名额已用完。` };
      const ix = p.assets.business.findIndex(matchesHolding);
      const b = p.assets.business[ix]; if(!b) return { ok:false, msg:'该经营项目已不在名下。' };
      const realPrice = Math.round(b.cost * card.rate);
      if(!Number.isFinite(realPrice) || realPrice < 0 || opt.price !== realPrice)
        return { ok:false, msg:'企业收购报价已变化，请重新查看行情。' };
      p.cash += realPrice;
      p.assets.business.splice(ix,1);
      const imp = getImpact();
      imp.used[p.id] = (imp.used[p.id] || 0) + 1;
      log(g, `${p.name} 出售企业 ${b.nm}，收入 ${money(realPrice)}`, 'good', p.name, { pid:p.id, scope:'private' });
      return { ok:true, proceeds:realPrice };
    }
    case 'collectible':{
      const ix = p.assets.collectibles.findIndex(x=>x.holdingId===opt.assetId);
      const c = p.assets.collectibles[ix]; if(!c || !matchProp(c, card.prop)) return { ok:false, msg:'该收藏品已不在名下或与行情不匹配。' };
      if(opt.price !== card.price) return { ok:false, msg:'收藏品报价已变化，请重新查看行情。' };
      const qty = opt.qty == null ? (c.qty||1) : opt.qty;
      if(!Number.isInteger(qty) || qty <= 0 || qty > (c.qty||1)) return { ok:false, msg:'卖出数量无效。' };
      const proceeds = card.price * qty;
      p.cash += proceeds;
      c.cost -= (c.cost/(c.qty||1))*qty; c.qty = (c.qty||1)-qty;
      if(c.qty<=0) p.assets.collectibles.splice(ix,1);
      log(g, `${p.name} 卖出 ${c.nm} ×${qty}，收入 ${money(proceeds)}`, 'good', p.name, { pid:p.id, scope:'private' });
      return { ok:true, proceeds:proceeds };
    }
    case 'land':{
      const ix = p.assets.lands.findIndex(x=>x.holdingId===opt.assetId);
      const l = p.assets.lands[ix]; if(!l) return { ok:false, msg:'该土地已不在名下。' };
      if(opt.price !== card.price) return { ok:false, msg:'土地收购报价已变化，请重新查看行情。' };
      p.cash += card.price; p.assets.lands.splice(ix,1);
      log(g, `${p.name} 出售 ${l.nm}，收入 ${money(card.price)}`, 'good', p.name, { pid:p.id, scope:'private' });
      return { ok:true, proceeds:card.price };
    }
    case 'land-disaster':{
      if(ctx.impact.disaster.resolved[p.id])
        return { ok:false, msg:'本次灾害损失已执行，不会重复损毁其他资产。' };
      const ix = p.assets.lands.findIndex(x=>x.holdingId===opt.assetId);
      const l = p.assets.lands[ix]; if(!l) return { ok:false, msg:'该土地已不在名下。' };
      const plan = E.disasterPlan(g, card, ctx.impact);
      const entKey = 'land:' + p.id + ':' + l.holdingId;
      if(!plan.allowedEntityIds.has(entKey)){
        return { ok:false, msg: plan.blockedReasons[entKey] || '该受灾土地不符合本轮约束，无法执行。' };
      }
      p.assets.lands.splice(ix,1);
      ctx.impact.disaster.resolved[p.id] = { assetId:l.holdingId, label:l.nm };
      log(g, `${p.name} 的 ${l.nm} 因灾害损毁，资产归零`, 'bad', p.name, { pid:p.id, scope:'private' });
      return { ok:true };
    }
    case 'savings':{
      // 不能让 undefined === undefined 把旧选项匹配到任意未编号的持仓。
      if(!opt.assetId || !['savings','funds'].includes(opt.assetKind))
        return {ok:false,msg:'兑付选项已过期，请重新打开行情，按当前持仓兑付。'};
      const matches=p.assets.savings.concat(p.assets.funds).filter(matchesHolding);
      if(matches.length!==1 || !p.assets[opt.assetKind].includes(matches[0]))
        return {ok:false,msg:'该持仓已兑付或编号无法唯一对应，请重新核对持仓。'};
      const item=matches[0];
      if(opt.marketTurn!==g.turnNo)
        return {ok:false,msg:'本次到期行情已结束，请等待新的兑付机会。'};
      const principal=item.cost,rate=card.rate==null?1:card.rate,proceeds=Math.round(principal*rate);
      if(!Number.isFinite(principal)||principal<0 || !Number.isFinite(rate)||rate<0 || !Number.isSafeInteger(proceeds))
        return {ok:false,msg:'理财本金或兑付比例无效，本次未执行交易。'};
      // 本金来自实际持仓，比例来自当次行情；旧报价只能校验，不能直接入账。
      if(opt.principal!==principal || opt.rate!==rate || opt.price!==proceeds)
        return {ok:false,msg:'持仓本金或兑付报价已变化，请重新查看行情后操作。'};
      const gain=proceeds-principal;
      E.assetMarket(g).trades.push({type:'到期兑付',kind:opt.assetKind,name:item.nm,holdingId:E.holdingId(g,item),
        player:p.id,round:g.round,turnNo:g.turnNo,principal,rate,price:proceeds,gain});
      p.cash += proceeds;
      p.assets[opt.assetKind]=p.assets[opt.assetKind].filter(x=>x!==item);
      const text=`本金 ${money(principal)} × ${Number((rate*100).toFixed(4))}% = 到账 ${money(proceeds)}（${gain>=0?'收益':'亏损'} ${money(Math.abs(gain))}）`;
      log(g, `${p.name} 兑现 ${item.nm}：${text}`, gain>=0?'good':'bad', p.name, { pid:p.id, scope:'private' });
      return { ok:true, proceeds, text, label:item.nm };
    }
    case 'disaster':{
      if(ctx.impact.disaster.resolved[p.id])
        return { ok:false, msg:'本次灾害损失已执行，不会重复损毁其他资产。' };
      const ix = opt.assetId ? p.assets.realEstate.findIndex(re=>re.holdingId===opt.assetId) : -1;
      if(ix < 0) return { ok:false, msg:'该房产已不在名下。' };
      const re = p.assets.realEstate[ix], pidProp = re.propertyId;
      if(pidProp && ctx.impact.disaster.destroyedProperties.includes(pidProp))
        return { ok:false, msg:'该房产实体已被损毁，不能重复执行。' };
      const plan = E.disasterPlan(g, card, ctx.impact);
      const entKey = pidProp ? ('prop:' + pidProp) : ('re:' + p.id + ':' + re.holdingId);
      if(!plan.allowedEntityIds.has(entKey)){
        return { ok:false, msg: plan.blockedReasons[entKey] || '选择该房产将导致共有人无法合法完成选择或重复受损，请改选共有房产。' };
      }
      const affectedOwners = [];
      if(pidProp){
        g.players.forEach(owner=>{
          const removed = owner.assets.realEstate.filter(x=>x.propertyId===pidProp);
          if(!removed.length) return;
          owner.assets.realEstate = owner.assets.realEstate.filter(x=>x.propertyId!==pidProp);
          affectedOwners.push(owner);
          ctx.impact.disaster.resolved[owner.id] = { assetId:removed[0].holdingId, propertyId:pidProp, label:E.assetName(removed[0]) };
        });
        const m = E.assetMarket(g), prop = m.properties[pidProp];
        if(prop){
          prop.destroyed = true; prop.rent = 0; prop.referencePrice = 0;
          const rec = { type:'灾害损毁', propertyId:pidProp, holdingId:re.holdingId, player:p.id, round:g.round, age:E.ageOf(g,p), share:1 };
          prop.history.push(rec); m.trades.push(rec);
        }
        m.listings.forEach(l=>{ if(l.propertyId===pidProp && l.status==='listed') l.status='destroyed'; });
        ctx.impact.disaster.destroyedProperties.push(pidProp);
      } else {
        p.assets.realEstate.splice(ix,1);
        affectedOwners.push(p);
        ctx.impact.disaster.resolved[p.id] = { assetId:re.holdingId, label:E.assetName(re) };
      }
      const names = affectedOwners.map(o=>o.name).join('、');
      log(g, `${names} 持有的 ${E.assetName(re)} 完全损毁，资产归零（共有份额及挂牌同步清除）`, 'bad', p.name, {
        pid: p.id,
        scope: affectedOwners.length > 1 ? 'shared' : 'private',
        participants: affectedOwners.map(o=>o.id)
      });
      /* 检查极端共有结构（如三人两两共有且无人独有）下是否存在因互斥无法继续覆盖的剩余玩家，记录确定性例外。 */
      const afterPlan = E.disasterPlan(g, card, ctx.impact);
      afterPlan.autoExemptPids.forEach(epid=>{
        if(ctx.impact.disaster.exemptions[epid]) return;
        const ep = g.players[epid];
        const reason = '因剩余受灾共有房产均与本轮已受损共有人重叠，为避免同一人重复受损，本轮记录豁免例外，不再强制损毁。';
        ctx.impact.disaster.exemptions[epid] = { pid:epid, name:ep ? ep.name : '', reason };
        if(ep) log(g, `${ep.name} 本轮灾害触发共有互斥豁免：${reason}`, 'sys', ep.name, { pid:ep.id, scope:'public' });
      });
      return { ok:true };
    }
  }
  return { ok:false };
}
/* 行情卡交易统一入口：记账放在这里，一次覆盖股票 / 期权 / 房产 / 企业 / 收藏品 / 土地 / 兑现全部类型 */
function marketSell(g, opt){
  if(!opt) return {ok:false,msg:'交易选项无效，请重新查看行情。'};
  const r = doMarketSell(g, opt);
  const isLoss = opt.kind === 'disaster' || opt.kind === 'land-disaster';
  if(r && r.ok && !isLoss){
    const p = g.players[opt.pid];
    if(p){
      E.bump(p, 'marketSells');
      if(r.proceeds != null) E.bump(p, 'marketProceeds', r.proceeds);
      else if(opt.price) E.bump(p, 'marketProceeds', opt.price);
      E.milestone(g, p, `第 ${g.round} 轮行情兑现：${r.label || opt.label || opt.kind}${r.text ? '（' + r.text + '）' : ''}`, 'good');
    }
  }
  return r;
}

/* ------------------------------ 额外支出 / 慈善 / 孩子 / 失业 ------------------------------ */
/* 强制支出统一走 E.payCash：现金不足时【拒绝扣款并返回差额】，绝不产生负数现金 */
/* 意外支出：实际金额 = 卡片标价 × 消费档次系数（消费升级规则，系数由社会等级决定）。
   ★ locked 由落格时算好并锁进 pending —— 保证「弹层上写的数字」与「实际扣款」是同一个数。
     若这里重新算一遍，玩家在弹层停留期间等级发生变化，就会出现账实不符。 */
function payDoodad(g, card, locked){
  if(!g || g.over) return { ok:false, msg:'本局已结束，当前为只读状态。' };
  const p = E.current(g);
  if(!p || p.out) return { ok:false, msg:'该玩家已出局。' };
  if(E.hasPendingDebts(g)) return { ok:false, msg:'存在未处理的资金缺口，请先完成补款。' };
  if(g.pending && g.pending.type !== 'doodad') return { ok:false, msg:'当前待处理事件不是该笔额外支出，操作已失效。' };
  if((g.pending && g.pending._consumed) || (locked && locked._consumed))
    return { ok:false, msg:'该笔额外支出已完成支付，不能重复扣款。' };
  const hasOwnPending = !!(g.pending && g.pending.type === 'doodad' && g.pending.p === p.id);
  if((p.finished || E.lifeComplete(g, p)) && !hasOwnPending) return { ok:false, msg:'该玩家已完成终龄结算。' };
  const c = locked || E.doodadCost(g, p, card);
  const r = E.payCash(p, c.cost);
  if(!r.ok) return { ok:false, shortfall:r.shortfall, cost:c, msg:`现金不足，还差 ${money(r.shortfall)}，请先贷款或变卖资产。` };
  if(hasOwnPending) g.pending._consumed = true;
  if(locked && typeof locked === 'object') locked._consumed = true;
  if(c.extraPay) p.liabs.extraPay = (p.liabs.extraPay||0) + c.extraPay;
  E.bump(p, 'forcedCount'); E.bump(p, 'forcedTotal', r.paid);
  if(c.added > 0) E.bump(p, 'doodadTierPaid', c.added);   /* 因消费档次多付的部分，单独记账 */
  const tier = c.factor > 1.001
    ? `（标价 ${money(c.base)} × 消费档次 ${c.factor.toFixed(2)}）`
    : '';
  E.milestone(g, p, `第 ${g.round} 轮意外支出「${card.nm}」${money(r.paid)}${tier}${c.extraPay ? `，此后每月多支出 ${money(c.extraPay)}` : ''}`, 'bad');
  log(g, `${p.name} 支付额外支出【${card.nm}】${money(r.paid)}${tier}${c.extraPay?`，此后每月额外支出 +${money(c.extraPay)}`:''}`, 'bad', p.name, { pid:p.id, scope:'private' });
  return { ok:true, paid:r.paid, cost:c };
}
/* 公益捐赠：三重真实效应 ——
   ① 税前扣除：捐赠额在应纳税所得额 30% 以内可据实扣除（《个人所得税法》第六条），
      按边际税率估算节税额，这是国内捐款实实在在的税务优惠；
   ② 银翅膀：一次「掷 2 粒骰子」的机会（财富流的原创机制），走得快但落点更难控制；
   ③ 状态回升：行善带来的心理收益。 */
function doCharity(g, yes){
  if(!g || g.over) return { ok:false, msg:'本局已结束，当前为只读状态。' };
  const p = E.current(g);
  const blk = guardAction(g, p, 'charity');
  if(blk) return blk;
  if(g.pending && g.pending.type === 'charity' && g.pending._consumed)
    return { ok:false, msg:'本次公益捐赠已处理，不能重复执行。' };
  const amount = Math.round(E.finance(p).totalIncome*0.10);
  if(!yes){
    if(g.pending && g.pending.type === 'charity') g.pending._consumed = true;
    log(g, `${p.name} 放弃公益捐赠`, 'info', p.name, { pid:p.id, scope:'private' });
    return { ok:true };
  }
  if(!canPay(p, amount)) return { ok:false, msg:`现金不足以捐赠 ${money(amount)}，可先变卖资产或贷款。` };
  p.cash -= amount;
  if(g.pending && g.pending.type === 'charity') g.pending._consumed = true;
  const refund = E.donationRefund(p, amount);
  if(refund > 0) p.cash += refund;                      /* 税前扣除的节税（相当于汇算退税） */
  const wings = (window.DONATION.wings || 1);
  p.wings = (p.wings || 0) + wings;
  const gain = (window.ENERGY.charityEnergy || 0);
  p.energy = Math.min(E.energyMax(g, p), (p.energy||0) + gain);
  E.bump(p, 'donations'); E.bump(p, 'donationTotal', amount);
  E.milestone(g, p, `第 ${g.round} 轮公益捐赠 ${money(amount)}${refund ? `（税前扣除，节税 ${money(refund)}）` : ''}，获得银翅膀 ×${wings}`, 'good');
  log(g, `${p.name} 公益捐赠 ${money(amount)}${refund ? `，税前扣除节税 ${money(refund)}` : ''}，获得银翅膀（可掷 2 粒骰子 1 次）`, 'good', p.name, { pid:p.id, scope:'private' });
  return { ok:true, amount, refund, wings, energyGain:gain };
}
function addBaby(g){
  if(!g || g.over) return { ok:false, msg:'本局已结束，当前为只读状态。' };
  const p = E.current(g);
  if(!p || p.out) return { ok:false, msg:'该玩家已出局。' };
  if(g.pending && g.pending.type === 'baby' && g.pending._consumed)
    return { ok:false, msg:'本次孩子事件已处理，不能重复执行。' };
  if(g.pending && g.pending.type === 'baby') g.pending._consumed = true;
  if(!E.addChild(g,p)){ log(g, `${p.name} 已有 3 个孩子（上限），本次不再增加支出`, 'info', p.name, { pid:p.id, scope:'private' }); return { ok:true, capped:true }; }
  E.bump(p, 'babies');
  E.milestone(g, p, `第 ${g.round} 轮添丁，每月养育支出 +${money(p.job.perChild)}`, 'bad');
  log(g, `${p.name} 增加一个孩子（共 ${p.children} 个），每月支出 +${money(p.job.perChild)}`, 'bad', p.name, { pid:p.id, scope:'private' });
  return { ok:true };
}
/* 失业：不再收一笔「总支出」，而是【失去主动收入 + 进入求职期】。
   现实依据：被裁真正可怕的地方从来不是那笔离职补偿 —— 按国内 N+1 的惯例，
   你其实是【收到】钱；真正的冲击是从此没有工资、而支出一分不少。
   旧版把失业做成「付一个月总支出」，方向正好反了。 */
function doDownsized(g, amount){
  if(!g || g.over) return { ok:false, msg:'本局已结束，当前为只读状态。' };
  const p = E.current(g);
  if(!p || p.out) return { ok:false, msg:'该玩家已出局。' };
  if(g.pending && g.pending.type === 'downsized' && g.pending._consumed)
    return { ok:false, msg:'本次裁员事件已处理，不能重复执行。' };
  if(g.pending && g.pending.type === 'downsized') g.pending._consumed = true;
  const base = (amount == null) ? E.finance(p).totalExpenses : amount;
  const severance = Math.round(base * (window.UNEMPLOYMENT.severance || 1));
  const r = E.startJobless(g, p, severance);
  /* 退休后走的是另一条路：不进入求职期，只做一次退休金调整 */
  return { ok:true, retired:!!r.retired, hit:r.hit || 0, shortfall:r.shortfall || 0,
           brk:null,
           severance:r.severance, need:r.need, cashflow:E.finance(p).cashflow };
}

/* ------------------------------ 贷款 ------------------------------ */
/* 信用贷要过授信这一关：额度由收入决定，不是「想要多少有多少」。
   拒绝的原因由 Engine.creditProfile 统一给出，界面与这里读同一份判定 ——
   否则会出现「面板说不能借、点了却借到了」这类两套口径的问题。 */
function takeLoan(g, amount, playerId){
  const pid = playerId == null ? g.cur : playerId;
  const p = g.players[pid];
  if(!p) return { ok:false, msg:'借款玩家无效。' };
  if(pid !== g.cur && !E.pendingDebtFor(g, pid)) return { ok:false, msg:'只能由当前行动玩家或待补款玩家申请借款。' };
  const blk = guardAction(g, p, 'loan');
  if(blk) return blk;
  const rawAmt = Number(amount);
  if(!Number.isSafeInteger(rawAmt) || rawAmt <= 0) return { ok:false, msg:'贷款金额须为大于 0 的整数。' };
  amount = rawAmt;
  const prof = E.creditProfile(g, p);
  if(prof && !prof.ok){
    return { ok:false, credit:prof, msg: prof.reasons[0] || '当前无法获得授信。' };
  }
  if(prof && amount > prof.available){
    return { ok:false, credit:prof,
      msg:`超出授信额度：本次最多可借 ${money(prof.available)}` +
          `（授信总额 ${money(prof.limit)}，已用 ${money(prof.used)}）。` };
  }
  p.liabs.bank += amount; p.cash += amount;
  /* 记录申请轮次 —— 多头借贷识别要看「近期借了几次」：
     短期内反复借还是「借新还旧」最直接的行为信号（对应征信里的贷款审批查询次数）。
     只保留最近一段窗口的记录，避免数组随对局无限增长（存档体积也会失控）。 */
  if(!Array.isArray(p.loanDrawRounds)) p.loanDrawRounds = [];
  p.loanDrawRounds.push(Math.max(0, Number(g.round) || 0));
  const keep = Math.max(4, ((window.CREDIT && window.CREDIT.multi && window.CREDIT.multi.drawWindow) || 6) * 3);
  if(p.loanDrawRounds.length > keep) p.loanDrawRounds = p.loanDrawRounds.slice(-keep);
  E.bump(p, 'loans'); E.bump(p, 'loanTotal', amount);
  E.milestone(g, p, `第 ${g.round} 轮借入信用贷 ${money(amount)}`
    + `（信用 ${prof ? prof.grade.key : '—'}${prof && prof.multi && prof.multi.level !== '正常' ? ` · 多头借贷 ${prof.multi.level}` : ''}），`
    + `此后每月多付 ${money(Math.round(amount*BANK.loanRate))}`, 'info');
  log(g, `${p.name} 取得信用贷 ${money(amount)}，月息 ${(BANK.loanRate*100).toFixed(1)}%（每月还款 ${money(Math.round(amount*BANK.loanRate))}）`, 'info', p.name, { pid:p.id, scope:'private' });
  return { ok:true };
}
/* 提前还款：六类贷款通用（房贷 / 助学贷款 / 车贷 / 信用卡分期 / 其他负债 / 信用贷）。
   amount = 本次还本额，mode = 'shorten'（月供不变·缩期）| 'reduce'（期限不变·减月供）。
   条件校验、违约金与还款计划的换算都在 Engine.prepay 里，这里只负责记账埋点。 */
function prepayLoan(g, key, amount, mode){
  const p = E.current(g);
  const blk = guardAction(g, p, 'prepay');
  if(blk) return blk;
  const r = E.prepay(g, p, key, amount, mode);
  if(!r.ok) return r;
  E.bump(p, 'repaid', r.principal);
  if(r.cleared) E.bump(p, 'loansCleared');
  return r;
}
/* 兼容旧调用：早先只能还信用贷 */
function repayLoan(g, amount){
  return prepayLoan(g, 'bank', amount, 'shorten');
}

/* ------------------------------ 财务自由圈：企业 / 梦想 / 事件 ------------------------------ */
function buyFTBusiness(g, bizId){
  const p = E.current(g);
  const blk = guardAction(g, p, 'deal');
  if(blk) return blk;
  const biz = FT_BUSINESSES.find(b=>b.id===bizId);
  if(!biz) return { ok:false };
  if(!canPay(p, biz.cost)) return { ok:false, msg:`财务自由圈投资只能用现金，需 ${money(biz.cost)}。` };
  const en1 = needEnergy(p, energyCost('ftBusiness'), `购入企业「${biz.nm}」`);
  if(!en1.ok) return { ok:false, msg:en1.msg };
  p.cash -= biz.cost;
  p.assets.ftBusiness.push(E.stampAsset(g, { nm:biz.nm, opProfile:biz.opProfile, cost:biz.cost, cf:biz.cf, bizId:biz.id }, 'ftBusiness'));
  p.ftGain = (p.ftGain||0) + biz.cf;
  E.bump(p, 'ftBusinesses'); E.bump(p, 'investTotal', biz.cost); E.bump(p, 'cfGained', biz.cf);
  E.milestone(g, p, `第 ${g.round} 轮在财务自由圈购入企业「${biz.nm}」，月现金流 +${money(biz.cf)}（累计 ${money(p.ftGain)} / ${money(E.empireTarget())}）`, 'good');
  log(g, `${p.name} 现金购入企业【${biz.nm}】，月现金流 +${money(biz.cf)}（累计增加 ${money(p.ftGain)}）`, 'good', p.name);
  if(p.ftGain >= E.empireTarget()) E.win(g, p, `在财务自由圈上通过购买企业使月现金流增加 ${money(p.ftGain)}（≥ ${money(E.empireTarget())}）`, 'empire');
  return { ok:true };
}
/* 202：停在已拥有的企业格 → 支付首付开设特许经营 */
function openFranchise(g, bizId){
  const p = E.current(g);
  const blk = guardAction(g, p, 'deal');
  if(blk) return blk;
  const owned = p.assets.ftBusiness.find(b=>b.bizId===bizId);
  if(!owned) return { ok:false, msg:'你尚未拥有该企业，无法开设特许经营。' };
  const dp = Math.round(owned.cost*0.20);
  if(!canPay(p, dp)) return { ok:false, msg:`开设特许经营需支付首付 ${money(dp)}。` };
  const en2 = needEnergy(p, energyCost('ftBusiness'), `开设「${owned.nm}」特许经营`);
  if(!en2.ok) return { ok:false, msg:en2.msg };
  p.cash -= dp;
  const extraCf = Math.round(owned.cf*0.5);
  p.assets.ftBusiness.push(E.stampAsset(g, { nm:owned.nm+' · 特许经营', operating:Object.assign({},E.operationProfile('ftBusiness',owned)), cost:dp, cf:extraCf, bizId, franchise:true }, 'ftBusiness'));
  p.ftGain = (p.ftGain||0) + extraCf;
  E.bump(p, 'ftBusinesses'); E.bump(p, 'investTotal', dp); E.bump(p, 'cfGained', extraCf);
  E.milestone(g, p, `第 ${g.round} 轮为「${owned.nm}」开设特许经营，额外现金流 +${money(extraCf)}（累计 ${money(p.ftGain)} / ${money(E.empireTarget())}）`, 'good');
  log(g, `${p.name} 为【${owned.nm}】开设特许经营，支付首付 ${money(dp)}，额外现金流 +${money(extraCf)}`, 'good', p.name);
  if(p.ftGain >= E.empireTarget()) E.win(g, p, `特许经营使月现金流累计增加 ${money(p.ftGain)}`, 'empire');
  return { ok:true };
}
function buyDream(g){
  const p = E.current(g);
  const blk = guardAction(g, p, 'deal');
  if(blk) return blk;
  /* 只看玩家自己的圈：原先还允许全局 g.phase==='fasttrack' 放行，会泄漏到内圈玩家 */
  if(!p.inFT) return { ok:false, msg:'梦想格只在财务自由圈生效。' };
  const dream = DREAMS[p.dreamIdx];
  /* 同一个梦想不该被重复购买：多人模式下买到就结束对局，单人模式下若不加这道闸，
     玩家会反复为一个已经拥有的东西付钱。 */
  if(p.dreamOwned) return { ok:false, msg:`你已经实现过梦想「${dream.nm}」了。` };
  if(!canPay(p, dream.cost)) return { ok:false, msg:`购买梦想需要 ${money(dream.cost)}，现金不足。` };
  const en3 = needEnergy(p, energyCost('dream'), `实现梦想「${dream.nm}」`);
  if(!en3.ok) return { ok:false, msg:en3.msg };
  p.cash -= dream.cost;
  p.dreamOwned = true;
  E.bump(p, 'dreams');
  E.milestone(g, p, `第 ${g.round} 轮支付 ${money(dream.cost)} 买下梦想「${dream.nm}」——达成获胜条件`, 'good');
  log(g, `${p.name} 支付 ${money(dream.cost)} 买下梦想【${dream.nm}】`, 'good', p.name);
  E.win(g, p, `${E.isSolo(g) ? '' : '第一个'}在财务自由圈买下梦想【${dream.nm}】`, 'dream');
  return { ok:true };
}
const ftEventLegacySeen = new WeakMap();
/* 财务自由圈事件：严格绑定当前待处理事件的锁定金额、归属与待办身份，阻断同类新账单的歧义重放 */
function ftEvent(g, key, amount, ref){
  if(!g || g.over) return { ok:false, msg:'本局已结束，当前为只读状态。' };
  const p = E.current(g);
  if(!p || p.out) return { ok:false, msg:'该玩家已出局。' };
  if(E.hasPendingDebts(g)) return { ok:false, msg:'存在未处理的资金缺口，请先完成补款。' };
  const P = g.pending;
  if(!P || P.type !== 'ftEvent' || P.p !== p.id){
    return { ok:false, msg:'当前没有待处理的自由圈事件，操作已失效。' };
  }
  if(P._consumed) return { ok:false, msg:'该自由圈事件已处理，不能重复扣款。' };
  if(key != null && P.key && key !== P.key){
    return { ok:false, msg:'事件类型与当前待处理自由圈事件不匹配。' };
  }
  const evKey = P.key || key;
  const ev = (P.ev && typeof P.ev === 'object' ? P.ev : null) || FT_EVENTS[evKey] || { nm:'财务自由圈事件' };
  const lockedAmt = P.amount;
  if(typeof lockedAmt !== 'number' || !Number.isFinite(lockedAmt) || lockedAmt < 0){
    return { ok:false, msg:'当前自由圈事件锁定金额无效。' };
  }
  if(amount != null){
    if(typeof amount !== 'number' || !Number.isFinite(amount) || amount !== lockedAmt){
      return { ok:false, msg:'支付金额与当前事件锁定金额不一致，本次未扣款。' };
    }
  }
  const sig = `${p.id}:${evKey}:${lockedAmt}`;
  if(ref != null){
    const isStr = typeof ref === 'string';
    const refId = isStr ? ref : (ref && typeof ref === 'object' ? ref.pendingId : null);
    const refTok = (!isStr && ref && typeof ref === 'object' && ref.sessionToken != null) ? ref.sessionToken : null;
    if(!refId || refId !== P.pendingId){
      return { ok:false, msg:'该确认请求属于已结束或另一笔自由圈事件，操作已失效。' };
    }
    if(isStr){
      if(!E.isPendingFromCurrentSession(g, P)){
        return { ok:false, msg:'对局已恢复，仅带旧待办编号的请求不能直接扣款，请携带当前会话凭据确认。' };
      }
    } else {
      if(!refTok || refTok !== E.sessionToken(g)){
        return { ok:false, msg:'对局已恢复或会话已变更，旧自由圈事件确认请求已失效。' };
      }
    }
  } else {
    const persisted = g.ftLegacyUsed && g.ftLegacyUsed[sig];
    const seen = ftEventLegacySeen.get(g);
    if(!E.isPendingFromCurrentSession(g, P) || persisted || (seen && seen.has(sig))){
      return { ok:false, msg:'存在跨恢复或同名同额自由圈事件，旧版无待办凭据的请求无法区分来源，请使用当前待办凭据确认。' };
    }
  }
  const r = E.payCash(p, lockedAmt);
  if(!r.ok) return { ok:false, shortfall:r.shortfall, msg:`现金不足，还差 ${money(r.shortfall)}。` };
  P._consumed = true;
  if(!g.ftLegacyUsed || typeof g.ftLegacyUsed !== 'object') g.ftLegacyUsed = {};
  g.ftLegacyUsed[sig] = (g.ftLegacyUsed[sig] || 0) + 1;
  let seen = ftEventLegacySeen.get(g);
  if(!seen){ seen = new Set(); ftEventLegacySeen.set(g, seen); }
  seen.add(sig);
  const note = (evKey === 'taxaudit' && r.paid < 10000) ? '（现金不足 ¥10,000，已支付全部现金）' : '';
  E.bump(p, 'forcedCount'); E.bump(p, 'forcedTotal', r.paid);
  E.milestone(g, p, `第 ${g.round} 轮财务自由圈事件「${ev.nm}」支付 ${money(r.paid)}`, 'bad');
  log(g, `${p.name} 遭遇「${ev.nm}」，支付 ${money(r.paid)}${note}`, 'bad', p.name, { pid:p.id, scope:'private' });
  return { ok:true, paid:r.paid, pendingId:P.pendingId };
}

/* ------------------------------ 期权 / 做空 ------------------------------ */
function exerciseOption(g, optId){
  const p = E.current(g);
  const blk = guardAction(g, p, 'option');
  if(blk) return blk;
  const o = p.options.find(x=>x.id===optId);
  if(!o) return { ok:false, msg:'期权不存在或已失效。' };
  if(!E.optionActive(g, o)){
    E.expireOptions(g);
    return { ok:false, msg:'该期权已到期作废，无法行权。' };
  }
  const price = E.stockPrice(g,o.symbol);
  if(price===undefined) return { ok:false, msg:'尚无该股票的市场报价，无法行权。' };
  const intrinsic = o.dir==='call' ? Math.max(0, price-o.strike) : Math.max(0, o.strike-price);
  p.cash += intrinsic*o.shares;
  p.options = p.options.filter(x=>x!==o);
  log(g, `${p.name} 行使 ${o.label}（现价 ${money(price)}），获得 ${money(intrinsic*o.shares)}`, intrinsic>0?'good':'bad', p.name);
  return { ok:true, gain:intrinsic*o.shares };
}
/* 做空：随时可操作，不需支付现金；出现该股票报价时强制买回平仓 */
function openShort(g, symbol, shares, price){
  const p = E.current(g);
  const blk = guardAction(g, p, 'short');
  if(blk) return blk;
  const sym = E.canonicalSymbol(symbol);
  if(g.rule !== '202') return { ok:false, msg:'融券做空仅在 202 规则生效。' };
  if(SHORTABLE.indexOf(sym)<0) return { ok:false, msg:`该标的不可融券做空（仅 ${SHORTABLE.join(' / ')} 为两融标的）。` };
  if(!shares || shares<=0) return { ok:false, msg:'做空股数需大于 0。' };
  const px = E.stockPrice(g,sym);
  if(px===undefined) return { ok:false, msg:'需要该股票的市场报价才能建立空头（可等到市场行情卡出现）。' };
  const en = needEnergy(p, energyCost('option'), `建立 ${sym} 空头（需持续盯盘）`);
  if(!en.ok) return { ok:false, msg:en.msg };
  p.shorts.push({ symbol:sym, shares, price:px });
  log(g, `${p.name} 做空 ${sym} ${shares} 股 @ ${money(px)}（资金由银行承担，出现报价时强制买回平仓）`, 'info', p.name);
  return { ok:true };
}
function coverShort(g, symbol){
  const p = E.current(g);
  const blk = guardAction(g, p, 'short');
  if(blk) return blk;
  const sym = E.canonicalSymbol(symbol);
  const px = E.stockPrice(g,sym);
  if(px===undefined) return { ok:false, msg:'尚无市场报价，无法平仓。' };
  const pos = p.shorts.filter(s=>E.canonicalSymbol(s.symbol)===sym);
  if(!pos.length) return { ok:false, msg:'当前没有该标的的空头持仓。' };
  const netDiff = pos.reduce((sum, s)=>sum + (s.price - px) * s.shares, 0);
  if(netDiff < 0 && !canPay(p, -netDiff)){
    return { ok:false, shortfall: Math.round(-netDiff - p.cash), msg:`主动平仓需补亏 ${money(-netDiff)}，现金不足（还差 ${money(-netDiff - p.cash)}），请先筹足资金。` };
  }
  pos.forEach(s=>{
    const diff = (s.price-px)*s.shares;
    p.cash += diff;
    log(g, `${p.name} 主动平仓 ${sym} ${s.shares} 股，${diff>=0?'获利':'亏损'} ${money(Math.abs(diff))}`, diff>=0?'good':'bad', p.name);
  });
  p.shorts = p.shorts.filter(s=>E.canonicalSymbol(s.symbol)!==sym);
  return { ok:true, diff:netDiff };
}

/* ------------------------------ 跳出老鼠赛跑 ------------------------------ */
function escapeRatRace(g){
  const p = E.current(g);
  const blk = guardAction(g, p, 'escape');
  if(blk) return blk;
  if(p.inFT || p.escaped) return {ok:false,msg:'已经进入自由圈，出圈资金只能领取一次。'};
  if(E.lifeComplete(g, p)) return { ok:false, msg:'已到达终龄，请结束回合完成人生结算。' };
  const esc = E.escapeProgress(g, p);
  if(!esc.canEscape) return { ok:false, msg:`被动收入 ${money(esc.passive)} 尚未超过门槛 ${money(esc.target)}。` };
  p.inFT = true;
  E.syncPhase(g);            /* 旧的全局阶段字段：只作为「当前玩家所在圈」的镜像维护 */
  p.ftIncomeVersion = 1;
  p.ftPos = 0;
  const buyout = esc.passive * 100;   /* 一次性出圈奖励不变，未来分红按当前持仓推导。 */
  p.cash += buyout;
  p.escaped = true; p.escapeRound = g.round; p.escapeAge = E.ageOf(g, p); p.escapePassive = esc.passive;
  E.milestone(g, p, `第 ${g.round} 轮被动收入 ${money(esc.passive)} 超过门槛 ${money(esc.target)}，跳出老鼠赛跑，获得出圈资金 ${money(buyout)}`, 'good');
  log(g, `${p.name} 被动收入 ${money(esc.passive)} ＞ 门槛 ${money(esc.target)}，跳出老鼠赛跑进入财务自由圈！`, 'good', p.name);
  log(g, `${p.name} 获得出圈资金 ${money(buyout)}（被动收入 × 100）作为财务自由圈起始现金`, 'good', p.name);
  return { ok:true, buyout };
}

/* ------------------------------ 202：买断对手资产 ------------------------------ */
function buyoutQuote(g, targetId){
  if(!g || g.over) return { ok:false, msg:'本局已结束，不能发起买断。' };
  if(g.rule !== '202') return { ok:false, msg:'买断对手资产仅在 202 规则生效。' };
  if(E.isSolo(g) || g.players.length < 2) return { ok:false, msg:'买断对手资产仅在多人模式生效。' };
  const p = E.current(g);
  const blk = guardAction(g, p, 'buyout');
  if(blk) return blk;
  if(!p.inFT) return { ok:false, msg:'买断对手资产的规则仅在财务自由圈生效。' };
  const t = g.players[targetId];
  if(!t || t.id === p.id) return { ok:false, msg:'请选择其他玩家作为买断目标。' };
  if(t.out) return { ok:false, msg:'目标玩家已出局，无法买断。' };
  if(t.finished || E.lifeComplete(g, t)) return { ok:false, msg:'目标玩家已完成终龄人生结算，无法买断。' };
  const ftBusinesses = (t.assets.ftBusiness || []).map((x, i)=>({ id:x.holdingId || ('ft-'+i), nm:x.nm, cost:x.cost, cf:x.cf }));
  const businesses = (t.assets.business || []).map((x, i)=>({ id:x.holdingId || ('biz-'+i), nm:x.nm, cost:x.cost, cf:x.cf }));
  /* 按买断规则排除土地资产：CG15 郊区小地块虽存于 realEstate，按土地归属保留在目标名下，与 CF9 商业用地一并排除。 */
  const realEstates = (t.assets.realEstate || []).filter(x=>!E.isLandRealEstate(x)).map((x, i)=>({
    id:x.holdingId || ('re-'+i), propertyId:x.propertyId || '', nm:x.nm, share:E.holdingShare(x), dp:x.dp, cost:x.cost, debt:E.projectDebt(x), cf:E.assetCashflow(x)
  }));
  const ftBizCost = ftBusinesses.reduce((s,x)=>s+x.cost, 0);
  const bizCost = businesses.reduce((s,x)=>s+x.cost, 0);
  const reDp = realEstates.reduce((s,x)=>s+x.dp, 0);
  const reDebt = realEstates.reduce((s,x)=>s+x.debt, 0);
  const baseTotal = ftBizCost + bizCost + reDp;
  const itemCount = ftBusinesses.length + businesses.length + realEstates.length;
  const price = Math.round(baseTotal * 1.5);
  if(itemCount === 0 || baseTotal <= 0 || price <= 0){
    return { ok:false, msg:`${t.name} 名下没有可计价的企业或非土地房产资产（土地与零价目标不可买断）。` };
  }
  const gameId = g.gameId || 'legacy';
  const sessionToken = E.sessionToken(g);
  const ids = [
    ...ftBusinesses.map(x=>`f:${x.id}:${x.nm}:${x.cost}:${x.cf}`),
    ...businesses.map(x=>`b:${x.id}:${x.nm}:${x.cost}:${x.cf}`),
    ...realEstates.map(x=>`r:${x.id}:${x.propertyId}:${x.nm}:${x.share}:${x.dp}:${x.cost}:${x.debt}`)
  ].sort().join('|');
  const fingerprint = `${gameId}@r${g.round}#t${g.turnNo}:${p.id}->${t.id}:${price}:${reDebt}:${ids}`;
  return {
    ok:true, gameId, sessionToken, buyerId:p.id, buyerName:p.name, targetId:t.id, targetName:t.name,
    ftBizCost, bizCost, reDp, reDebt, baseTotal, price, itemCount,
    ftBusinesses, businesses, realEstates,
    canAfford: p.cash >= price, shortfall: Math.max(0, price - p.cash),
    fingerprint, turnNo:g.turnNo, round:g.round
  };
}
function buyout(g, targetId, expected){
  if(!expected || typeof expected !== 'object' || !expected.fingerprint){
    return { ok:false, msg:'缺少有效的当轮买断报价凭据，请先获取报价并确认后再提交。' };
  }
  const q = buyoutQuote(g, targetId);
  if(!q.ok) return q;
  if(expected.gameId !== q.gameId || !expected.sessionToken || expected.sessionToken !== q.sessionToken
     || expected.turnNo !== q.turnNo || expected.round !== q.round
     || expected.buyerId !== q.buyerId || expected.targetId !== q.targetId
     || expected.price !== q.price || expected.fingerprint !== q.fingerprint){
    return { ok:false, msg:'买断报价已过期（跨回合、换局、读档续局或资产/融资/份额已变更），请重新获取最新报价。' };
  }
  const p = E.current(g), t = g.players[targetId];
  if(!canPay(p, q.price)) return { ok:false, msg:`买断报价 ${money(q.price)}，现金不足（当前 ${money(p.cash)}）。` };
  p.cash -= q.price; t.cash += q.price;
  const movedFt = (t.assets.ftBusiness || []).map(x=>{
    const copy = Object.assign({}, x, { buyRound:g.round, acquiredFrom:t.id });
    if(x.operating) copy.operating = Object.assign({}, x.operating);
    delete copy.holdingId;
    E.stampAsset(g, copy, 'ftBusiness'); E.holdingId(g, copy);
    return copy;
  });
  const movedBiz = (t.assets.business || []).map(x=>{
    const copy = Object.assign({}, x, { buyRound:g.round, acquiredFrom:t.id });
    if(x.operating) copy.operating = Object.assign({}, x.operating);
    if(x.orgContract) copy.orgContract = Object.assign({}, x.orgContract);
    delete copy.holdingId;
    E.stampAsset(g, copy, 'business'); E.holdingId(g, copy);
    return copy;
  });
  const eligibleRe = (t.assets.realEstate || []).filter(x=>!E.isLandRealEstate(x));
  const keptLandRe = (t.assets.realEstate || []).filter(x=>E.isLandRealEstate(x));
  const movedRe = eligibleRe.map(x=>{
    const prop = E.registerProperty(g, t, x);
    const debt = E.projectDebt(x), share = E.holdingShare(x);
    const whole = share > 0 ? Math.round((x.dp * 1.5 + debt) / share) : x.cost;
    const plan = { share, price:Math.round(x.dp * 1.5 + debt), debt, fee:0, proceeds:Math.round(x.dp * 1.5) };
    E.recordPropertySale(g, t, x, plan, whole, '买断转移（融资随资产转移）', false);
    const copy = Object.assign({}, x, { buyRound:g.round, acquiredFrom:t.id, legacyAsset:false });
    if(x.operating) copy.operating = Object.assign({}, x.operating);
    if(x.orgContract) copy.orgContract = Object.assign({}, x.orgContract);
    delete copy.holdingId;
    E.stampAsset(g, copy, 'realEstate');
    E.registerProperty(g, p, copy, prop.id);
    return copy;
  });
  p.assets.ftBusiness = p.assets.ftBusiness.concat(movedFt);
  p.assets.business = p.assets.business.concat(movedBiz);
  p.assets.realEstate = p.assets.realEstate.concat(movedRe);
  p.ftGain = (p.ftGain||0) + movedFt.reduce((s,x)=>s+x.cf, 0);
  t.assets.ftBusiness = []; t.assets.business = []; t.assets.realEstate = keptLandRe;
  t.out = true; t.outReason = '资产被买断';
  E.assetMarket(g).trades.push({
    type:'自由圈买断', buyer:p.id, seller:t.id, round:g.round, turnNo:g.turnNo,
    price:q.price, baseTotal:q.baseTotal, ftBizCost:q.ftBizCost, bizCost:q.bizCost, reDp:q.reDp, reDebt:q.reDebt
  });
  E.bump(p, 'buyouts');
  E.milestone(g, p, `第 ${g.round} 轮以 ${money(q.price)} 买断 ${t.name} 的经营与房产资产（原计价基数 ${money(q.baseTotal)} × 1.5）`, 'good');
  E.milestone(g, t, `第 ${g.round} 轮经营与房产资产被 ${p.name} 以 ${money(q.price)} 买断而出局（股票、现金、土地与个人债务仍归本人）`, 'bad');
  log(g, `${p.name} 以 ${money(q.price)} 买断 ${t.name} 的企业与符合条件的房产份额（关联项目融资 ${money(q.reDebt)} 随房产转移），${t.name} 出局`, 'bad', p.name, { scope:'shared', participants:[p.id, t.id], pid:p.id });
  E.checkLastStanding(g);
  if(!g.over && p.ftGain >= E.empireTarget()) E.win(g, p, `买断资产使月现金流累计增加 ${money(p.ftGain)}`, 'empire');
  return { ok:true, price:q.price, quote:q };
}

/* ------------------------------ 休假 / 补缺口 / 求职 ------------------------------ */
/* 休假：停在「起点」时可主动用现金换精力。
   现实依据：请年假、去度假是真实存在的「花钱买休息」，也是长期高强度投入之后
   唯一能把状态拉回来的办法 —— 精力机制必须有一条玩家可主动使用的恢复通道，
   否则它只会变成一条被动的死亡螺旋。 */
function vacation(g){
  const p = E.current(g);
  const blk = guardAction(g, p, 'vacation');
  if(blk) return blk;
  const f = E.finance(p);
  const cost = Math.round(f.totalExpenses * (window.ENERGY.vacationCostMult || 1));
  const gain = window.ENERGY.vacationEnergy || 0;
  const maxE = E.energyMax(g, p);
  if(p.energy >= maxE) return { ok:false, msg:`精力已经满格（${Math.round(p.energy)} / ${maxE}），不需要休假。` };
  if(!canPay(p, cost)) return { ok:false, msg:`休假的花费约一个月支出 ${money(cost)}，现金不足。` };
  p.cash -= cost;
  p.energy = Math.min(maxE, p.energy + gain);
  E.bump(p, 'vacations');
  log(g, `${p.name} 休假调整状态，花费 ${money(cost)}，精力 +${gain}（现 ${Math.round(p.energy)} / ${maxE}）`, 'good', p.name);
  return { ok:true, cost, gain, energy:p.energy, max:maxE };
}
/* 结清待处理资金缺口（如强平亏损或旧档负现金） */
function payCashDebt(g, debtId){
  const debt = E.pendingDebts(g).find(d=>d && d.id === debtId);
  if(!debt) return { ok:false, msg:'该笔缺口已结清或不存在。' };
  const p = g.players[debt.pid];
  const blk = guardAction(g, p, 'payDeficit');
  if(blk) return blk;
  const r = E.payCash(p, debt.amount);
  if(!r.ok) return { ok:false, shortfall:r.shortfall, msg:`现金不足，还差 ${money(r.shortfall)}，请先贷款或变卖资产。` };
  E.bump(p, 'forcedCount'); E.bump(p, 'forcedTotal', r.paid);
  E.milestone(g, p, `第 ${g.round} 轮结清${debt.title || '资金缺口'} ${money(r.paid)}`, 'bad');
  log(g, `${p.name} 已支付${debt.title || '资金缺口'} ${money(r.paid)}（原缺口已结清）`, 'info', p.name, { pid:p.id, scope:'private' });
  const nextPending = E.resolveCashDebt(g, debt.id);
  return { ok:true, paid:r.paid, nextPending };
}
/* 补上当期「入不敷出」的缺口 */
function payDeficit(g, amount, playerId){
  if(g && g.pending && g.pending.debtId) return payCashDebt(g, g.pending.debtId);
  const p = playerId == null ? E.current(g) : g.players[playerId];
  const r = E.payDeficit(g, p, amount);
  if(!r.ok) return { ok:false, shortfall:r.shortfall, msg:r.msg || `现金不足，还差 ${money(r.shortfall)}，请先贷款或变卖资产。` };
  return { ok:true, paid:r.paid };
}
/* 求职（失业期间） */
function huntJob(g){
  const p = E.current(g);
  const blk = guardAction(g, p, 'hunt');
  if(blk) return blk;
  return E.jobHunt(g, p);
}

/* ------------------------------ 单人模式：机构替代 ------------------------------ */
/* 单人模式的根本约束是「没有其他玩家」，原规则里依赖他人的只剩一条：202 联合购买，
   它的现实替代物是「机构合伙人」（见下）。
   ★ 「投资卡转让」在单人下【整体取消】，不做替代：
     把一张自己吃不下的投资机会卖出去换现金，现实里没有对应场景 ——
     机构完全可以自己找项目，不必为你「看过一眼」付费。
     所以单人模式遇到机会只能【买入】或【放弃】。
     多人模式的 sellOpportunity（卖给其他玩家）照常保留。 */

/* 三种机构方案共用分账函数；出资比例、正收益管理费与精力分工保存到合同。
   界面预览、买入实扣、财务净额读取同一套参数。 */
function orgPartnerPlan(g, card, partnerId='balanced'){
  const contract=window.OPERATIONS.partners.find(x=>x.id===partnerId);
  if(!contract) return null;
  const total=dealCost(g,card,1),orgShare=contract.share,share=1-orgShare;
  const grossCf=Math.round((card.cf||0)*share),fee=Math.round(Math.max(0,grossCf)*contract.fee);
  const item={nm:card.nm,opProfile:card.opProfile,tier:card.tier,share,cf:grossCf,orgContract:contract};
  return {contract:Object.assign({},contract),total,orgShare,share,mine:Math.round(total*share),grossCf,fee,cf:grossCf-fee,
    upkeep:E.operatingSummary({assets:{realEstate:[item]}}).total,
    energy:Math.max(1,Math.round(dealEnergy(card)*contract.energy))};
}

function buyDealWithOrg(g, card, partnerId='balanced'){
  if(investmentClosed(g))return {ok:false,msg:'本次投资已决定，不能重复买入。'};
  card=purchaseTerms(g,card);
  if(!card || !E.isSolo(g)||g.rule!=='202'||card.kind!=='realestate'||!card.joint)
    return {ok:false,msg:'机构合伙仅适用于单人 202 的可联合购买房产。'};
  const p=E.current(g);
  const blk = guardAction(g, p, 'deal');
  if(blk) return blk;
  const plan=orgPartnerPlan(g,card,partnerId);
  if(!plan) return {ok:false,msg:'机构方案已失效，请重新选择。'};
  const {total,orgShare,share,mine,cf}=plan;
  if(!canPay(p,mine)) return {ok:false,msg:`机构出 ${Math.round(orgShare*100)}% 首付后，你仍需出资 ${money(mine)}，现金不足。`};
  const en=needEnergy(p,plan.energy,`与${plan.contract.name}合伙买入「${card.nm}」`);
  if(!en.ok) return {ok:false,msg:en.msg};
  p.cash-=mine;
  const item={nm:card.nm+'（与机构共有）',capital:!!card.capital,opProfile:card.opProfile,tier:card.tier,dp:mine,
    cost:Math.round((card.cost||0)*share),cf:plan.grossCf,rent:Math.round((card.rent||0)*share),
    share,joint:true,partner:'机构',orgContract:plan.contract};
  E.stampAsset(g,item,'realEstate');
  E.registerProperty(g,p,item,null,{ wholeCost:card.cost, wholeDp:total, rent:card.capital?0:(card.rent||0), capital:!!card.capital });
  p.assets.realEstate.push(item);
  E.bump(p,'dealsBought');E.bump(p,'investTotal',mine);E.bump(p,'cfGained',cf);
  const detail=`与${plan.contract.name}合伙买入「${card.nm}」，出资 ${money(mine)}（占比 ${Math.round(share*100)}%），月净现金流 ${money(cf)}，管理费 ${money(plan.fee)}/月`;
  E.milestone(g,p,`第 ${g.round} 轮${detail}`,'good');E.log(g,`${p.name} ${detail}`,'good',p.name);
  if(g.pending)decideOpportunity(g,'bought');
  return {ok:true,mine,share,cf,orgShare,total};
}

/* 每次机会只能承接一条挂牌；物理房产编号保留，持仓编号重新生成。
   expected 是玩家看到的报价，变化后先要求刷新，不能悄悄按新金额扣款。 */
function buyPropertyListing(g,listingId,expected){
  const p=E.current(g),P=g.pending;
  const blk = guardAction(g, p, 'deal');
  if(blk) return blk;
  if(!P || !['opportunity','opportunity202'].includes(P.type) || P.deal || P.purchaseDone || (P.flow&&P.flow.decision))
    return {ok:false,msg:'请在尚未选择投资卡的投资机会中购买挂牌房产。'};
  const listing=E.assetMarket(g).listings.find(l=>l.id===listingId),plan=listing && E.listingPlan(g,listing);
  if(!plan) return {ok:false,msg:'该份额尚未挂牌或已经成交，请刷新列表。'};
  if(expected && ['cost','dp','fee','cf','rent'].some(k=>expected[k]!==plan[k]))
    return {ok:false,msg:'挂牌报价已变化，请刷新列表后再确认。'};
  if(!canPay(p,plan.need)) return {ok:false,msg:`首付及费用合计 ${money(plan.need)}，现金不足。`};
  const en=needEnergy(p,energyCost('realEstate'),'承接挂牌房产');
  if(!en.ok) return en;
  const item={nm:plan.nm,propertyId:plan.propertyId,share:plan.share,joint:plan.share<1,
    cost:plan.cost,dp:plan.dp,projectDebt:plan.debt,financingRate:plan.rate,rent:plan.rent,acquisitionFee:plan.fee,
    cf:plan.cf,capital:plan.capital,operating:plan.operating&&Object.assign({},plan.operating),heldYears:plan.heldYears};
  E.stampAsset(g,item);E.registerProperty(g,p,item,plan.propertyId);
  p.cash-=plan.need;p.assets.realEstate.push(item);
  listing.status='sold';listing.buyer=p.id;listing.boughtTurn=g.turnNo;
  P.purchaseDone=true;
  if(P.flow)decideOpportunity(g,'bought');
  E.bump(p,'dealsBought');E.bump(p,'investTotal',plan.need);E.bump(p,'cfGained',plan.cf);
  log(g,`${p.name} 承接挂牌房产 ${plan.nm}（${plan.propertyId}）${(plan.share*100).toFixed(1)}% 份额：成交价 ${money(plan.cost)}，首付 ${money(plan.dp)}，项目融资 ${money(plan.debt)}，费用 ${money(plan.fee)}`,'good',p.name);
  return {ok:true,item,plan};
}

/* 玩家间协商转让：约定价为股权款，项目融资随房产转移；不会再凭空还本或建一笔贷款。 */
function transferProperty(g,seller,buyer,holdingId,equityPrice){
  const blk = guardAction(g, seller, 'trade') || guardAction(g, buyer, 'trade');
  if(blk) return blk;
  const item=seller.assets.realEstate.find(r=>r.holdingId===holdingId);
  if(!item || !buyer || buyer===seller || buyer.out || buyer.finished || !Number.isFinite(equityPrice) || equityPrice<0)
    return {ok:false,msg:'房产或转让金额无效。'};
  const debt=E.projectDebt(item),share=E.holdingShare(item);
  if(share<=0 || buyer.cash<equityPrice) return {ok:false,msg:'买方现金不足或份额无效。'};
  const whole=(equityPrice+debt)/share,plan=E.propertySettlement(g,item,whole);
  if(seller.cash+plan.proceeds<0) return {ok:false,msg:'卖方现金不足以支付交易费用。'};
  E.recordPropertySale(g,seller,item,plan,whole,'协议转让（融资随资产转移）',false);
  buyer.cash-=equityPrice;seller.cash+=plan.proceeds;
  seller.assets.realEstate.splice(seller.assets.realEstate.indexOf(item),1);
  const acquired=Object.assign({},item,{dp:equityPrice,cost:equityPrice+debt,projectDebt:debt,buyRound:g.round,legacyAsset:false});
  delete acquired.holdingId;
  buyer.assets.realEstate.push(acquired);E.registerProperty(g,buyer,acquired,item.propertyId);
  E.bump(seller,'marketSells');E.bump(seller,'marketProceeds',plan.proceeds);
  log(g,`${seller.name} 向 ${buyer.name} 转让 ${item.nm}：股权款 ${money(equityPrice)}，随资产转移项目融资 ${money(debt)}，卖方净回款 ${money(plan.proceeds)}`,'info',seller.name,{scope:'shared',participants:[seller.id,buyer.id],pid:seller.id});
  return {ok:true,item:acquired,proceeds:plan.proceeds};
}

/* ------------------------------ 交易：现金/资产互易 ------------------------------ */
/* 整笔持仓协议转让：以持仓编号定位，买方按成交款建立取得成本。
   使用年数与经营合同随资产走，买方取得轮次单独更新。 */
function transferAsset(g,seller,buyer,kind,assetId,price){
  const blk = guardAction(g, seller, 'trade') || guardAction(g, buyer, 'trade');
  if(blk) return blk;
  const key=kind==='stock'?'stocks':kind==='business'?'business':null;
  if(!g || g.over || !g.players.includes(seller) || !g.players.includes(buyer) ||
     seller===buyer || seller.out || buyer.out || seller.finished || buyer.finished ||
     !key || !assetId || !Number.isSafeInteger(price) || price<0)
    return {ok:false,msg:'交易对象、资产或成交金额无效（金额须为非负整数）。'};
  const index=seller.assets[key].findIndex(item=>item.holdingId===assetId),item=seller.assets[key][index];
  if(!item) return {ok:false,msg:'原持仓已变更，请重新查看资产。'};
  if(!Number.isFinite(buyer.cash) || buyer.cash<price || !Number.isFinite(seller.cash))
    return {ok:false,msg:'买方现金不足或现金记录无效。'};
  if(!Number.isFinite(item.cost) || item.cost<0 ||
     (kind==='stock' && (!Number.isSafeInteger(item.shares) || item.shares<=0)))
    return {ok:false,msg:'持仓成本或数量无效，无法转让。'};
  const oldCost=kind==='stock'?item.cost*item.shares:item.cost;
  if(!Number.isFinite(oldCost)) return {ok:false,msg:'持仓总成本无效，无法转让。'};
  const acquired=Object.assign({},item,{cost:kind==='stock'?price/item.shares:price,
    buyRound:g.round,acquiredAge:E.ageOf(g,buyer),acquiredFrom:seller.id});
  if(item.operating) acquired.operating=Object.assign({},item.operating);
  if(item.orgContract) acquired.orgContract=Object.assign({},item.orgContract);
  delete acquired.holdingId;
  E.stampAsset(g,acquired,key);E.holdingId(g,acquired);
  buyer.cash-=price;seller.cash+=price;
  seller.assets[key].splice(index,1);buyer.assets[key].push(acquired);
  const record={type:'协议转让',kind:key,name:E.assetLabel(item),sourceHoldingId:assetId,holdingId:acquired.holdingId,
    seller:seller.id,buyer:buyer.id,round:g.round,age:E.ageOf(g,buyer),price,
    sellerCost:oldCost,gain:price-oldCost,shares:kind==='stock'?item.shares:null};
  E.assetMarket(g).trades.push(record);
  E.bump(seller,'marketSells');E.bump(seller,'marketProceeds',price);
  E.bump(buyer,'dealsBought');E.bump(buyer,'investTotal',price);
  log(g,`${seller.name} 以 ${money(price)} 向 ${buyer.name} 转让 ${E.assetLabel(item)}；卖方成本 ${money(oldCost)}，买方取得成本 ${money(price)}`,'info',seller.name,{scope:'shared',participants:[seller.id,buyer.id],pid:seller.id});
  return {ok:true,item:acquired,proceeds:price,record};
}
/* 202 多人联合购买：全部校验与落账集中于动作层，强绑定当前未决定机会与整套成交数据，任一参与方不合格即整笔拒绝、零扣款、绝不降级独购 */
function buyDealJoint(g, card, parts){
  if(!g || g.over) return { ok:false, msg:'本局已结束，不能执行联合购买。' };
  if(E.hasPendingDebts(g)) return { ok:false, msg:'存在未处理的资金缺口，请先完成补款。' };
  if(investmentClosed(g)) return { ok:false, msg:'本次投资已决定，不能重复买入。' };
  if(E.isSolo(g) || g.players.length < 2) return { ok:false, msg:'多人联合购买仅在多人模式生效。' };
  const p = E.current(g);
  const blk = guardAction(g, p, 'deal');
  if(blk) return blk;
  const P = g.pending;
  if(!P || !['opportunity','opportunity202'].includes(P.type) || P.p !== p.id || P.propertyMarket){
    return { ok:false, msg:'当前没有待决定的投资机会，不能执行联合购买。' };
  }
  if(P.flow && P.flow.view === 'choices') return { ok:false, msg:'请先选定当前投资机会卡片后再联合购买。' };
  if(!P.deal || !E.dealMatchesPending(g, P, card) || !sameLockedDeal(P.deal, card, g, P)){
    return { ok:false, msg:'提交的投资卡与当前待决定机会不一致或凭据已过期，已拒绝联合购买。' };
  }
  const baseTerms = (E.lockedDealTerms && E.lockedDealTerms(g, P, P.deal)) || P.deal;
  const deal = E.priceDeal(g, baseTerms);
  if(!deal || deal.kind !== 'realestate' || !deal.joint) return { ok:false, msg:'该资产不支持多人联合购买。' };
  if(!Array.isArray(parts) || !parts.length) return { ok:false, msg:'请至少选择一位有效的合购出资人。' };
  const total = dealCost(g, deal, 1);
  if(!Number.isSafeInteger(total) || total <= 0) return { ok:false, msg:'首付金额无效，无法联合购买。' };
  const seenIds = new Set([p.id]);
  const cleanParts = [];
  for(const raw of parts){
    if(!raw || typeof raw !== 'object') return { ok:false, msg:'合购参与人参数无效。' };
    const oid = raw.id, amt = raw.amt;
    if(!Number.isInteger(oid) || oid < 0 || oid >= g.players.length) return { ok:false, msg:'合购参与人不存在。' };
    if(seenIds.has(oid)) return { ok:false, msg:'合购参与人不能重复或包含牵头人自身。' };
    seenIds.add(oid);
    const o = g.players[oid];
    const oBlk = guardAction(g, o, 'deal');
    if(oBlk) return { ok:false, msg:`${o.name} 当前不可参与合购：${oBlk.msg}` };
    if(typeof amt !== 'number' || !Number.isSafeInteger(amt) || amt <= 0){
      return { ok:false, msg:`${o.name} 的合购出资额须为大于 0 的整数。` };
    }
    cleanParts.push({ id:oid, player:o, amt });
  }
  const partnerSum = cleanParts.reduce((s, x)=>s + x.amt, 0);
  const mine = total - partnerSum;
  if(!Number.isSafeInteger(mine) || mine <= 0){
    return { ok:false, msg:'牵头玩家需要承担部分首付，合作方出资合计不能达到或超过首付总额。' };
  }
  if(!canPay(p, mine)) return { ok:false, msg:`你的现金不足以承担首付 ${money(mine)}。` };
  for(const x of cleanParts){
    if(!canPay(x.player, x.amt)) return { ok:false, msg:`${x.player.name} 当前现金不足以参与本次合购。` };
  }
  const eFull = dealEnergy(deal), ePart = Math.round(eFull * 0.6);
  if(Math.round(p.energy) < eFull) return { ok:false, msg:`你的精力不足，无法牵头本次联合购买（需 ${eFull} 点）。` };
  for(const x of cleanParts){
    if(Math.round(x.player.energy) < ePart) return { ok:false, msg:`${x.player.name} 当前精力不足以参与本次联合购买。` };
  }
  /* 全部前置校验通过后才统一落账：按整套成交数据建立实体并按份额分配元级尾差 */
  const all = [{ player:p, amt:mine, isLead:true }, ...cleanParts.map(x=>({ player:x.player, amt:x.amt, isLead:false }))];
  const weights = all.map(x=>x.amt);
  const costs = E.splitInt(deal.cost, weights);
  const rents = E.splitInt(deal.capital ? 0 : (deal.rent || 0), weights);
  const cfs = E.splitInt(deal.capital ? 0 : (deal.cf || 0), weights);
  const participantIds = all.map(x=>x.player.id);
  const fRate = (window.YIELD && window.YIELD.mortgageRate) || 0.0041;
  const wholeSpec = { wholeCost:deal.cost, wholeDp:total, rent:deal.capital ? 0 : (deal.rent || 0), capital:!!deal.capital };
  E.spendEnergy(p, eFull);
  cleanParts.forEach(x=>E.spendEnergy(x.player, ePart));
  let sharedProperty = null;
  const holdings = [];
  all.forEach((entry, idx)=>{
    const pl = entry.player;
    const sh = entry.amt / total;
    const partCost = costs[idx];
    const partDebt = Math.max(0, partCost - entry.amt);
    const partRent = rents[idx];
    const partCf = cfs[idx];
    pl.cash -= entry.amt;
    const item = {
      capital: !!deal.capital,
      opProfile: deal.opProfile,
      tier: deal.tier,
      nm: deal.nm + '（共有）',
      dp: entry.amt,
      cost: partCost,
      projectDebt: partDebt,
      financingRate: fRate,
      cf: partCf,
      rent: partRent,
      share: sh,
      joint: true
    };
    pl.assets.realEstate.push(item);
    E.stampAsset(g, item, 'realEstate');
    if(!sharedProperty) sharedProperty = E.registerProperty(g, pl, item, null, wholeSpec);
    else E.registerProperty(g, pl, item, sharedProperty.id, wholeSpec);
    holdings.push({ pid:pl.id, share:sh, dp:entry.amt, cost:partCost, debt:partDebt, rent:partRent, cf:partCf, propertyId:sharedProperty.id, holdingId:item.holdingId });
    E.bump(pl, 'dealsBought');
    E.bump(pl, 'investTotal', entry.amt);
    E.bump(pl, 'cfGained', partCf);
    if(entry.isLead){
      E.milestone(g, pl, `第 ${g.round} 轮与 ${cleanParts.length} 位玩家联合购买「${deal.nm}」，出资 ${money(entry.amt)}（占比 ${(sh*100).toFixed(1)}%），月现金流 +${money(partCf)}`, 'good');
      log(g, `${pl.name} 联合购买 ${deal.nm}，出资 ${money(entry.amt)}（占比 ${(sh*100).toFixed(1)}%），月现金流 +${money(partCf)}`, 'good', pl.name, { scope:'shared', participants:participantIds, pid:pl.id });
    } else {
      E.milestone(g, pl, `第 ${g.round} 轮参与联合购买「${deal.nm}」，出资 ${money(entry.amt)}（占比 ${(sh*100).toFixed(1)}%），月现金流 +${money(partCf)}`, 'good');
      log(g, `${pl.name} 参与联合购买 ${deal.nm}，出资 ${money(entry.amt)}（占比 ${(sh*100).toFixed(1)}%），月现金流 +${money(partCf)}`, 'good', pl.name, { scope:'shared', participants:participantIds, pid:pl.id });
    }
  });
  if(P.flow) decideOpportunity(g, 'bought');
  return { ok:true, mine, total, propertyId:sharedProperty.id, holdings };
}

function trade(g, aId, bId, cashFromA, priceLabel){
  if(!g || g.over) return { ok:false, msg:'本局已结束，不能执行转账。' };
  if(!Number.isInteger(aId) || !Number.isInteger(bId)) return { ok:false, msg:'转账双方身份无效。' };
  const a = g.players[aId], b = g.players[bId];
  if(!a || !b) return { ok:false, msg:'转账玩家不存在。' };
  if(a.id === b.id) return { ok:false, msg:'不能向自己转账。' };
  const blk = guardAction(g, a, 'trade') || guardAction(g, b, 'trade');
  if(blk) return blk;
  if(a.out || b.out || a.finished || b.finished || E.lifeComplete(g, a) || E.lifeComplete(g, b)){
    return { ok:false, msg:'只能与仍在行动的玩家进行转账。' };
  }
  if(typeof cashFromA !== 'number' || !Number.isSafeInteger(cashFromA) || cashFromA <= 0){
    return { ok:false, msg:'转账金额须为大于 0 的整数。' };
  }
  if(cashFromA > a.cash){
    return { ok:false, msg:`现金不足：需要 ${money(cashFromA)}，当前可用 ${money(a.cash)}。` };
  }
  a.cash -= cashFromA;
  b.cash += cashFromA;
  log(g, `${a.name} 向 ${b.name} 支付 ${money(cashFromA)}${priceLabel?'（'+priceLabel+'）':''}`, 'info', a.name, { scope:'shared', participants:[a.id, b.id], pid:a.id });
  return { ok:true, amount:cashFromA };
}

/* ------------------------------ 导出 ------------------------------ */
window.Act = {
  canPay, dealCost, opportunityState, decideOpportunity, chooseDeck, buyDeal, buyDealJoint, sellOpportunity, marketImpact, applyMarketQuote, marketOptions, marketSell,
  marketBusinessLimit, marketPendingDisasters, canCompleteMarket, matchDisasterAsset,
  payDoodad, doCharity, addBaby, doDownsized, takeLoan, prepayLoan, repayLoan,
  buyFTBusiness, openFranchise, buyDream, ftEvent,
  exerciseOption, openShort, coverShort, escapeRatRace, buyoutQuote, buyout, trade,
  /* 人生模拟：精力校验 / 休假 / 补缺口 / 求职 */
  energyCost, dealEnergy, needEnergy, vacation, payDeficit, payCashDebt, huntJob,
  /* 单人模式：机构接盘（投资卡转让）与机构合伙（联合购买的替代） */
  buyDealWithOrg, orgPartnerPlan, buyPropertyListing, transferProperty, transferAsset,
  /* 现金不变式：付不出时的两条出路 + 破产 */
  liquidate: E.liquidate, declareBankruptcy: E.declareBankruptcy
};
})();
