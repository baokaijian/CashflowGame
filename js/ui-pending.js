/* ==========================================================================
   ui-pending.js — 卡片结算弹层（机会 / 市场 / 额外支出 / 慈善 / 孩子 / 失业 / 企业 / 梦想 / 事件）
   ========================================================================== */
(function(){
'use strict';
const E = window.Engine, A = window.Act, U = window.UI;
const $ = U.$, $$ = U.$$, esc = U.esc, money = U.money;
const G = () => window.UiGame.Game;
/* 共享设备临时交接许可：仅存于当前窗口内存，绝不写入存档，关闭/切人/恢复即自动清除。 */
const Handover = { game:null, pending:null, viewerPid:null, debtId:null };
function clearHandover(){
  Handover.game = null; Handover.pending = null; Handover.viewerPid = null; Handover.debtId = null;
}

/* ------------------------------ 卡面渲染 ------------------------------ */
/* ⚠️ 关键约定：不同牌堆的卡片字段结构完全不同 ——
   投资卡（小额理财/大额置业/资本利得/现金流）是「可买标的」，字段是 cost / dp / cf / price / min / max；
   行情卡是「报价 / 事件」，字段是 prop / target / rate / pct，**没有成本与月现金流**；
   额外支出卡连 kind 都没有，字段是 cost / extraPay。
   所以必须先按【牌堆】分流，再按 kind 细分；只按 kind 分支会让行情卡读到 undefined → $NaN。 */

const r = (k,v) => `<div class="kv"><span class="kv__k">${k}</span><span class="kv__v">${v}</span></div>`;
const sign = n => (n>=0?'+':'') + money(n);          /* 负数不再渲染成 "+-¥100" */
const DECK_LABEL = { small:'小额理财', big:'大额置业', capgain:'杠杆交易', cashflow:'大额现金流', market:'市场行情', doodad:'额外支出' };
/* 202 的行情卡大多没有 nm，按 kind 给一个像样的标题 */
const MARKET_TITLE = {
  stock:'股票报价', realestate:'物业收购报价', business:'企业收购要约', collectible:'收藏品报价',
  land:'土地收购报价', savings:'存单 / 债权到期', rentDelta:'租金调整', disaster:'资产损毁', doodadLink:'市场真空期'
};
function cardface(label, id, title, rows, note){
  return `<div class="cardface">
      <div class="cardface__no">${label}${id ? ' · ' + esc(id) : ''}</div>
      <div class="cardface__title">${esc(title)}</div>
      ${rows}
      ${note?`<p class="hint" style="margin-top:10px">${esc(note)}</p>`:''}
    </div>`;
}

/* 行情卡：报价 / 事件，只描述「有人出什么价、谁受影响」 */
function marketFace(card){
  const rate = (card.rate == null ? 1 : card.rate);
  let rows = '';
  switch(card.kind){
    case 'stock': {
      const sym = E.canonicalSymbol(card.symbol);
      const s2 = E.symbolInfo(sym);
      rows = r('标的', esc((s2 ? s2.nm + ' ' : '') + sym))
           + (s2 ? r('板块', esc(s2.board)) : '')
           + r('市场报价', money(card.price) + ' / 股');
      break;
    }
    case 'realestate':  rows = r('标的物业', esc(card.prop || '不限')) + r('收购报价', money(card.price)); break;
    case 'business':    rows = r('收购方式', '按你的购入价 × ' + rate) + r('成交比例', Math.round(rate*100) + '%'); break;
    case 'collectible': rows = r('标的', esc(card.prop || '收藏品')) + r('市场报价', money(card.price) + ' / 单位'); break;
    case 'land':        rows = r('标的', esc(card.prop || '土地')) + r('收购报价', money(card.price)); break;
    case 'savings':     rows = r('兑现比例', '本金的 ' + Math.round(rate*100) + '%'); break;
    case 'rentDelta':   rows = r('租金变动', (card.pct>0?'+':'') + Math.round(card.pct*100) + '%')
                            + r('影响范围', '全体出租房产'); break;
    case 'disaster':    rows = r('受灾标的', esc(card.target || '房产 / 土地')) + r('损失', '资产归零'); break;
  }
  const sym = card.symbol && E.symbolInfo(card.symbol);
  const title = card.nm || (sym ? sym.nm + ' 报价' : '') || MARKET_TITLE[card.kind] || '市场行情';
  return cardface('市场行情', card.id, title, rows, card.note);
}

/* 额外支出卡：数据里没有 kind，必须按牌堆识别 */
function doodadFace(card, cost){
  /* 卡面显示的必须是【实际金额】：消费档次系数由社会等级决定，
     卡面写标价、弹层写实付，会让人以为系统算错了。 */
  const amount = cost ? cost.cost : card.cost;
  const extra  = cost ? cost.extraPay : (card.extraPay || 0);
  let rows = r('需支付', money(amount));
  if(extra) rows += r('每月额外支出', sign(extra));
  return cardface('额外支出', card.id, card.nm || '额外支出', rows, card.note);
}

/* 投资卡：可买标的，字段完整 */
/* solo 只用于把「可多人联合购买」改成单人下正确的说法 ——
   单人局里没有「多人」，写着可多人联合会让人以为还能拉人。 */
/* 净回报率 = 月现金流 × 12 ÷ 投入。
   这是比较不同投资机会时唯一该看的指标 —— 绝对金额会骗人：
   大额卡的现金流一定更大，但回报率可能更低。 */
function rateRow(invest, flow){
  if(!(invest > 0) || typeof flow !== 'number' || !isFinite(flow)) return '';
  return r('净回报', `${(flow * 12 / invest * 100).toFixed(1)}% / 年`);
}
function dealFace(deckName, card, solo){
  let rows = '';
  switch(card.kind){
    case 'stock':
      rows = r('标的', esc(card.symbol)) + r('单价', money(card.price)+' / 股')
           + (card.range ? r('可买数量', `${card.min} — ${card.max} 股`) : '')
           + r('成本合计', money(card.price*(card.min||1))+' 起');
      break;
    case 'option':
      rows = r('标的', esc(card.symbol)) + r('类型', card.dir==='call'?'看涨期权 Call':'看跌期权 Put')
           + r('行权价', money(card.strike)) + r('权利金', money(card.premium)+' / 股 × 100 股 = ' + money(card.premium*100))
           + r('有效期', '3 回合');
      break;
    case 'straddle':
      rows = r('标的', esc(card.symbol)) + r('结构', '同时买入看涨 + 看跌')
           + r('行权价', money(card.strike)) + r('合计权利金', money(card.premium*100)) + r('有效期', '3 回合');
      break;
    case 'realestate':
      rows = r('买价', money(card.cost)) + r('首付', money(card.dp))
           + r('月现金流', sign(card.cf)) + (card.capital? r('租金','无租金收入') : card.rent? r('租金', money(card.rent)+' / 月'):'')
           + rateRow(card.dp, card.cf)
           + (card.joint? r('202 规则', solo ? '可与机构合伙购买' : '可多人联合购买'):'')
           + (card.capital? r('类型','资本利得型 · 无现金流'):'');
      break;
    case 'business':
      rows = r('成本', money(card.cost)) + r('月现金流', sign(card.cf)) + rateRow(card.cost, card.cf)
           + (card.risky? r('风险','受行情卡影响，可能枯竭'):'');
      break;
    case 'savings':
      rows = r('本金', money(card.cost)) + r('月利息', sign(card.interest)) + rateRow(card.cost, card.interest);
      break;
    case 'land':
      rows = r('成本', money(card.cost)) + r('月现金流','¥0（等待市场报价）');
      break;
    case 'collectible':
      rows = card.unit ? r('单价', money(card.price)+' / 单位') + r('可买数量', `${card.min} — ${card.max}`)
                       : r('成本', money(card.cost));
      break;
    default:
      if(card.price != null) rows = r('报价', money(card.price));
  }
  return cardface(DECK_LABEL[deckName] || '投资机会', card.id, card.nm || card.symbol || '卡片', rows, card.note);
}

function face(deckName, card, cost, solo){
  if(!card) return '';
  if(deckName === 'market') return marketFace(card);
  if(deckName === 'doodad') return doodadFace(card, cost);
  return dealFace(deckName, card, solo);
}
function foot(btns){ return `<div class="modal__foot">${btns}</div>`; }
function finishTurnAction(){
  const g = G().g;
  E.clearPending(g);
  U.closeModal();
  window.UiGame.renderAll();
  if(g && g.pending) showPending();
}

/* ------------------------------ 主分发 ------------------------------ */
function showPending(){
  const game = G(), g = game.g;
  if(!g) return;
  if(!g.over && E.hasPendingDebts(g) && !(g.pending && g.pending.debtId)){
    E.activatePendingDebt(g);
  }
  const P = g.pending;
  if(!P) return;
  const p = g.players[P.p];
  if(['opportunity','opportunity202'].includes(P.type)&&A.opportunityState(g).decision)return showInvestmentOpportunity(g,p,P);
  if(P.propertyMarket && ['opportunity','opportunity202'].includes(P.type)) return showPropertyMarket(g,p,P);
  switch(P.type){
    case 'info':          return showInfo(g, p, P);
    case 'rest':          return showRest(g, p, P);
    case 'deficit':       return showDeficit(g, p, P);
    case 'opportunity':   return showOpportunity(g, p, P);
    case 'opportunity202':return showOpportunity202(g, p, P);
    case 'market':        return showMarket(g, p, P);
    case 'doodad':        return showDoodad(g, p, P);
    case 'charity':       return showCharity(g, p, P);
    case 'baby':          return showBaby(g, p, P);
    case 'downsized':     return showDownsized(g, p, P);
    case 'business':      return showBusiness(g, p, P);
    case 'dream':         return showDream(g, p, P);
    case 'ftEvent':       return showFTEvent(g, p, P);
  }
}

/* ------------------------------ 通用 ------------------------------ */
function showInfo(g, p, P){
  U.openModal(`
    <div class="modal__head"><h3>${P.ico || ''} ${esc(P.title)}</h3></div>
    <div class="modal__body"><p class="muted">${esc(P.msg||'')}</p></div>
    ${foot(`<button class="btn btn--primary" data-ok>确定</button>`)}`,
    { onMount(m, token){
      let submitted = false;
      const okBtn = $('[data-ok]',m);
      okBtn.onclick = ()=>{
        if(submitted || okBtn.disabled || !U.isModalActive(token) || !m.isConnected || G().g !== g || g.pending !== P || g.cur !== p.id) return;
        submitted = true; okBtn.disabled = true;
        finishTurnAction();
      };
    } });
}

/* ------------------------------ 投资机会格 ------------------------------ */
function opportunityProgress(P){
  return `<p class="hint" data-opportunity-progress>投资决定：${P.flow.decision?'已完成':'待处理'}${P.market?` · 行情事项：${P.flow.marketDone?'已完成':'待处理'}`:''}。每次机会只买一类项目${P.market?'，两项均完成后结束':''}。</p>`;
}
function activeInvestment(g,P,m,token){return (!token || U.isModalActive(token)) && m.isConnected && G().g===g && g.pending===P && !(P.flow&&P.flow.decision);}
function finishInvestment(g,p,P,decision='bought'){
  if(G().g!==g||g.pending!==P)return;
  if(decision==='skipped'&&!P.flow.decision){
    E.bump(p,'dealsPassed');
    E.log(g,`${p.name} 放弃本次投资${P.deal?'【'+(P.deal.nm||P.deal.symbol)+'】':''}；${P.market&&!P.flow.marketDone?'行情仍待处理':'投资决定已完成'}`,'info',p.name);
  }
  A.decideOpportunity(g,decision);
  if(P.market&&!P.flow.marketDone)setMarketOnly(g,p,P);else finishTurnAction();
  window.UiGame.saveState();
}
function showOpportunity(g,p,P){showInvestmentOpportunity(g,p,P);}
function showOpportunity202(g,p,P){showInvestmentOpportunity(g,p,P);}
function showInvestmentOpportunity(g,p,P){
  const flow=A.opportunityState(g),advanced=g.rule==='202';
  if(flow.decision){
    if(P.market&&!flow.marketDone)return setMarketOnly(g,p,P);
    return finishTurnAction();
  }
  if(flow.view!=='choices'&&P.deal){
    if(P.market && !E.isMarketImpactApplied(g, P, P.market)){
      P.impact=A.marketImpact(g,P.market);P.quoteRecorded=true;
      if(E.hasPendingDebts(g)){
        E.activatePendingDebt(g);
        window.UiGame.renderAll();window.UiGame.saveState();
        return showPending();
      }
    }
    return showDealCard(g,p,P.deal,P);
  }
  const opts=advanced?
    [{k:'capgain',ico:'📈',t:'杠杆交易',d:'股票 / 期权 / 做空 / 法拍房等资本利得型交易'},
     {k:'cashflow',ico:'🏢',t:'大额现金流',d:'大型房地产与企业投资，可联合购买'}]:
    [{k:'small',ico:'💡',t:'小额理财',d:'成本较低、回报较小的投资机会'},
     {k:'big',ico:'🏦',t:'大额置业',d:'经营项目投入约 4.3万—16.13万元，房产首付约 19.35万—58.05万元。请按具体项目备足资金，并保留生活与还贷周转金。'}];
  U.openModal(`<div class="modal__head"><h3>💡 投资机会${advanced?'（202）':''} · 选择方向</h3></div>
    <div class="modal__body">${opportunityProgress(P)}
      <p class="hint">两类方向可以来回比较，最终只做一笔买入或放弃决定。每类首次考察消耗研究精力，已看过的卡片会保留，返回不重新抽牌或重复收费。</p>
      <div class="picklist">${opts.map(o=>`<button class="pick" data-k="${o.k}"><span class="pick__ico">${o.ico}</span><span><span class="pick__t">${o.t}</span><span class="pick__d">${flow.cards[o.k]?'已考察：'+esc(flow.cards[o.k].nm||flow.cards[o.k].symbol):o.d}</span></span><span class="pick__go">›</span></button>`).join('')}</div>
      <div class="sec__total"><span>你的现金</span><b>${money(p.cash)}</b></div>
      <div class="sec__total"><span>你的精力</span><b>${Math.round(p.energy)}</b></div>
      ${P.market?`<div class="sec__title">同时抽到的行情卡${flow.marketDone?'（已处理）':'（待处理）'}</div>${face('market',P.market)}`:''}
    </div>${foot(`<button class="btn btn--text" data-skip>放弃投资</button><button class="btn btn--tonal" data-property-market>查看再次挂牌房产（${E.propertyListings(g).length}）</button>${P.market&&!flow.marketDone?'<button class="btn btn--primary" data-market>处理行情卡</button>':''}`)}`,
    {onMount(m, token){
      $('[data-skip]',m).onclick=()=>{if(activeInvestment(g,P,m,token))finishInvestment(g,p,P,'skipped');};
      $('[data-property-market]',m).onclick=()=>{if(!activeInvestment(g,P,m,token))return;delete P.deal;delete P.deckName;flow.view='choices';P.propertyMarket=true;showPropertyMarket(g,p,P);window.UiGame.saveState();};
      const market=$('[data-market]',m);if(market)market.onclick=()=>{if(U.isModalActive(token)&&m.isConnected)setMarketOnly(g,p,P);};
      $$('[data-k]',m).forEach(b=>b.onclick=()=>{
        if(!activeInvestment(g,P,m,token))return;
        const r=A.chooseDeck(g,b.dataset.k);if(!r.ok)return U.toast(r.msg,'err');
        showPending();window.UiGame.saveState();
      });
    }});
}

/* 已卖出的实体房产在下一回合起挂牌，一次投资机会承接一份。 */
function showPropertyMarket(g,p,P){
  if(P.market && !E.isMarketImpactApplied(g, P, P.market)){
    P.impact=A.marketImpact(g,P.market);P.quoteRecorded=true;
    if(E.hasPendingDebts(g)){
      E.activatePendingDebt(g);
      window.UiGame.renderAll();window.UiGame.saveState();
      return showPending();
    }
  }
  const plans=E.propertyListings(g),energy=A.energyCost('realEstate');
  U.openModal(`
    <div class="modal__head"><h3>🏠 再次挂牌房产</h3></div>
    <div class="modal__body">
      <p class="hint">这里是本局已经卖出的房产，保留原编号与历史。卖出后的下一回合起可承接，每次投资机会可买一份；买入价格是本人所获份额的总价，首付之外由项目融资承担。</p>
      ${plans.length?plans.map(x=>`<div class="sec" data-property-listing="${esc(x.listingId)}">
        <div class="sec__title">${esc(x.nm)} · ${(x.share*100).toFixed(1)}% 份额</div>
        <p class="hint">房产编号 ${esc(x.propertyId)} · 已记录 ${x.heldYears} 年 · 历史 ${x.history.length} 笔</p>
        <div class="rowlist">
          <div class="rowlist__row"><span>本人成交总价</span><b>${money(x.cost)}</b></div>
          <div class="rowlist__row"><span>首付 / 项目融资</span><b>${money(x.dp)} / ${money(x.debt)}</b></div>
          <div class="rowlist__row"><span>费用 / 实付现金</span><b>${money(x.fee)} / ${money(x.need)}</b></div>
          <div class="rowlist__row"><span>租金 / 月净现金流</span><b>${money(x.rent)} / ${money(x.cf)}</b></div>
        </div>
        ${U.operatingPreview(p,'realEstate',x)}
        <p class="hint">${x.history.slice(-4).map(h=>`第 ${h.round} 轮 ${esc(h.type)}，份额 ${((h.share||0)*100).toFixed(1)}%`).join('；')}</p>
        <button class="btn btn--primary" data-buy-listing="${esc(x.listingId)}" ${p.cash<x.need || Math.round(p.energy)<energy?'disabled':''}>确认承接（精力 ${energy}）</button>
      </div>`).join(''):'<p class="muted">目前没有可承接的挂牌房产。房产卖出后，从下一回合起在这里出现。</p>'}
      <p class="hint">你的现金 ${money(p.cash)} · 精力 ${Math.round(p.energy)}。买入后租金沿用该房产记录，融资利息按本次余额计算。</p>
    </div>
    ${foot('<button class="btn btn--text" data-back>返回投资方向</button><button class="btn btn--tonal" data-loan>先贷款</button>')}`,
    {onMount(m, token){
      let submitted = false;
      $('[data-back]',m).onclick=()=>{
        if(submitted || !U.isModalActive(token) || !m.isConnected || G().g !== g || g.pending !== P) return;
        delete P.propertyMarket;
        showPending();
        window.UiGame.saveState();
      };
      $('[data-loan]',m).onclick=()=>{
        if(submitted || !U.isModalActive(token) || !m.isConnected || G().g !== g || g.pending !== P) return;
        U.closeModal();
        window.UiGame.onMenu('loan');
      };
      $$('[data-buy-listing]',m).forEach(b=>b.onclick=()=>{
        if(submitted || b.disabled || !b.isConnected || !U.isModalActive(token) || !activeInvestment(g,P,m,token) || !P.propertyMarket) return;
        const plan=plans.find(x=>x.listingId===b.dataset.buyListing);
        if(!plan) return;
        submitted = true; b.disabled = true;
        const r=A.buyPropertyListing(g,plan.listingId,plan);
        if(!r.ok){
          submitted = false; b.disabled = false;
          U.toast(r.msg||'承接失败，请刷新后重试','err');
          showPropertyMarket(g,p,P);
          return;
        }
        delete P.propertyMarket;
        finishInvestment(g,p,P);
        window.UiGame.renderAll();U.toast('承接成功，房产编号与历史已保留','ok');checkEscapePrompt(g,p);
      });
    }});
}

/* ------------------------------ 投资卡决策 ------------------------------ */
function showDealCard(g, p, card, P){
  P=P || g.pending || {};
  card=E.priceDeal(g,card);
  const unitDeal = card.kind==='stock' || (card.kind==='collectible' && card.unit);
  const qty = unitDeal ? (card.min||1) : 1;
  const cost = A.dealCost(g, card, qty);
  const affordable = p.cash >= cost;
  const eCost = A.dealEnergy(card);                 /* 与 engine 共用同一份映射，界面上显示的即为实扣 */
  const energyOK = Math.round(p.energy) >= eCost;
  const minCost = A.dealCost(g, card, card.min||1);
  const others = g.players.filter(x=>x.id!==p.id && !x.out && !x.finished);
  const jointOthers = others.filter(x=>!E.isPaused(x));
  const maskOpp = oid => !!(window.UiGame && window.UiGame.isOpponentMasked && window.UiGame.isOpponentMasked(g, oid));
  const solo = E.isSolo(g);
  const sellOthers = solo ? [] : jointOthers;
  /* 机构合伙的分账读自引擎的纯函数 —— 界面上写的数字必须与实扣一致 */
  const orgPlans = window.OPERATIONS.partners.map(x=>A.orgPartnerPlan(g,card,x.id));
  let orgPlan=orgPlans.find(x=>x.contract.id===(P.orgPartnerId||'balanced'))||orgPlans[0];

  const qtyHtml = unitDeal ? `
    <div class="sec__title">购买数量（${card.min} — ${card.max}）</div>
    ${sellOthers.length ? `<p class="hint">此数量仅影响你本人购买。转让时，受让人固定按最低数量（${card.min} ${card.kind==='stock'?'股':'单位'}）承接。</p>` : ''}
    <div class="number-row">
      <div class="stepper"><button data-minus>−</button>
        <input id="qty" type="number" value="${card.min}" min="${card.min}" max="${card.max}" step="${card.kind==='collectible'?10:100}">
        <button data-plus>+</button></div>
      <button class="btn btn--s btn--outline" data-max>全部买入（${money(card.price*card.max)}）</button>
    </div>`: '';

  const jointHtml = (card.kind==='realestate' && card.joint) ? (solo ? `
    <div class="sec__title" style="margin-top:12px">选择购买方案</div>
    <p class="hint">选中方案即生效。机构出资比例是首付的分担比例，同时对应资产、收益和出售权益；管理费只从你的正现金流中扣除。</p>
    <div class="rowlist" data-partner-plans>
      <label class="rowlist__row" style="display:block">
        <input type="radio" name="orgPlan" value="independent" ${P.useOrgPartner?'':'checked'}>
        <b>独立购买</b> · 你持有 100% 权益<br>
        <span class="hint">你的首付 ${money(cost)} · 月净现金流 ${money(card.cf||0)} · 买入精力 ${eCost}</span>
      </label>
      ${orgPlans.map(plan=>`<label class="rowlist__row" style="display:block">
        <input type="radio" name="orgPlan" value="${plan.contract.id}" ${P.useOrgPartner&&plan.contract.id===orgPlan.contract.id?'checked':''}>
        <b>${esc(plan.contract.name)}</b> · 机构承担 ${Math.round(plan.orgShare*100)}% 首付 · 你持有 ${Math.round(plan.share*100)}% 权益<br>
        <span class="hint">${esc(plan.contract.note)}<br>你的首付 ${money(plan.mine)} · 月净现金流 ${money(plan.cf)} · 管理费 ${money(plan.fee)}/月 · 买入精力 ${plan.energy}</span>
        ${U.operatingPreview(p,'realEstate',{nm:card.nm,opProfile:card.opProfile,tier:card.tier,share:plan.share,cf:plan.grossCf,orgContract:plan.contract})}
      </label>`).join('')}
    </div>` : `
    <div class="sec__title" style="margin-top:12px">202 联合购买</div>
    <p class="hint">可与多名处于可行动状态的玩家共同购买，按出资比例分配现金流与资本利得。需要首付 ${money(card.dp)}，你的现金 ${money(p.cash)}。</p>
    <div class="rowlist" id="jointRows">
      ${jointOthers.length ? jointOthers.map(o=>`<div class="rowlist__row">
        <span><input type="checkbox" data-jp="${o.id}"> ${o.icon} ${esc(o.name)}${maskOpp(o.id) ? '' : `（现金 ${money(o.cash)}）`}</span>
        <input type="number" class="textfield" style="width:120px;padding:6px 8px" data-jamt="${o.id}" value="0" step="1" min="0">
      </div>`).join('') : '<p class="muted">当前没有可参与合购的其他玩家（休养 / 暂停或已终龄玩家不可出资）。</p>'}
      <div class="rowlist__row"><span>你需出资</span><b id="jointMine">${money(card.dp)}</b></div>
    </div>`) : '';

  /* ★ 单人模式【没有】机会转让这条路 —— 遇到机会只有「买入」或「放弃」。
     把一张自己吃不下的投资机会卖出去换现金，现实里并无对应场景
     （机构完全可以自己找项目，不必为你「看过一眼」付费）。
     多人模式照常可以卖给其他玩家。 */
  const sellMinQty = unitDeal ? (card.min || 1) : 1;
  const sellUnit = card.kind === 'stock' ? '股' : (unitDeal ? '单位' : '');
  const sellDealCost = A.dealCost(g, card, sellMinQty);
  const sellSummaryText = fee => {
    if(!Number.isSafeInteger(fee) || fee < 0) return '转让费须为非负整数';
    const total = sellDealCost + fee;
    return unitDeal
      ? `受让固定 ${sellMinQty} ${sellUnit} × ${money(card.price)}，买入款 ${money(sellDealCost)} + 转让费 ${money(fee)} = 合计 ${money(total)}`
      : `受让买入款 ${money(sellDealCost)} + 转让费 ${money(fee)} = 合计 ${money(total)}`;
  };
  const sellHtml = (!solo && sellOthers.length) ? `
    <div class="sec__title" style="margin-top:12px">把投资卡卖给其他玩家</div>
    <p class="hint">自己买不起时，可以把抽到的投资卡出售给其他玩家换取现金（对方需自付买入款与转让费${unitDeal ? `；固定按最低 ${sellMinQty} ${sellUnit}承接，不受上方本人买入数量影响` : ''}）。</p>
    <div class="rowlist">
      ${sellOthers.map(o=>`<div class="rowlist__row" style="flex-wrap:wrap;gap:6px">
        <span style="flex:1 1 200px">${o.icon} ${esc(o.name)}${maskOpp(o.id) ? '' : `（现金 ${money(o.cash)}）`}<br><span class="hint" data-sell-summary="${o.id}">${esc(sellSummaryText(1000))}</span></span>
        <span><input type="number" class="textfield" style="width:110px;padding:6px 8px" data-sp="${o.id}" value="1000" step="500" min="0">
        <button class="btn btn--s btn--outline" data-sellto="${o.id}">出售</button></span>
      </div>`).join('')}
    </div>` : '';

  U.openModal(`
    <div class="modal__head"><h3>${card.deck==='big'||card.deck==='cashflow'?'🏢':'💡'} ${esc(card.nm||card.symbol)}</h3></div>
    <div class="modal__body">
      ${opportunityProgress(P)}${face(card.deck, card, null, solo)}
      <p id="purchaseMode" class="hint"></p>
      <div class="sec__total"><span>你需支付</span><b class="money" id="needCost">${money(cost)}</b></div>
      <div class="sec__total"><span>你的现金</span><span id="purchaseCash" class="money ${affordable?'':'neg'}">${money(p.cash)}</span></div>
      <p id="purchaseFunding" class="hint"></p>
      <div class="sec__total"><span>需要精力（研究 + 筹建）</span><span id="needEnergy" class="money ${energyOK?'':'neg'}">${eCost} / 当前 ${Math.round(p.energy)}</span></div>
      <p id="energyHint" class="hint" ${energyOK?'hidden':''}>精力不足以承接所选方案。可等待自然恢复，或停在「起点」休假。</p>
      ${['realestate','business'].includes(card.kind)?`<div id="dealOperatingPreview">${U.operatingPreview(p,card.kind==='realestate'?'realEstate':'business',card)}</div>`:''}
      ${qtyHtml}${jointHtml}${sellHtml}
      ${P && P.market ? `<div class="sec__title" style="margin-top:14px">同时抽到的行情卡（${P.flow.marketDone?'已处理':'待处理，可先完成市场交易'}）</div>${face('market', P.market)}` : ''}
    </div>
    ${foot(`
      <button class="btn btn--text" data-pass>放弃投资</button><button class="btn btn--tonal" data-return-choices>比较另一方向</button>
      ${P && P.market && !P.flow.marketDone ? `<button class="btn btn--tonal" data-market>处理行情卡</button>` : ''}
      <button class="btn btn--tonal" data-loan>先贷款</button>
      <button class="btn btn--primary" data-buy ${(affordable && energyOK)?'':'disabled'}>${energyOK ? '确认买入' : '精力不足'}</button>
    `)}`,
    { onMount(m, token){
      const q = $('#qty', m);
      let submitted = false;
      const upd = ()=>{
        const n = q ? Math.max(card.min, Math.min(card.max, Math.round(+q.value||card.min))) : 1;
        const c = A.dealCost(g, card, n);
        /* 购买方案只有一个选择源，所选机构直接决定实付、精力与落账路径。 */
        const choice=$('[name=orgPlan]:checked',m);
        const useOrg=!!(choice&&choice.value!=='independent');
        if(choice){
          P.useOrgPartner=useOrg;
          if(useOrg){
            P.orgPartnerId=choice.value;
            orgPlan=orgPlans.find(x=>x.contract.id===P.orgPartnerId);
          }
        }
        let need = useOrg ? orgPlan.mine : c;
        const needEnergy = useOrg ? orgPlan.energy : A.dealEnergy(card);
        $('#purchaseMode',m).textContent=choice?(useOrg?`当前方案：${orgPlan.contract.name} · 你持有 ${Math.round(orgPlan.share*100)}% 权益`:'当前方案：独立购买 · 你持有 100% 权益'):'';
        const upkeep=$('#dealOperatingPreview',m);
        if(upkeep)upkeep.innerHTML=U.operatingPreview(p,card.kind==='realestate'?'realEstate':'business',useOrg?
          {nm:card.nm,opProfile:card.opProfile,tier:card.tier,share:orgPlan.share,cf:orgPlan.grossCf,orgContract:orgPlan.contract}:card);
        $('#needCost', m).textContent = money(need);
        $('#needEnergy',m).textContent=`${needEnergy} / 当前 ${Math.round(p.energy)}`;
        $('#needEnergy',m).classList.toggle('neg',Math.round(p.energy)<needEnergy);
        $('#energyHint',m).hidden=Math.round(p.energy)>=needEnergy;
        const b = $('[data-buy]', m);
        b.textContent = useOrg ? '与机构合伙买入' : '确认买入';
        b.disabled = (p.cash < need) || (Math.round(p.energy) < needEnergy);
        if(q) q.value = n;
        /* 联合购买：你需出资 */
        if($('#jointMine', m)){
          let partners = 0;
          $$('[data-jp]', m).forEach(cb=>{
            if(cb.checked) partners += Math.max(0, Math.round(+$('[data-jamt="'+cb.dataset.jp+'"]', m).value||0));
          });
          $('#jointMine', m).textContent = money(Math.max(0, c - partners));
          need=Math.max(0,c-partners);
          $('#needCost',m).textContent=money(need);
          b.disabled=c-partners<=0 || p.cash<c-partners || Math.round(p.energy)<needEnergy;
        }
        $('#purchaseCash',m).classList.toggle('neg',p.cash<need);
        $('#purchaseFunding',m).textContent=$('#jointMine',m)&&need<=0?'牵头玩家需要承担部分首付，请调整合作方出资。':p.cash<need?`按当前方案，还缺现金 ${money(need-p.cash)}。可调整方案或先贷款。`:
          Math.round(p.energy)<needEnergy?'现金已足够，但精力不足以承接当前方案。':'现金与精力已足够，可直接确认买入，无需先贷款。';
      };
      if(q){
        q.oninput = upd;
        $('[data-minus]',m).onclick = ()=>{ q.value = Math.max(card.min, (+q.value)-(card.kind==='collectible'?10:100)); upd(); };
        $('[data-plus]',m).onclick  = ()=>{ q.value = Math.min(card.max, (+q.value)+(card.kind==='collectible'?10:100)); upd(); };
        $('[data-max]',m).onclick   = ()=>{ q.value = card.max; upd(); };
      }
      $$('[data-jp]',m).forEach(cb=>{ cb.onchange = upd; });
      $$('[name=orgPlan]',m).forEach(r=>r.onchange=upd);
      upd();
      $$('[data-jamt]',m).forEach(inp=>{ inp.oninput = upd; });
      $$('[data-sp]',m).forEach(inp=>{
        inp.oninput = ()=>{
          const oid = inp.dataset.sp;
          const sumEl = $('[data-sell-summary="'+oid+'"]', m);
          if(!sumEl) return;
          const raw = String(inp.value ?? '').trim();
          const fee = raw === '' ? NaN : Number(raw);
          sumEl.textContent = sellSummaryText(fee);
          sumEl.classList.toggle('neg', !Number.isSafeInteger(fee) || fee < 0);
        };
      });
      $('[data-return-choices]',m).onclick=()=>{if(!activeInvestment(g,P,m,token))return;P.flow.view='choices';showPending();window.UiGame.saveState();};
      $('[data-pass]',m).onclick = ()=>{
        if(submitted || !activeInvestment(g,P,m,token)) return;
        submitted = true;
        finishInvestment(g,p,P,'skipped');
      };
      $('[data-loan]',m).onclick = ()=>{ if(!U.isModalActive(token)) return; U.closeModal(); window.UiGame.onMenu('loan'); };
      if($('[data-market]',m)) $('[data-market]',m).onclick = ()=>{ if(U.isModalActive(token)&&m.isConnected) setMarketOnly(g, p, P); };
      $$('[data-sellto]',m).forEach(b=>b.onclick=()=>{
        if(submitted || !activeInvestment(g,P,m,token)) return;
        const oid = +b.dataset.sellto;
        const raw = String($('[data-sp="'+oid+'"]',m).value ?? '').trim();
        const price = raw === '' ? NaN : Number(raw);
        if(!Number.isSafeInteger(price) || price < 0) return U.toast('转让金额须为非负整数', 'err');
        submitted = true;
        const r = A.sellOpportunity(g, card, oid, price);
        if(!r.ok){
          submitted = false;
          const msg = (maskOpp(oid) && /现金不足/.test(r.msg || '')) ? `${(g.players[oid]||{}).name||'对方'} 当前条件不满足受让该机会。` : r.msg;
          return U.toast(msg, 'err');
        }
        finishInvestment(g,p,P,'transferred'); U.toast('投资卡转让完成', 'ok');
      });
      const buyBtn = $('[data-buy]',m);
      buyBtn.onclick = ()=>{
        if(submitted || buyBtn.disabled || !activeInvestment(g,P,m,token) || !buyBtn.isConnected) return;
        const n = q ? Math.max(card.min, Math.min(card.max, Math.round(+q.value||card.min))) : 1;
        /* 单人模式：所选机构直接走合伙路径，实扣本人约定份额首付。 */
        const choice=$('[name=orgPlan]:checked',m);
        if(choice&&choice.value!=='independent'){
          submitted = true; buyBtn.disabled = true;
          const r = A.buyDealWithOrg(g, card, orgPlan.contract.id);
          if(!r.ok){ submitted = false; buyBtn.disabled = false; return U.toast(r.msg, 'err'); }
          finishInvestment(g,p,P);
          window.UiGame.renderAll();
          U.toast(`与机构合伙买入成功：你出资 ${money(r.mine)}（${Math.round(r.share*100)}%），月现金流 +${money(r.cf)}`, 'ok');
          checkEscapePrompt(g, p);
          return;
        }
        const checkedBoxes = ($('#jointMine', m) && card.kind==='realestate' && card.joint)
          ? $$('[data-jp]', m).filter(cb=>cb.checked)
          : [];
        if(checkedBoxes.length > 0){
          const parts = checkedBoxes.map(cb=>{
            const raw = String(($('[data-jamt="'+cb.dataset.jp+'"]', m) || {}).value ?? '').trim();
            return { id:+cb.dataset.jp, amt: raw === '' ? NaN : Number(raw) };
          });
          submitted = true; buyBtn.disabled = true;
          const r = A.buyDealJoint(g, card, parts);
          if(!r.ok){
            submitted = false; buyBtn.disabled = false;
            return U.toast(r.msg, 'err');
          }
          finishInvestment(g,p,P);
          window.UiGame.renderAll();
          U.toast('联合购买完成', 'ok');
          checkEscapePrompt(g, p);
          return;
        }
        submitted = true; buyBtn.disabled = true;
        const r = A.buyDeal(g, card, { qty:n });
        if(!r.ok){ submitted = false; buyBtn.disabled = false; return U.toast(r.msg, 'err'); }
        finishInvestment(g,p,P);
        U.toast(`买入成功，支出 ${money(r.cost)}`, 'ok');
        checkEscapePrompt(g, p);
      };
      upd();
    }});
}
function setMarketOnly(g,p,P){
  if(G().g!==g||g.pending!==P||P.flow.marketDone)return;
  g.pending={type:'market',card:P.market,p:p.id,title:'市场行情',ico:'📈',impact:P.impact,quoteRecorded:P.quoteRecorded,returnOpportunity:P};
  showPending();window.UiGame.saveState();
}
function returnFromMarket(g,p,P,complete){
  if(G().g!==g||g.pending!==P)return;
  if(E.hasPendingDebts(g)){
    E.activatePendingDebt(g);
    showPending();
    return U.toast('请先处理强制平仓资金缺口，再继续市场结算。','err');
  }
  if(complete){
    const chk = A.canCompleteMarket(g, P);
    if(!chk.ok) return U.toast(chk.msg, 'err');
    P._completed = true;
  }
  const parent=P.returnOpportunity;
  if(!parent){finishTurnAction();return;}
  parent.impact=P.impact;parent.quoteRecorded=P.quoteRecorded;
  if(complete)parent.flow.marketDone=true;
  g.pending=parent;
  if(parent.flow.decision&&parent.flow.marketDone)finishTurnAction();else showPending();
  window.UiGame.saveState();
}
function checkEscapePrompt(g, p){
  const esc = E.escapeProgress(g, p);
  if(esc.canEscape && !p.inFT){
    U.toast('🎉 已满足跳出条件！点击「跳出老鼠赛跑 → 财务自由圈」按钮进入财务自由圈。', 'ok');
  }
}

/* ------------------------------ 市场行情 ------------------------------ */
function showMarket(g, p, P, viewerPidArg, completedViewerName){
  if(g.over){ U.closeModal(); return; }
  if(!E.isMarketImpactApplied(g, P, P.card) || !(P.impact && P.impact.id)) P.impact = A.marketImpact(g, P.card);
  if(!P.quoteRecorded){A.applyMarketQuote(g,P.card);P.quoteRecorded=true;}
  if(E.hasPendingDebts(g)){
    E.activatePendingDebt(g);
    window.UiGame.renderAll();window.UiGame.saveState();
    return showPending();
  }
  const hideOpp = !!(U.Setup && U.Setup.showAll === false && !g.over);
  const curId = E.current(g).id;
  let neutralHandover = false;
  let finishedName = completedViewerName || '';
  if(viewerPidArg === 'neutral'){
    clearHandover();
    neutralHandover = true;
  } else if(viewerPidArg !== undefined){
    if(viewerPidArg == null){
      clearHandover();
    } else {
      Handover.game = g; Handover.pending = P; Handover.viewerPid = viewerPidArg; Handover.debtId = null;
    }
  } else if(Handover.game !== g || Handover.pending !== P){
    clearHandover();
  }
  let activeViewer = (!neutralHandover && Handover.game === g && Handover.pending === P) ? Handover.viewerPid : null;
  let viewerId = hideOpp ? (neutralHandover ? null : (activeViewer != null ? activeViewer : curId)) : null;

  const card = P.card, opt = A.marketOptions(g, card, P.impact);
  P.impact.options = opt;
  const forced = (P.impact.forced||[]);
  const doneCheck = A.canCompleteMarket(g, P);
  const bizLimit = A.marketBusinessLimit(card);
  const blockedInfoMap = (P.impact.disaster && P.impact.disaster.blockedInfo) || {};
  const blockedEntries = Object.values(blockedInfoMap);

  const optVisibleToViewer = (o, vid) => {
    if(!hideOpp) return true;
    if(vid == null) return false;
    if(card.kind === 'disaster' && Array.isArray(o.owners)) return o.owners.includes(vid);
    return o.pid === vid;
  };
  /* 对手接手后若已无任何可操作项目（例如卖出了最后一家企业），立即自动撤销临时授权并切换至中性交接页，绝不再显示其现金与上一屏。 */
  if(hideOpp && activeViewer != null && activeViewer !== curId){
    const remainForViewer = opt.filter(o=>optVisibleToViewer(o, activeViewer));
    if(remainForViewer.length === 0){
      finishedName = (g.players[activeViewer] && g.players[activeViewer].name) || finishedName;
      clearHandover();
      activeViewer = null;
      viewerId = null;
      neutralHandover = true;
    }
  }
  const viewerPlayer = (!neutralHandover && viewerId != null) ? g.players[viewerId] : (neutralHandover ? null : p);
  const visibleBlockedReasons = hideOpp
    ? (viewerId == null ? [] : blockedEntries.filter(info=>Array.isArray(info.owners) && info.owners.includes(viewerId)).map(info=>info.reason))
    : blockedEntries.map(info=>info.reason);
  const hasHiddenBlocked = hideOpp && blockedEntries.some(info=>viewerId == null || !Array.isArray(info.owners) || !info.owners.includes(viewerId));
  const exemptions = (P.impact.disaster && P.impact.disaster.exemptions) ? Object.values(P.impact.disaster.exemptions) : [];

  const visibleOpts = opt.filter(o=>optVisibleToViewer(o, viewerId));
  const hiddenByPid = new Map();
  if(hideOpp){
    opt.forEach(o=>{
      if(optVisibleToViewer(o, viewerId)) return;
      const targetPids = (card.kind === 'disaster' && Array.isArray(o.owners) && o.owners.length) ? o.owners : [o.pid];
      targetPids.forEach(tpid=>{
        if(tpid === viewerId) return;
        const arr = hiddenByPid.get(tpid) || [];
        arr.push(o);
        hiddenByPid.set(tpid, arr);
      });
    });
  }
  const forcedRows = forced.map(x=>{
    const maskedForced = hideOpp && (viewerId == null || x.pid !== viewerId);
    const label = maskedForced ? `${x.who} 触发融券强制平仓（明细已隐藏）` : x.text;
    return `<div class="rowlist__row"><span>${esc(label)}</span><b class="${maskedForced?'muted':(x.good?'pos':'neg')}">${maskedForced?'已隐藏':(x.good?'获利':'亏损')}</b></div>`;
  }).join('');
  const renderOptRow = o => `<div class="rowlist__row">
    <span>${o.ico} <b>${esc(o.pname)}</b> · ${esc(o.label)}<br><span class="muted">${esc(o.sub)}</span></span>
    <button class="btn btn--s btn--outline" data-sell="${o.id}">${o.kind==='option'?'行权':o.kind==='savings'?'兑付':(o.kind==='disaster'||o.kind==='land-disaster'?'确认损失':'卖出')}</button>
  </div>`;
  const hiddenRows = [...hiddenByPid.entries()].map(([pid, list])=>{
    const pl = g.players[pid];
    const hasDis = list.some(x=>x.kind==='disaster'||x.kind==='land-disaster');
    return `<div class="rowlist__row" data-masked-market-player="${pid}">
      <span>🔒 <b>${esc(pl ? pl.name : '')}</b> · ${hasDis ? '须由本人确认受灾选择' : '有可处理的市场操作（已隐藏持仓与金额）'}</span>
      <button class="btn btn--s btn--tonal" data-reveal-opponent="${pid}">${pid === curId ? `交回 ${esc(pl ? pl.name : '')}` : '交由本人查看并操作'}</button>
    </div>`;
  }).join('');
  const needsReturnBtn = hideOpp && (neutralHandover || activeViewer != null);
  U.openModal(`
    <div class="modal__head"><h3>📈 市场行情${neutralHandover ? ' · 设备交接中' : (hideOpp && activeViewer != null && viewerPlayer ? ` · ${esc(viewerPlayer.name)}接手` : '')}</h3></div>
    <div class="modal__body">
      ${P.returnOpportunity?opportunityProgress(P.returnOpportunity):''}
      ${face('market', card)}
      ${P.impact.note?`<p class="hint">${esc(P.impact.note)}</p>`:''}
      ${neutralHandover ? `<p class="hint" data-neutral-handover>🔒 ${finishedName ? `<b>${esc(finishedName)}</b> 本轮市场操作已完成，已自动隐藏其余额与明细。` : '已撤销对手临时查看权限并隐藏其财务明细。'}请将设备交由下一位有待办的玩家，或交回 <b>${esc(p.name)}</b> 继续。</p>` : ''}
      ${!doneCheck.ok && doneCheck.missing && doneCheck.missing.length?`<p class="hint neg" data-disaster-required>⚠️ 灾害损失必须处理：<b>${doneCheck.missing.map(x=>esc(x.name)).join('、')}</b> 须各选择 1 处受灾资产确认损失后，才能完成市场结算。</p>`:''}
      ${visibleBlockedReasons.length?`<p class="hint" data-disaster-constraint>约束说明：${esc(visibleBlockedReasons[0])}</p>`:(hasHiddenBlocked?`<p class="hint" data-disaster-constraint-masked>共有产权约束提示：部分受灾玩家的可选范围受共有规则限制，请交由本人查看后确认。</p>`:'')}
      ${exemptions.length?`<p class="hint" data-disaster-exemption>共有互斥豁免：${exemptions.map(x=>`${esc(x.name)}（${esc(x.reason)}）`).join('；')}</p>`:''}
      ${isFinite(bizLimit)?`<p class="hint" data-business-limit>限次规则：本次并购每位玩家最多可选择 <b>${bizLimit}</b> 家经营项目出售（也可放弃不卖）。</p>`:''}
      ${forced.length?`<div class="sec"><div class="sec__title">强制平仓结算</div>
        <div class="rowlist">${forcedRows}</div></div>`:''}
      ${(visibleOpts.length || hiddenRows)?`
        <div class="sec__title">市场交易（${neutralHandover ? '当前视图：中性交接页' : (hideOpp && viewerPlayer ? `当前视图：${esc(viewerPlayer.name)}` : '所有符合条件的玩家均可操作')}）</div>
        <div class="rowlist">
          ${visibleOpts.map(renderOptRow).join('')}
          ${hiddenRows}
        </div>`:`<p class="muted">${card.kind==='disaster'?'所有受影响玩家的灾害损失已处理完毕（或无人持有受灾类型资产）。':isFinite(bizLimit)&&P.impact.used&&Object.keys(P.impact.used).length?'本次并购名额已用完或无更多可售经营项目。':'本轮没有可交易的资产。'}</p>`}
      ${needsReturnBtn ? `<p class="hint" style="margin-top:8px"><button class="btn btn--s btn--tonal" data-hide-opponents>交回 ${esc(p.name)} 并隐藏对手明细</button></p>` : ''}
      ${neutralHandover ? `<div class="sec__total" style="margin-top:12px"><span>当前视图</span><span class="muted">设备交接中（已隐藏对手余额）</span></div>` : `<div class="sec__total" style="margin-top:12px"><span>${hideOpp && activeViewer != null && viewerPlayer ? `${esc(viewerPlayer.name)} 的现金` : '你的现金'}</span><span class="money">${money((viewerPlayer || p).cash)}</span></div>`}
      <p class="hint">提示：行情卡对所有玩家的同类资产同时生效，可按顺序为每位玩家操作。</p>
    </div>
    ${foot(`${P.returnOpportunity&&!P.returnOpportunity.flow.decision?'<button class="btn btn--tonal" data-market-back>返回投资，行情稍后处理</button>':''}<button class="btn btn--primary" data-ok ${doneCheck.ok?'':'disabled'}>${doneCheck.ok?'完成市场结算':'请先选择受灾资产'}</button>`)}`,
    { onDismiss: (hideOpp && (activeViewer != null || neutralHandover)) ? ()=>{
        clearHandover();
        showMarket(g, p, P, null);
        U.toast('已撤销临时交接授权并隐藏对手财务明细', 'info');
      } : null,
      onMount(m, token){
      $$('[data-reveal-opponent]',m).forEach(b=>b.onclick=()=>{
        if(!U.isModalActive(token) || G().g !== g || g.pending !== P) return;
        const targetPid = +b.dataset.revealOpponent;
        showMarket(g, p, P, targetPid === curId ? null : targetPid);
      });
      const hideBtn = $('[data-hide-opponents]',m);
      if(hideBtn) hideBtn.onclick = ()=>{
        if(!U.isModalActive(token) || G().g !== g || g.pending !== P) return;
        clearHandover();
        showMarket(g, p, P, null);
      };
      $$('[data-sell]',m).forEach(b=>b.onclick=()=>{
        // 重绘、关闭弹层或恢复存档后，旧按钮不能再次提交，也不能操作另一局的状态。
        if(b.disabled || !U.isModalActive(token) || !b.isConnected || G().g!==g || g.pending!==P) return;
        const matches = opt.filter(x=>String(x.id)===b.dataset.sell);
        if(matches.length !== 1){
          showMarket(g,p,P,activeViewer);
          return U.toast(matches.length > 1 ? '检测到重复持仓编号，已拒绝模糊出售，请刷新后再试。' : '该交易选项已失效，请重新查看行情。', 'err');
        }
        const o = matches[0];
        b.disabled=true;
        const r = A.marketSell(g, o);
        if(!r.ok){
          showMarket(g,p,P,activeViewer);
          return U.toast(r.msg || '操作失败，本次未执行交易。', 'err');
        }
        window.UiGame.renderAll();
        if(hideOpp && activeViewer != null && activeViewer !== curId){
          const afterOpts = A.marketOptions(g, card, P.impact);
          const leftForViewer = afterOpts.filter(x=>optVisibleToViewer(x, activeViewer));
          if(leftForViewer.length === 0){
            const doneName = (g.players[activeViewer] && g.players[activeViewer].name) || '';
            showMarket(g, p, P, 'neutral', doneName);
          } else {
            showMarket(g, p, P, activeViewer);
          }
        } else {
          showMarket(g, p, P, activeViewer);
        }
        window.UiGame.saveState();
        if(o.kind==='savings') U.toast(`已兑付 ${esc(r.label)}，到账 ${money(r.proceeds)}`, 'ok');
      });
      const back=$('[data-market-back]',m);if(back)back.onclick=()=>{if(U.isModalActive(token)&&m.isConnected){clearHandover();returnFromMarket(g,p,P,false);}};
      $('[data-ok]',m).onclick = ()=>{if(U.isModalActive(token)&&m.isConnected&&g.pending===P){clearHandover();returnFromMarket(g,p,P,true);}};
    }});
}

/* ------------------------------ 资金不足决策 ------------------------------ */
/* 现金是硬约束：付不出就必须自己选一条出路 —— 贷款补足 / 变卖资产 / 宣告破产。
   对应真实社会里「借钱、卖东西、还不上就破产」的处理方式。 */
function shortfallPanel(g, p, amount){
  const gap = Math.max(0, amount - p.cash);
  const items = E.sellableAssets(p,g);
  const total = items.reduce((s,x)=>s+Math.max(0,x.value), 0);
  return `
    <div class="sec" style="margin-top:16px">
      <div class="sec__title"><span>资金不足</span><span class="neg">还差 ${money(gap)}</span></div>
      <p class="hint">现金不能为负。请先<b>贷款补足</b>或<b>变卖资产</b>；两条路都走不通时，只能宣告破产退出游戏。</p>
      <div class="picklist" style="margin-top:10px">
        <button class="pick" data-short-loan>
          <span class="pick__ico">🏦</span>
          <span><span class="pick__t">向银行贷款补足</span>
          <span class="pick__d">借入 ${money(gap)}，月息 ${(BANK.loanRate*100).toFixed(1)}% → 此后每月多付 ${money(Math.round(gap*BANK.loanRate))}</span></span>
          <span class="pick__go">›</span></button>
      </div>
      <div class="sec__title" style="margin-top:14px"><span>或变卖资产套现</span><span>参考估值的 ${Math.round(E.SELL_RATE*100)}%，房产再扣融资与费用</span></div>
      ${items.length ? `<div class="rowlist">
        ${items.map(x=>`<div class="rowlist__row">
          <span>${esc(x.nm)}<br><span class="muted">账面 ${money(x.book)} → 变现 <b class="pos">${money(x.value)}</b></span></span>
          <button class="btn btn--s btn--outline" data-sellone="${x.key}:${x.i}:${x.assetId}">变卖</button>
        </div>`).join('')}
      </div>
      <p class="hint" style="margin-top:8px">全部变卖可套现 ${money(total)}${total >= gap ? '，足以付清本次款项。' : '，仍不足付清，需要再向银行贷款。'}</p>`
      : '<p class="hint">你已没有可变卖的资产，只能贷款或宣告破产。</p>'}
    </div>`;
}
/* 绑定资金不足面板上的三个动作 */
function bindShortfall(m, g, p, amount, token){
  const loan = $('[data-short-loan]', m);
  if(loan) loan.onclick = ()=>{
    if(token && !U.isModalActive(token)) return;
    U.closeModal(); window.UiGame.openLoan(amount - p.cash, p.id);
  };
  $$('[data-sellone]', m).forEach(b=>b.onclick = ()=>{
    if(b.disabled || (token && !U.isModalActive(token)) || !b.isConnected || G().g !== g) return;
    b.disabled = true;
    const parts = b.dataset.sellone.split(':');
    const r = A.liquidate(g, p, parts[0], +parts[1],parts[2]);
    if(!r.ok){ b.disabled = false; return U.toast(r.msg || '变卖失败', 'err'); }
    U.toast(`已变现 ${money(r.value)}`, 'ok');
    window.UiGame.renderAll();
    window.UiGame.saveState();
    showPending();                      /* 重渲染当前卡片，缺口与按钮状态实时刷新 */
  });
  const bk = $('[data-bankrupt]', m);
  if(bk) bk.onclick = ()=>{
    if(token && !U.isModalActive(token)) return;
    U.confirmBox('宣告破产',
      `<b>${esc(p.name)}</b> 将失去全部资产（银行按半价收购抵债）并退出本局游戏。<br><span class="muted">确定要宣告破产吗？</span>`,
      '确认破产退出', ()=>{
        const r = A.declareBankruptcy(g, p);
        if(!r.ok) return U.toast(r.msg || '当前无法宣告破产', 'err');
        U.closeModal();
        window.UiGame.renderAll();
        window.UiGame.saveState();
        p.reportShown = true;
        /* 统一规则：破产 → 立刻给出局者本人的复盘（即使本局因此结束）。
           若队列中仍有其他玩家欠款或保留行情，关闭复盘后 updateActions 会自动接续显示。 */
        window.UiSummary.openSummary(p.id);
        if(!g.over) U.toast(`<b>${esc(p.name)}</b> 已宣告破产，退出游戏`, 'err');
      }, true);
  };
}

/* ------------------------------ 起点：休假 ------------------------------ */
/* 精力机制必须有一条玩家能主动使用的恢复通道，否则「资产过多 → 精力下滑」
   只会变成一条无法自救的死亡螺旋。休假就是这条通道：花钱买休息。 */
function showRest(g, p, P){
  const cost = Math.round(E.finance(p).totalExpenses * (window.ENERGY.vacationCostMult || 1));
  const gain = window.ENERGY.vacationEnergy || 0;
  const max  = E.energyMax(g, p);
  const full = p.energy >= max;
  const canVac = !full && p.cash >= cost;
  U.openModal(`
    <div class="modal__head"><h3>🏁 ${esc(P.title || '起点')}</h3></div>
    <div class="modal__body">
      <p class="hint">${p.inFT ? '财务自由圈起点。' : '老鼠赛跑起点。'}
        停在这里可以选择<b>休假</b>：花一笔钱，把精力拉回来。</p>
      <div class="sec__total"><span>当前精力</span><span class="money">${Math.round(p.energy)} / ${max}</span></div>
      <div class="sec__total"><span>休假花费</span><span class="money">${money(cost)}<span class="muted">（约一个月支出）</span></span></div>
      <div class="sec__total"><span>可恢复精力</span><span class="money pos">+${gain}</span></div>
      ${!canVac ? `<p class="hint" style="margin-top:8px">${full ? '精力已经满格，不需要休假。' : '现金不足以安排这次休假。'}</p>` : ''}
    </div>
    ${foot(`
      <button class="btn btn--text" data-ok>原地休息，跳过</button>
      <button class="btn btn--primary" data-vac ${canVac?'':'disabled'}>休假（花 ${money(cost)}，+${gain} 精力）</button>
    `)}`,
    { onMount(m, token){
      let submitted = false;
      $('[data-ok]',m).onclick = ()=>{ if(submitted || !U.isModalActive(token) || G().g !== g || g.pending !== P) return; submitted = true; finishTurnAction(); };
      const v = $('[data-vac]',m);
      if(v) v.onclick = ()=>{
        if(submitted || v.disabled || !U.isModalActive(token) || G().g !== g || g.pending !== P) return;
        submitted = true; v.disabled = true;
        const r = A.vacation(g);
        if(!r.ok){ submitted = false; v.disabled = false; return U.toast(r.msg, 'err'); }
        finishTurnAction();
        U.toast(`休假结束：精力 +${r.gain}（现 ${Math.round(r.energy)} / ${r.max}）`, 'ok');
      };
    }});
}

/* ------------------------------ 入不敷出 ------------------------------ */
/* 月现金流为负（失业没工资、或月供超过收入），经过结算日时按一年动用储蓄补缺口。
   这是「收入中断」最直接的体现，所以优先于落格事件处理 —— 钱的问题不解决，
   后面的格子事件没有意义。缺口补上之后会自动回到原来落的那一格继续结算。 */
function showDeficit(g, p, P){
  const amount = P.amount;
  const enough = p.cash >= amount;
  const isDebt = !!P.debtId;
  const f = p.inFT ? E.ftFinance(p) : E.finance(p);
  const queueLeft = isDebt ? E.pendingDebts(g).length : 0;
  const isHandoverConfirmed = !!(isDebt && Handover.game === g && Handover.pending === P && Handover.debtId === P.debtId);
  const needHandover = isDebt && window.UiGame && window.UiGame.isOpponentMasked && window.UiGame.isOpponentMasked(g, p.id) && !isHandoverConfirmed;
  if(needHandover){
    U.openModal(`
      <div class="modal__head"><h3>🔒 ${esc(p.name)} · 待处理资金缺口</h3></div>
      <div class="modal__body">
        <p class="hint" data-debt-handover-notice>当前已关闭「显示对手财务明细」。<b>${esc(p.name)}</b> 存在待处理的强制平仓或资金缺口，请将设备交由本人查看并处理（避免泄露对方现金与资产明细）。</p>
      </div>
      ${foot(`<button class="btn btn--primary" data-debt-handover>我是 ${esc(p.name)}，查看并处理缺口</button>`)}`,
      { onMount(m, token){
        $('[data-debt-handover]', m).onclick = ()=>{
          if(!U.isModalActive(token) || G().g !== g || g.pending !== P) return;
          Handover.game = g; Handover.pending = P; Handover.viewerPid = p.id; Handover.debtId = P.debtId;
          showDeficit(g, p, P);
        };
      }});
    return;
  }
  U.openModal(`
    <div class="modal__head"><h3>📉 ${esc(isDebt ? `${p.name} · ${P.title || '资金缺口补款'}` : '入不敷出')}</h3></div>
    <div class="modal__body">
      ${isDebt
        ? `<p class="hint" data-debt-reason>${esc(P.reason || '需补足资金缺口后才能继续本局游戏。')}${queueLeft > 1 ? `（当前共有 ${queueLeft} 位受影响玩家待依次处理）` : ''}</p>
           ${P.totalLoss && P.totalLoss > amount ? `<div class="sec__total"><span>平仓总损失</span><span class="money neg">${money(P.totalLoss)}</span></div><div class="sec__total"><span>已抵扣可用现金</span><span class="money">${money(P.cashUsed || 0)}</span></div>` : ''}
           <div class="sec__total"><span>待补资金缺口</span><span class="money neg" data-debt-amount>${money(amount)}</span></div>`
        : `<p class="hint">本次年度结算的收入已经盖不住支出 —— 这通常发生在<b>失业没有工资</b>、
           或<b>贷款月供超过了收入</b>的时候。</p>
           <div class="sec__total"><span>年度结算缺口</span><span class="money neg">${money(amount)}</span></div>
           <div class="sec__total"><span>月现金流</span><span class="money neg">${money(f.cashflow)}</span></div>`}
      <div class="sec__total"><span>${isDebt ? `${esc(p.name)} 手头现金` : '手头现金'}</span><span class="money ${enough?'':'neg'}">${money(p.cash)}</span></div>
      ${!isDebt && E.isJobless(p) ? `<p class="hint" style="margin-top:8px">📉 你当前处于<b>失业状态</b>，工资为 0。
        越早求职成功，这个缺口就越早止住。</p>` : ''}
      ${enough ? '' : shortfallPanel(g, p, amount)}
    </div>
    ${foot(`
      ${enough ? '' : `<button class="btn btn--danger" data-bankrupt>宣告破产</button>`}
      <button class="btn btn--primary" data-ok ${enough?'':'disabled'}>
        ${enough ? (isDebt ? `支付缺口 ${money(amount)}` : `动用储蓄补上 ${money(amount)}`) : `还差 ${money(amount - p.cash)}`}</button>
    `)}`,
    { onDismiss: isHandoverConfirmed ? ()=>{
        clearHandover();
        showDeficit(g, p, P);
        U.toast('已撤销临时交接授权并隐藏对手财务明细', 'info');
      } : null,
      onMount(m, token){
      let submitted = false;
      const okBtn = $('[data-ok]',m);
      okBtn.onclick = ()=>{
        if(submitted || okBtn.disabled || !U.isModalActive(token) || !m.isConnected || G().g !== g || g.pending !== P) return;
        submitted = true; okBtn.disabled = true;
        if(isDebt){
          const r = A.payCashDebt(g, P.debtId);
          if(!r.ok){ submitted = false; okBtn.disabled = false; return U.toast(r.msg, 'err'); }
          U.closeModal();
          window.UiGame.renderAll();
          window.UiGame.saveState();
          if(g.over){ window.UiGame.winnerModal(); return; }
          if(g.pending) showPending();
          return;
        }
        const r = A.payDeficit(g, amount);
        if(!r.ok){ submitted = false; okBtn.disabled = false; return U.toast(r.msg, 'err'); }
        const landed = P.landed;
        if(landed){
          /* 缺口补上 → 回到原先落的那一格继续结算（不重复计算这份缺口） */
          E.clearPending(g);
          E.resolveSpace(g, p, Object.assign({}, landed, { deficit:0 }));
          window.UiGame.renderAll();
          if(g.pending) showPending(); else U.closeModal();
        } else {
          finishTurnAction();
        }
      };
      bindShortfall(m, g, p, amount, token);
    }});
}

/* ------------------------------ 额外支出 ------------------------------ */
function showDoodad(g, p, P){
  const card = P.card;
  /* 消费档次（由社会等级决定）在落格时已算好并锁进 P.cost —— 界面只负责展示。
     若这里重算一遍，玩家在弹层停留期间等级一变，弹层写的数字就会和扣款对不上。
     旧存档没有该字段时兜底现算一次。 */
  const c = P.cost || E.doodadCost(g, p, card);
  const enough = p.cash >= c.cost;
  const tiered = c.factor > 1.001;
  U.openModal(`
    <div class="modal__head"><h3>💳 额外支出</h3></div>
    <div class="modal__body">
      ${face('doodad', card, c)}
      ${tiered ? `<div class="tier-note">
        <div class="tier-note__hd">
          <span>消费档次 · L${c.lv} ${esc(c.levelName)}</span><b>×${c.factor.toFixed(2)}</b>
        </div>
        <div class="tier-note__row"><span>卡片标价</span><b>${money(c.base)}</b></div>
        <div class="tier-note__row"><span>档次加成</span><b class="neg">+${money(c.added)}</b></div>
        <p class="hint">${esc(c.why)}</p>
        <p class="hint">${c.kind === 'basic'
          ? `属于<b>基础型</b>支出（税费 / 罚款 / 医疗 / 人情），与消费档次关系较弱，只承担 ${Math.round(c.damp * 100)}% 的加成。`
          : '属于<b>消费升级型</b>支出 —— 你名下的东西越贵，维护、置换与服务的成本就越高。'}</p>
      </div>` : ''}
      <div class="sec__total"><span>需要支付</span><span class="money neg">${money(c.cost)}</span></div>
      ${c.extraPay ? `<div class="sec__total"><span>此后每月额外支出</span><span class="money neg">${money(c.extraPay)}${c.extraPay !== c.extraBase ? `<span class="muted">（标价 ${money(c.extraBase)}）</span>` : ''}</span></div>` : ''}
      <div class="sec__total"><span>手头现金</span><span class="money ${enough?'':'neg'}">${money(p.cash)}</span></div>
      ${enough ? '' : shortfallPanel(g, p, c.cost)}
    </div>
    ${foot(`
      ${enough ? '' : `<button class="btn btn--danger" data-bankrupt>宣告破产</button>`}
      <button class="btn btn--primary" data-ok ${enough?'':'disabled'}>
        ${enough ? `支付 ${money(c.cost)}` : `还差 ${money(c.cost - p.cash)}`}</button>
    `)}`,
    { onMount(m, token){
      let submitted = false;
      const okBtn = $('[data-ok]',m);
      okBtn.onclick = ()=>{
        if(submitted || okBtn.disabled || !U.isModalActive(token) || !m.isConnected || G().g !== g || g.pending !== P) return;
        submitted = true; okBtn.disabled = true;
        const r = A.payDoodad(g, card, c);      /* 用锁定值付款，保证账实一致 */
        if(!r.ok){ submitted = false; okBtn.disabled = false; return U.toast(r.msg, 'err'); }
        finishTurnAction();
        U.toast(`已支付 ${money(r.paid)}${r.cost && r.cost.added > 0 ? `（含消费档次加成 ${money(r.cost.added)}）` : ''}`, 'ok');
      };
      bindShortfall(m, g, p, c.cost, token);
    }});
}

/* ------------------------------ 公益捐赠 ------------------------------ */
/* 公益捐赠：把「真实的税务优惠」讲出来 —— 国内个人公益捐赠可在应纳税所得额 30% 以内
   税前扣除（《个人所得税法》第六条），所以净成本低于捐赠额。这不是游戏凭空给的福利。 */
function showCharity(g, p, P){
  const amount = P.amount;
  const refund = E.donationRefund(p, amount);
  const wings  = window.DONATION.wings || 1;
  const enGain = window.ENERGY.charityEnergy || 0;
  const enough = p.cash >= amount;
  U.openModal(`
    <div class="modal__head"><h3>🎗️ 公益捐赠</h3></div>
    <div class="modal__body">
      <p class="hint">捐出<b>总收入的 10%</b>。按《个人所得税法》，捐赠额不超过应纳税所得额
        <b>${Math.round(window.DONATION.limit*100)}%</b> 的部分可以<b>税前扣除</b> —— 所以净成本低于捐款本身。</p>
      <div class="sec__total"><span>捐赠金额</span><span class="money">${money(amount)}</span></div>
      <div class="sec__total"><span>税前扣除可节税</span><span class="money pos">−${money(refund)}</span></div>
      <div class="sec__total"><span>实际净支出</span><span class="money">${money(amount - refund)}</span></div>
      <div class="sec__total"><span>获得银翅膀</span><span>×${wings}（可掷 2 粒骰子 1 次）</span></div>
      ${enGain ? `<div class="sec__total"><span>状态回升</span><span class="money pos">精力 +${enGain}</span></div>` : ''}
      <div class="sec__total"><span>你的现金</span><span class="money ${enough?'':'neg'}">${money(p.cash)}</span></div>
      <p class="hint" style="margin-top:8px">🪶 银翅膀是一次性的「掷 2 粒骰子」机会：<b>走得快，但落点更难控制</b>。
        打算精准落到某个格子时，就不要用它。</p>
    </div>
    ${foot(`
      <button class="btn btn--text" data-no>放弃捐赠</button>
      <button class="btn btn--primary" data-yes ${enough?'':'disabled'}>捐赠 ${money(amount)}</button>
    `)}`,
    { onMount(m, token){
      let submitted = false;
      const yesBtn = $('[data-yes]',m), noBtn = $('[data-no]',m);
      yesBtn.onclick = ()=>{
        if(submitted || yesBtn.disabled || !U.isModalActive(token) || !m.isConnected || G().g !== g || g.pending !== P) return;
        submitted = true; yesBtn.disabled = true;
        const r = A.doCharity(g,true);
        if(!r.ok){ submitted = false; yesBtn.disabled = false; return U.toast(r.msg,'err'); }
        finishTurnAction();
        U.toast(`已捐赠 ${money(r.amount)}，税前扣除节税 ${money(r.refund)}，获得银翅膀 ×${r.wings}`, 'ok');
      };
      noBtn.onclick = ()=>{
        if(submitted || !U.isModalActive(token) || !m.isConnected || G().g !== g || g.pending !== P) return;
        submitted = true;
        A.doCharity(g,false); finishTurnAction();
      };
    }});
}

/* ------------------------------ 孩子 / 失业 ------------------------------ */
function showBaby(g, p, P){
  const capped = p.children >= 3;
  U.openModal(`
    <div class="modal__head"><h3>👶 孩子</h3></div>
    <div class="modal__body">
      <p class="hint">${capped?'每人最多 3 个孩子，本次不再增加支出。':`增加一个孩子，每月支出增加 ${money(p.job.perChild)}。`}</p>
      <div class="sec__total"><span>当前孩子数量</span><span class="money">${p.children} / 3</span></div>
      <p class="hint">从本次添丁开始逐年计龄：${window.FAMILY.childAdultAge} 岁起养育支出减半，${window.FAMILY.childIndependentAge} 岁起归零。每经过一个结算日只增长一年。</p>
    </div>
    ${foot(`<button class="btn btn--primary" data-ok>确定</button>`)}`,
    { onMount(m, token){
      let submitted = false;
      $('[data-ok]',m).onclick = ()=>{
        if(submitted || !U.isModalActive(token) || G().g !== g || g.pending !== P) return;
        submitted = true; A.addBaby(g); finishTurnAction();
      };
    }});
}
/* 失业：被裁真正可怕的地方不是那笔补偿（按 N+1 惯例你其实是【收到】钱），
   而是从此没有工资、而支出一分不少。所以这里把它做成「收入中断 + 求职期」，
   而不是旧版的「付一个月总支出」—— 后者方向正好反了。 */
function showDownsized(g, p, P){
  const base = P.amount;                                  /* 落格时锁定的「一个月总支出」 */
  const sev  = Math.round(base * (window.UNEMPLOYMENT.severance || 1));
  const f0   = E.finance(p);                              /* 此刻工资尚未归零 */
  const after = Math.round(f0.cashflow - f0.inc.salary);  /* 工资归零后的月现金流 */
  const U2 = window.UNEMPLOYMENT;
  const age = E.isAgeMode(g) ? E.ageOf(g) : 0;
  const need = U2.effortBase + (age > 40 ? U2.over40Extra : 0) + (age > 50 ? U2.over50Extra : 0);
  U.openModal(`
    <div class="modal__head"><h3>📉 裁员失业</h3></div>
    <div class="modal__body">
      <p class="hint">你被裁员了。按国内 N+1 的惯例，你会<b>拿到一笔离职补偿</b>；
        但真正的冲击是<b>工资归零，而支出一分不少</b>。</p>
      <div class="sec__total"><span>领取离职补偿</span><span class="money pos">+${money(sev)}</span></div>
      <div class="sec__total"><span>工资收入</span><span class="money neg">${money(f0.inc.salary)} → ¥0</span></div>
      <div class="sec__total"><span>失业后的月现金流</span><span class="money ${after<0?'neg':''}">${money(after)}</span></div>
      <div class="sec__total"><span>预计求职所需</span><span>${need} 个回合${age > 40 ? `（${age} 岁，年龄门槛 +${need - U2.effortBase}）` : ''}</span></div>
      <p class="hint" style="margin-top:8px">每回合可点「投递简历 · 求职」推进进度，每次消耗 <b>${U2.huntEnergy} 点精力</b>；
        精力不够时只能先休息，求职期会被拉长。<br>
        期间只能靠<b>储蓄、被动收入或变卖资产</b>撑过去 —— 这就是「应急金」存在的全部意义。</p>
    </div>
    ${foot(`<button class="btn btn--primary btn--block" data-ok>接受现实，开始求职</button>`)}`,
    { onMount(m, token){
      let submitted = false;
      const okBtn = $('[data-ok]',m);
      okBtn.onclick = ()=>{
        if(submitted || okBtn.disabled || !U.isModalActive(token) || G().g !== g || g.pending !== P) return;
        submitted = true; okBtn.disabled = true;
        const r = A.doDownsized(g, P.amount);
        if(!r.ok){ submitted = false; okBtn.disabled = false; return U.toast(r.msg, 'err'); }
        window.UiGame.renderAll();
        finishTurnAction();
        U.toast(`已领取离职补偿 ${money(r.severance)}；工资归零，预计需要 ${r.need} 个回合求职`, 'err');
      };
    }});
}

/* ------------------------------ 财务自由圈：企业投资 ------------------------------ */
function showBusiness(g, p, P){
  const sp = FAST_TRACK[p.ftPos];
  const bizId = window.UiGame.bizOfSpace(sp, p.ftPos);
  const owned = bizId ? p.assets.ftBusiness.find(b=>b.bizId===bizId) : null;
  U.openModal(`
    <div class="modal__head"><h3>🏭 企业投资（财务自由圈）</h3></div>
    <div class="modal__body">
      <p class="hint">财务自由圈投资<b>只能用现金购买，不允许贷款</b>。购买企业可增加月现金流；第一个通过购买企业使月现金流增加 ≥ ${money(E.empireTarget())} 的玩家获胜。</p>
      <div class="sec__total"><span>你的现金</span><span class="money">${money(p.cash)}</span></div>
      <div class="sec__total"><span>已通过企业累计增加</span><span class="money">${money(p.ftGain||0)} / ${money(E.empireTarget())}</span></div>
      <div class="picklist">
        ${FT_BUSINESSES.map(b=>`
          <button class="pick" data-buy="${b.id}" ${p.cash<b.cost?'disabled style="opacity:.45"':''}>
            <span class="pick__ico">${b.ico}</span>
            <span><span class="pick__t">${b.nm}</span>
            <span class="pick__d">价格 ${money(b.cost)} · 月现金流 +${money(b.cf)}<br>${U.operatingPreview(p,'ftBusiness',b)}</span></span>
            <span class="pick__go">›</span></button>`).join('')}
      </div>
      ${(g.rule==='202' && owned)?`
        <div class="sec__title">开设特许经营（202）</div>
        <p class="hint">你已拥有【${owned.nm}】，可支付首付 ${money(Math.round(owned.cost*0.2))} 开设特许经营，获得额外现金流 +${money(Math.round(owned.cf*0.5))}。</p>
        <button class="btn btn--tonal btn--block" data-franchise="${owned.bizId}">开设特许经营</button>`:''}
    </div>
    ${foot(`<button class="btn btn--text" data-pass>本轮不投资</button>`)}`,
    { onMount(m, token){
      let submitted = false;
      $$('[data-buy]',m).forEach(b=>b.onclick=()=>{
        if(submitted || b.disabled || !U.isModalActive(token) || G().g !== g || g.pending !== P) return;
        submitted = true; b.disabled = true;
        const r = A.buyFTBusiness(g, b.dataset.buy);
        if(!r.ok){ submitted = false; b.disabled = false; return U.toast(r.msg,'err'); }
        finishTurnAction();                       /* 必须走统一收尾：清 pending，否则本轮会卡死 */
        if(g.over){ window.UiGame.winnerModal(); return; }
        U.toast('企业购买成功','ok');
      });
      if($('[data-franchise]',m)) $('[data-franchise]',m).onclick = ()=>{
        if(submitted || !U.isModalActive(token) || G().g !== g || g.pending !== P) return;
        submitted = true;
        const r = A.openFranchise(g, $('[data-franchise]',m).dataset.franchise);
        if(!r.ok){ submitted = false; return U.toast(r.msg,'err'); }
        finishTurnAction();
        if(g.over){ window.UiGame.winnerModal(); return; }
        U.toast('特许经营已开设','ok');
      };
      $('[data-pass]',m).onclick = ()=>{ if(!submitted && U.isModalActive(token) && G().g === g && g.pending === P){ submitted = true; finishTurnAction(); } };
    }});
}

/* ------------------------------ 财务自由圈：梦想格 ------------------------------ */
function showDream(g, p, P){
  const dream = P.dream;
  const mine = p.dreamIdx === dream.id;
  const enough = p.cash >= dream.cost;
  U.openModal(`
    <div class="modal__head"><h3>🌸 梦想格</h3></div>
    <div class="modal__body">
      <div class="cardface">
        <div class="cardface__no">财务自由圈梦想</div>
        <div class="cardface__title">${dream.ico} ${esc(dream.nm)}</div>
        <div class="kv"><span class="kv__k">费用</span><span class="kv__v">${money(dream.cost)}</span></div>
        <div class="kv"><span class="kv__k">你的现金</span><span class="kv__v ${enough?'':'neg'}">${money(p.cash)}</span></div>
      </div>
      ${mine ? `<p class="hint">这是<b>你的梦想</b>（奶酪所在格）。停在梦想格并支付费用即可买下梦想 —— 第一个买下梦想的玩家获胜。</p>`
             : `<p class="hint">这是其他玩家选定的梦想格，你无法购买。</p>`}
      <div class="sec__total"><span>你的梦想</span><span>${DREAMS[p.dreamIdx].ico} ${esc(DREAMS[p.dreamIdx].nm)} ${money(DREAMS[p.dreamIdx].cost)}</span></div>
    </div>
    ${foot(`
      <button class="btn btn--text" data-pass>本轮不购买</button>
      ${mine?`<button class="btn btn--primary" data-buy ${enough?'':'disabled'}>支付 ${money(dream.cost)} 买下梦想</button>`:''}
    `)}`,
    { onMount(m, token){
      let submitted = false;
      $('[data-pass]',m).onclick = ()=>{ if(!submitted && U.isModalActive(token) && G().g === g && g.pending === P){ submitted = true; finishTurnAction(); } };
      if($('[data-buy]',m)) $('[data-buy]',m).onclick = ()=>{
        if(submitted || !U.isModalActive(token) || G().g !== g || g.pending !== P) return;
        submitted = true;
        const r = A.buyDream(g);
        if(!r.ok){ submitted = false; return U.toast(r.msg,'err'); }
        finishTurnAction();                       /* 同样要清 pending，避免残留锁死回合 */
        window.UiGame.winnerModal();
      };
    }});
}

/* ------------------------------ 财务自由圈：特殊格 ------------------------------ */
function showFTEvent(g, p, P){
  if(P && P._consumed){
    finishTurnAction();
    return;
  }
  const ev = P.ev;
  const amount = P.amount || 0;                  /* 落格时已锁定的金额，与实际扣款一致 */
  const enough = p.cash >= amount;
  U.openModal(`
    <div class="modal__head"><h3>${ev.ico} ${esc(ev.nm)}</h3></div>
    <div class="modal__body">
      <p class="hint">${esc(ev.desc)}</p>
      <div class="sec__total"><span>本次需支付</span><span class="money neg">${money(amount)}</span></div>
      <div class="sec__total"><span>手头现金</span><span class="money ${enough?'':'neg'}">${money(p.cash)}</span></div>
      ${enough ? '' : shortfallPanel(g, p, amount)}
    </div>
    ${foot(`
      ${enough ? '' : `<button class="btn btn--danger" data-bankrupt>宣告破产</button>`}
      <button class="btn btn--primary" data-ok ${enough?'':'disabled'}>
        ${enough ? '接受结果' : `还差 ${money(amount - p.cash)}`}</button>
    `)}`,
    { onMount(m, token){
      let submitted = false;
      const okBtn = $('[data-ok]',m);
      okBtn.onclick = ()=>{
        if(submitted || okBtn.disabled || !okBtn.isConnected || !U.isModalActive(token) || !m.isConnected || G().g !== g || g.pending !== P) return;
        submitted = true; okBtn.disabled = true;
        const r = A.ftEvent(g, P.key, amount, { pendingId: P.pendingId, sessionToken: E.sessionToken(g) });
        if(!r.ok){ submitted = false; okBtn.disabled = false; return U.toast(r.msg, 'err'); }
        finishTurnAction();
      };
      bindShortfall(m, g, p, amount, token);
    }});
}

window.UiPending = { showPending, face, clearHandover };
})();
