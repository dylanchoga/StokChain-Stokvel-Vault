import {short,ethersJS,wallet,signedContract,walletTx,chainSnapshot,readContract,contractFor,avax,txUrl,EXPLORER} from './chain.js';

const root=document.querySelector('#app');
const state={user:null,csrf:null,groups:[],group:null,chain:null,config:null,rate:null,page:'dashboard',modal:null,authTab:'login',working:false,chainLoading:false,chainError:'',invitation:'',currentWallet:null};
const htmlEscape = s => String(s??'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const escape = htmlEscape;
const fmt = n=>Number(n).toLocaleString('en-ZA',{maximumFractionDigits:2});
const clip = s=>escape(s||'');
const txLink=(hash,label='View on Fuji ↗')=>hash?`<a href="${txUrl(hash)}" target="_blank" rel="noopener noreferrer">${label}</a>`:'—';
const fmtZar = n=>Number(n).toLocaleString('en-ZA',{minimumFractionDigits:2,maximumFractionDigits:2});
const TYPE_LABELS=['Rotating','Savings','Emergency','Investment'];
function isV2(g=state.group){return Number(g?.contract_version)===2}
function groupType(g=state.group){return isV2(g)?`${TYPE_LABELS[Number(g.stokvel_type)]||'Custom'} Stokvel`:'Classic Stokvel (V1)'}
function contractAddress(g=state.group){return contractFor(state.config,g)}
function fmtDate(ts){return Number(ts)>0?new Date(Number(ts)*1000).toLocaleString('en-ZA',{dateStyle:'medium',timeStyle:'short'}):'No date restriction'}
function defaultUnlockLocal(){let d=new Date(Date.now()+7*86400000);d=new Date(d.getTime()-d.getTimezoneOffset()*60000);return d.toISOString().slice(0,16)}
function payoutLockMessage(){
 if(!isV2()||!state.chain?.rules)return '';
 const r=state.chain.rules;
 if(state.group.stokvel_type===2)return 'Emergency payouts can be requested whenever the group has funds; approvals are still required.';
 const future=Date.now()<r.nextPayoutAt*1000;
 if(state.group.stokvel_type===0){
   const next=state.chain.wallets[r.nextRecipientIndex];
   return `Rotating payout: ${clip(nameFor(next))} is next. ${future?'Next payout is due '+fmtDate(r.nextPayoutAt)+'.':'Rotation payout is due.'}`;
 }
 return (future?'Withdrawals are locked until ':'Withdrawals have been unlocked since ')+fmtDate(r.nextPayoutAt)+'.';
}
function v2RulePanel(){
 if(!isV2())return '';
 const g=state.group, r=state.chain?.rules;
 const lock=r?r.nextPayoutAt:g.first_payout_at;
 const interval=r?r.rotationInterval:g.rotation_interval;
 const cap=r?r.maxPayoutBps:g.max_payout_bps;
 return `<div class="panel v2-rules"><div class="section-head"><h2>${groupType(g)} rules</h2><span class="pill">V2 · Fuji</span></div>
  <div class="v2-rule-grid"><div><span class="tiny">Member approvals</span><strong>${g.threshold}</strong></div>
  <div><span class="tiny">Payout limit</span><strong>${(Number(cap)/100).toLocaleString('en-ZA')}% of current balance</strong></div>
  <div><span class="tiny">${g.stokvel_type===0?'Next rotation':g.stokvel_type===2?'Withdrawal date restriction':'Earliest withdrawal'}</span><strong>${g.stokvel_type===2?'None':fmtDate(lock)}</strong></div>
  ${g.stokvel_type===0?`<div><span class="tiny">Rotation interval</span><strong>${Math.floor(Number(interval)/86400)} days</strong></div>`:''}</div>
  <p class="tiny">Rules are fixed in the smart contract. Funds move only after sufficient approvals and a member executes the payout.</p></div>`;
}
function canRequest(){return !isV2()||!state.chain?.rules||state.group.stokvel_type===2||Date.now()>=state.chain.rules.nextPayoutAt*1000;}

// Show rand FIRST, and the actual on-chain AVAX directly below. Never invent a conversion rate.
function money(wei,{compact=false,sign=''}={}){
 const missing=wei===null||wei===undefined;
 const amount=missing?NaN:Number(wei)/1e18;
 const valid=Number.isFinite(amount)&&amount>=0;
 const rate=Number(state.rate?.zar_per_avax);
 const liveQuote=state.rate?.available&&Number.isFinite(rate)&&rate>0;
 const rands=valid?(amount===0?'R 0.00':liveQuote?`≈ R ${fmtZar(amount*rate)}`:'R —'):'R —';
 const token=valid?avax(wei,8):'—';
 const suffix=!valid?'Awaiting confirmed Fuji data':!liveQuote&&amount!==0?'Live rand quote unavailable':'Fuji testnet';
 return `<span class="amount-pair${compact?' compact':''}"><span class="zar-amount">${sign}${rands}</span><span class="avax-amount">${sign}${token} AVAX</span><span class="money-hint">${suffix}</span></span>`;
}
function rateText(){
 const rate=Number(state.rate?.zar_per_avax);
 return state.rate?.available&&Number.isFinite(rate)&&rate>0
   ? `Estimated rate: 1 AVAX ≈ R ${fmtZar(rate)} (${clip(state.rate.source)}).`
   : 'Live rate unavailable. Enter an AVAX amount directly.';
}
const words={Contribution:'contributed',PayoutRequested:'requested a payout',PayoutApproved:'approved a payout',PayoutExecuted:'released a payout'};
let toastId=0;
function toast(message,isError=false){const host=document.getElementById('toast');const item=document.createElement('div');item.className='toast'+(isError?' error':'');item.textContent=message;host.append(item);const id=++toastId;setTimeout(()=>item.remove(),7500);}
function detail(e){return typeof e==='string'?e:Array.isArray(e)?e.map(x=>x.msg).join('; '):JSON.stringify(e);}
async function api(path,{method='GET',body}={}){
 const headers={};if(body!==undefined)headers['Content-Type']='application/json';
 if(!['GET','HEAD'].includes(method)&&state.csrf)headers['X-CSRF-Token']=state.csrf;
 let response;
 try {response=await fetch(path,{method,headers,credentials:'same-origin',body:body===undefined?undefined:JSON.stringify(body)});}catch {throw new Error('Cannot reach Python server. Check that START_HERE.bat is still running.');}
 let json={};try{json=await response.json();}catch{}
 if(!response.ok){if(response.status===401 && path!='/api/auth/login'){state.user=null;state.csrf=null;render();}throw new Error(detail(json.detail||`Server error ${response.status}`));}
 return json;
}
async function boot(){
 try{state.config=await api('/api/config');let who=await api('/api/auth/me');state.user=who.user;state.csrf=who.csrf;await refreshGroups();}catch(err){if(state.user)toast(err.message,true);}
 render();
}
async function refreshGroups(){
 state.groups=await api('/api/groups');
 if(state.group){state.group=state.groups.find(x=>x.id===state.group.id)||null;}
 if(!state.group&&state.groups.length)state.group=state.groups[0];
 if(state.group)await loadGroup();else {state.chain=null;state.chainError='';}
}
async function loadGroup(){
 if(!state.group)return;
 const id=state.group.id;state.chainLoading=true;state.chainError='';state.chain=null;
 try{
   const group=await api(`/api/groups/${id}`);
   if(state.group?.id!==id)return;
   state.group=group;
   if(group.status==='active'){
     const names=Object.fromEntries(group.members.filter(m=>m.wallet&&m.chain_active).map(m=>[m.wallet.toLowerCase(),m.name]));
     state.chain=await chainSnapshot(state.config,group,names);
     if(state.user?.wallet&&state.chain){
       try{
         const c=await readContract(contractAddress(group),group.contract_version);
         await Promise.all(state.chain.requests.map(async r=>{r.myApproved=await c.hasApproved(group.chain_key,r.id,state.user.wallet);}));
       }catch{}
     }
   }
 }catch(err){state.chainError=err.message;}
 finally{state.chainLoading=false;render();}
}
async function switchGroup(id){state.group=state.groups.find(g=>g.id===id)||null;state.chain=null;state.chainError='';render();if(state.group)await loadGroup();}
function nav(page){state.page=page;state.modal=null;render();}
function stat(label,value,icon){return `<div class="stat"><div class="stat-art">${icon}</div><div><label>${label}</label><strong>${value}</strong></div></div>`;}
function nameFor(address){const m=state.group?.members?.find(x=>x.wallet?.toLowerCase()===address?.toLowerCase());return m?m.name:short(address||'');}
function myGroup(){return !!state.group}
function owner(){return state.group && state.user?.id===state.group.owner_id}
function memberActive(){return !!state.group?.chain_active}
function working(){return state.working?'disabled':''}
function activeStatus(){return state.group?.status==='active'}
function chainNotice(){
 if(!state.group) return '';
 if(state.group.status==='draft')return `<div class="banner"><div><strong>Group saved — not on the blockchain yet</strong><div class="sub">${groupType()}. Publish on Fuji before members can contribute.</div></div>${owner()?`<button class="btn primary small" data-action="publish">${contractAddress()?'Publish on Fuji':isV2()?'Deploy V2 contract first':'Deploy contract first'}</button>`:''}</div>`;
 if(!memberActive())return `<div class="warning">Your invite has been accepted. The creator must activate your wallet on Fuji before you can contribute or approve payouts.</div>`;
 if(state.chainError)return `<div class="warning">Live blockchain data unavailable: ${escape(state.chainError)}. No unverified balances are displayed. <button class="btn small outline" data-action="refresh">Retry</button></div>`;
 if(state.chainLoading)return `<div class="notice">Checking confirmed blockchain transactions on Avalanche Fuji…</div>`;
 return '';
}
function authUI(){
 const register=state.authTab==='register';
 return `<div class="auth-shell auth-centered">
   <header class="auth-brandbar"><div class="brand"><span class="brand-mark">♧</span>Stokvel<em>Vault</em></div></header>
   <main class="auth-content">
    <h1 class="auth-tagline">Save together. Approve together. <em>Grow together.</em></h1>
    <img class="auth-image" src="/assets/community.jpg" alt="Community stokvel members working together around a laptop">
    <section class="auth-card" aria-label="Stokvel Vault account access">
     <div class="auth-tabs"><button type="button" data-action="auth-login" class="${!register?'active':''}">Log in</button><button type="button" data-action="auth-register" class="${register?'active':''}">Create account</button></div>
     <form id="auth-form" class="stack">
      ${register?`<div class="field"><label for="fullName">Full name</label><input id="fullName" name="name" required minlength="2" maxlength="60" autocomplete="name" placeholder="Full name"></div>`:''}
      <div class="field"><label for="email">Email address</label><input id="email" type="email" name="email" required autocomplete="email" placeholder="Email address"></div>
      <div class="field"><label for="password">Password</label><input id="password" type="password" name="password" required ${register?'minlength="10" autocomplete="new-password"':'autocomplete="current-password"'} placeholder="${register?'Password (at least 10 characters)':'Password'}"></div>
      <button class="btn primary full submit" ${working()}>${register?'Create account':'Log in'} →</button>
     </form>
    </section>
    <p class="auth-disclaimer">Avalanche Fuji Testnet · No real funds</p>
   </main>
  </div>`;
}
function appShell(){
 const items=[['dashboard','⌂','Dashboard'],['groups','♧','My Groups'],['members','♧','Members'],['contributions','◉','Contributions'],['payouts','⇥','Payouts'],['activity','◷','Activity'],['settings','⚙','Settings']];
 const walletBadge=state.user.wallet?short(state.user.wallet):'Connect Wallet';
 return `<div class="app-shell"><header class="topbar"><div class="brand"><span class="brand-mark">♧</span>Stokvel<em>Vault</em></div><nav class="top-links"><button data-page="dashboard">Dashboard</button><button data-page="groups">My Groups</button><button data-page="settings">Settings</button></nav><div class="topright"><span class="username">${clip(state.user.name)}</span><button class="btn primary small" data-action="connect-wallet">▣ <span class="wallet-label">${walletBadge}</span></button><span class="pill gold">Fuji Testnet</span></div></header><div class="workspace"><aside class="sidebar">${items.map(([page,ico,label])=>`<button data-page="${page}" class="nav-item ${page===state.page?'active':''}"><span class="ni">${ico}</span>${label}</button>`).join('')}<div class="sidebar-bottom"><div class="side-profile"><span class="side-avatar" aria-hidden="true">♙</span><div class="side-user"><strong>${clip(state.user.name)}</strong><span>${state.user.wallet?short(state.user.wallet):'Wallet not connected'}</span></div></div><button class="side-logout" data-action="logout" aria-label="Log out of your account">↪ Log out</button></div><div class="sidefoot">◉ Avalanche Fuji · Chain 43113<br>Wallet-signed actions only</div></aside><main class="main">${pageContent()}</main></div>${renderModal()}</div>`;
}
function groupsSelector(){return state.groups.length?`<div class="selectline"><select class="ui" id="group-select" aria-label="Select stokvel group">${state.groups.map(g=>`<option value="${g.id}" ${g.id===state.group?.id?'selected':''}>${clip(g.name)}${g.status==='draft'?' (draft)':''}</option>`).join('')}</select><button class="btn outline small" data-action="create-group">+ New group</button></div>`:''}
function header(title,subtitle='',controls=''){return `<div class="page-head"><div class="section-head"><div><h1>${title}</h1>${subtitle?`<p class="sub">${subtitle}</p>`:''}</div>${controls}</div>${state.groups.length&&state.page!=='groups'?groupsSelector():''}</div>`}
function emptyGroup(){return `<div class="panel empty"><span class="empty-icon">♧</span><strong>Your savings journey starts here</strong><p>You haven't joined or created a stokvel yet.</p><div class="inline-flex"><button class="btn primary" data-action="create-group">+ Create a group</button><button class="btn outline" data-action="join-group">Join with a code</button></div></div>`}
function pageContent(){if(state.page==='groups')return groupsPage();if(!myGroup()&&state.page==='dashboard')return emptyDashboard();if(!myGroup()&&state.page!=='settings') return `<div class="detail-main">${header(titleFor(state.page))}${emptyGroup()}</div>`;
 switch(state.page){case'dashboard':return dashboard();case'members':return membersPage();case'contributions':return contributionsPage();case'payouts':return payoutsPage();case'activity':return activityPage();case'settings':return settingsPage();default:return groupsPage();}}
function titleFor(key){return {dashboard:'Dashboard',groups:'My Groups',members:'Members',contributions:'Contributions',payouts:'Payouts',activity:'Activity',settings:'Settings'}[key]||'Dashboard'}
function groupBanner(){return chainNotice();}
function currentBalance(){return state.group?.status==='draft'?money(0n):state.chain?money(state.chain.balance):money(null)}
function currentCount(field){return state.group?.status==='draft'?'0':state.chain?String(state.chain[field]):'—'}
function memberCount(){return state.group?.status==='draft'?'1':state.chain?String(state.chain.wallets.length):'—'}
function emptyDashboard(){
 return `<section class="hero"><img class="hero-img" src="/assets/community.jpg" alt="Stokvel community"><div class="hero-text"><div class="eyebrow">COMMUNITY SAVINGS</div><h1>Dashboard</h1><h2>Your Stokvel Vault</h2></div></section><div class="stat-grid">${stat('Group Balance',money(0n),'▣')}${stat('Members','0','♧')}${stat('Contributions','0','◉')}${stat('Requests','0','⇥')}</div><div class="main-grid"><div class="panel savings"><h2>Group Savings</h2><div class="savings-content"><img class="jar" src="/assets/savings-jar.jpg" alt="Illustrated savings jar"><div><div class="large-number">${money(0n)}</div><p class="tiny">Create or join a group to start saving</p></div></div><div class="progress"><div style="width:0%"></div></div></div><div class="panel activity"><div class="section-head"><h2>Recent Activity</h2></div><div class="empty"><span class="empty-icon">◷</span><strong>Nothing here yet</strong><p>Confirmed contributions and approvals will appear here.</p></div></div></div><div class="actions"><button class="btn primary action" data-action="create-group">+ Create Stokvel →</button><button class="btn outline action" data-action="join-group">Join With a Code →</button><button class="btn gold action" data-page="settings">Connect Wallet →</button></div>`;
}
function dashboard(){
 const g=state.group;
 const recent=(state.chain?.activity||[]).slice(0,3);
 const main=`<section class="hero"><img class="hero-img" src="/assets/community.jpg" alt="Stokvel community members"><div class="hero-text"><div class="eyebrow">COMMUNITY SAVINGS</div><h1>Dashboard</h1><h2>${clip(g.name)}</h2></div></section>${groupBanner()}${v2RulePanel()}<div class="stat-grid">${stat('Group Balance',currentBalance(),'▣')}${stat('Members',memberCount(),'♧')}${stat('Contributions',currentCount('contributionCount'),'◉')}${stat('Requests',currentCount('requestCount'),'⇥')}</div><div class="main-grid"><div class="panel savings"><h2>Group Savings</h2><div class="savings-content"><img class="jar" src="/assets/savings-jar.jpg" alt="Illustrated savings jar"><div><div class="large-number">${currentBalance()}</div><p class="tiny">${g.status==='draft'?'Not yet published':state.chain?'Verified on Avalanche Fuji':'Waiting for blockchain verification'}</p></div></div><div class="progress"><div style="width:${state.chain?.balance?Math.min(100,Math.max(2,Number(state.chain.balance)/1e18*10)):0}%"></div></div><div class="tiny">Every successful contribution goes directly to your group vault on Fuji.</div></div><div class="panel activity"><div class="section-head"><h2>Recent Activity</h2><button class="btn text small" data-page="activity">View all →</button></div>${state.chain?.historyError?`<div class="warning">${escape(state.chain.historyError)}</div>`:recent.length?`<div class="timeline">${recent.map(activityLine).join('')}</div>`:`<div class="empty"><span class="empty-icon">◷</span><strong>No contributions yet</strong><p>Confirmed transactions will appear here.</p></div>`}</div></div><div class="actions"><button class="btn primary action" data-action="contribute" ${!memberActive()||!state.chain?'disabled':''}>◉ &nbsp; Contribute →</button><button class="btn outline action" data-action="payout" ${!memberActive()||!state.chain?'disabled':''}>⇥ &nbsp; Request Payout →</button><button class="btn gold action" data-page="payouts">✓ &nbsp; Approvals →</button></div>`;
 return main;
}
function groupsPage(){return `<div class="detail-main">${header('My Stokvel Groups','Only groups you have created or joined appear here.',`<div class="inline-flex"><button data-action="join-group" class="btn outline small">Join with code</button><button data-action="create-group" class="btn primary small">+ Create group</button></div>`)}${state.groups.length?`<div class="cardlist">${state.groups.map(g=>`<div class="groupcard"><div class="row between"><h3>${clip(g.name)}</h3><span class="pill ${g.status==='draft'?'gold':''}">${g.status==='draft'?'Draft':'Fuji live'}</span></div><p>${g.owner_id===state.user.id?'You created this group':'Member'} · ${groupType(g)} · ${g.threshold} approvals required</p><div class="space"></div><button class="btn primary small" data-action="open-group" data-id="${g.id}">Open group →</button></div>`).join('')}</div>`:emptyGroup()}</div>`}
function membersPage(){
 const g=state.group;const members=g.members||[];
 return `<div class="detail-main">${header('Members',`People in ${clip(g.name)}`,owner()?`<button class="btn primary small" data-action="invite">+ Invite member</button>`:'')}${groupBanner()}<div class="panel"><div class="section-head"><h2>Group Members</h2><span class="pill">${members.length} joined</span></div><div class="list">${members.map(m=>`<div class="list-item"><div class="row"><span class="small-icon">♧</span><div class="left"><strong>${clip(m.name)} ${m.id===g.owner_id?'<span class="pill gold">Creator</span>':''}</strong><span class="tiny">${m.wallet?short(m.wallet):'Wallet not linked'} · ${m.chain_active?'Active on Fuji':'Awaiting activation'}</span></div></div><div class="inline-flex">${m.chain_active?'<span class="pill">On-chain ✓</span>':owner()&&g.status==='active'&&m.id!==state.user.id?`<button class="btn primary small" data-action="activate" data-id="${m.id}">Activate on Fuji</button>`:'<span class="pill gold">Pending</span>'}</div></div>`).join('')}</div></div>${owner()&&isV2(g)&&g.stokvel_type===0&&g.status==='active'?`<div class="panel"><div class="section-head"><h3>Rotation payout order</h3><button class="btn outline small" data-action="rotation-order" ${state.chain?.contributionCount>0?'disabled':''}>Set payout order</button></div><p class="sub">Choose the order for active wallets before the first contribution. Once contributions start, the order and membership list are locked on-chain.</p>${state.chain?.wallets?.length?`<p class="tiny">Current on-chain order: ${state.chain.wallets.map(nameFor).map(clip).join(' → ')}</p>`:''}</div>`:''}${owner()?`<div class="panel invite-card"><div class="section-head"><h3>Invite new members</h3><button class="btn outline small" data-action="invite">Create invite code</button></div><p class="sub">Members use your invitation code to join. You activate their wallet on-chain before they can contribute.</p></div>`:''}</div>`;
}
function contributionsPage(){
 const g=state.group;const data=state.chain;
 const logs=(data?.activity||[]).filter(x=>x.type==='Contribution');
 return `<div class="detail-main">${header('Contributions','Every confirmed payment is verifiable on Avalanche Fuji.',`<button class="btn primary small" data-action="contribute" ${!memberActive()||!data?'disabled':''}>+ Contribute</button>`)}${groupBanner()}<div class="cols"><div class="panel"><div class="section-head"><h2>Member Totals</h2><span class="pill">${data?.members.length||0} active</span></div>${data?.members.length?`<div class="list">${data.members.map(m=>`<div class="list-item"><div class="left"><strong>${clip(m.name)}</strong><span class="tiny">${short(m.wallet)}</span></div>${money(m.contributed,{compact:true})}</div>`).join('')}</div>`:`<div class="empty">No on-chain member totals available yet.</div>`}</div><div class="panel"><h2>Rand ↔ AVAX</h2><p class="sub" style="margin:8px 0 17px">Enter rands first. AVAX is transferred on Fuji.</p>${converter('standalone')}<div class="hint">${clip(state.rate?.disclaimer||'Checking market reference price…')}</div></div></div><div class="space"></div><div class="panel"><div class="section-head"><h2>Contribution History</h2><span class="pill">${data?data.contributionCount:0} confirmed</span></div>${data?.historyError?`<div class="warning">${clip(data.historyError)}</div>`:logs.length?`<div class="ledger-list">${logs.map(log=>`<div class="ledger-row"><div><strong>${clip(nameFor(log.actor))}</strong><small>${short(log.actor)}</small></div><div>${money(log.amount,{compact:true,sign:"+"})}<small>Block ${log.block}</small></div><div class="right">${txLink(log.tx,'Verify ↗')}</div></div>`).join('')}</div>`:`<div class="empty"><span class="empty-icon">◉</span><strong>No confirmed contributions</strong><p>Members' successful Fuji transfers will appear here. R estimates use the current rate, not the historical rate.</p></div>`}</div></div>`;
}
function activityLine(a){return `<div class="timeline-item"><div class="row"><span class="small-icon">${a.type==='Contribution'?'◉':a.type==='PayoutApproved'?'✓':'⇥'}</span><div><strong>${clip(nameFor(a.actor))}</strong> ${words[a.type]||'made an update'}${a.amount!==null?` ${money(a.amount,{compact:true})}`:''}<div class="tiny">Block ${a.block}</div></div></div>${txLink(a.tx,'↗')}</div>`;}
function activityPage(){return `<div class="detail-main">${header('Blockchain Activity','The transactions below are fetched from the Fuji smart contract.',`<button class="btn outline small" data-action="refresh">Refresh</button>`)}${groupBanner()}<div class="panel">${state.chain?.historyError?`<div class="warning">${clip(state.chain.historyError)}</div>`:state.chain?.activity.length?`<div class="timeline">${state.chain.activity.map(activityLine).join('')}</div>`:`<div class="empty"><span class="empty-icon">◷</span><strong>No on-chain activity yet</strong><p>There are no verified contributions or payouts to display.</p></div>`}</div></div>`;}
function payoutsPage(){
 const g=state.group;const requests=(state.chain?.requests||[]).slice().reverse();
 return `<div class="detail-main">${header('Payout Requests','Members approve together before test funds leave the vault.',`<button data-action="payout" ${!memberActive()||!state.chain||!canRequest()?'disabled':''} class="btn primary small">+ Request payout</button>`)}${groupBanner()}<div class="panel"><div class="section-head"><h2>Approval Rule</h2><span class="pill">${g.threshold} approvals required</span></div><p class="sub">Only active group wallets can approve. A requester's initial request counts as their own approval. Money stays in the vault until the threshold is reached and a member executes the payout.</p>${isV2()?`<p class="sub v2-payout-notice">${payoutLockMessage()} Payouts also obey the configured percentage limit.</p>`:''}</div><div class="space"></div>${requests.length?`<div class="list">${requests.map(r=>`<div class="panel"><div class="section-head"><div><h2>${clip(r.reason)}</h2><p class="sub">Requested by ${clip(nameFor(r.proposer))}</p></div><span class="pill ${r.executed?'':'gold'}">${r.executed?'Released':r.approvals>=g.threshold?'Ready to release':'Pending'}</span></div><div class="row between wrap"><div><div class="large-number">${money(r.amount)}</div><p class="tiny">To ${clip(nameFor(r.recipient))} · ${short(r.recipient)}</p></div><div><strong>${r.approvals} / ${g.threshold} approvals</strong><div class="progress" style="width:220px;max-width:100%"><div style="width:${Math.min(100,r.approvals/g.threshold*100)}%"></div></div></div></div><div class="inline-flex" style="margin-top:17px">${!r.executed&&memberActive()?`<button class="btn outline small" ${r.myApproved||state.working?'disabled':''} data-action="approve" data-id="${r.id}">${r.myApproved?'Already approved':'✓ Approve'}</button>${r.approvals>=g.threshold?`<button class="btn primary small" data-action="release" data-id="${r.id}">Release funds</button>`:''}`:''}</div></div>`).join('')}</div>`:`<div class="panel empty"><span class="empty-icon">⇥</span><strong>No payout requests</strong><p>Members can submit a request once the group has a confirmed contribution.</p></div>`}</div>`;
}
function settingsPage(){return `<div class="detail-main">${header('Settings','Your account and the Avalanche Fuji connection.')}<div class="cols"><div class="panel"><h2>My Account</h2><div class="line"></div><div class="list"><div class="list-item"><span>Name</span><strong>${clip(state.user.name)}</strong></div><div class="list-item"><span>Email</span><strong>${clip(state.user.email)}</strong></div><div class="list-item"><span>Wallet</span><strong>${state.user.wallet?short(state.user.wallet):'Not connected'}</strong></div></div><div class="space"></div><button data-action="connect-wallet" class="btn primary">${state.user.wallet?'Verify wallet again':'Connect wallet'}</button><button data-action="logout" class="btn outline" style="margin-left:10px">Log out</button></div><div class="panel"><h2>Network</h2><div class="line"></div><div class="list"><div class="list-item"><span>Blockchain</span><strong>Avalanche Fuji</strong></div><div class="list-item"><span>Chain ID</span><strong>43113</strong></div><div class="list-item"><span>Contract</span><span class="tiny">${contractAddress()?short(contractAddress()):'Not deployed yet'}</span></div></div><div class="space"></div><a class="btn outline" href="https://build.avax.network/console/primary-network/faucet/" target="_blank" rel="noopener noreferrer">Get Fuji AVAX ↗</a>${state.group?`<div class="space"></div><div class="hint">Group approval rule: ${state.group.threshold} required votes. Fixed on-chain when the group is published.</div>`:''}</div></div></div>`}
function converter(prefix){
 const quoteReady=Boolean(state.rate?.available&&Number(state.rate.zar_per_avax)>0);
 return `<div class="currency-inputs">
   <div class="field currency-primary"><label for="${prefix}-zar">Amount in South African rands (R) · estimate</label><div class="currency-field"><span>R</span><input id="${prefix}-zar" type="number" min="0" step="0.01" name="zar" placeholder="0.00" data-converter="${prefix}" ${quoteReady?'':'disabled'}></div></div>
   <div class="field currency-secondary"><label for="${prefix}-avax">Equivalent AVAX · sent on Avalanche Fuji</label><div class="currency-field"><span>AVAX</span><input id="${prefix}-avax" type="number" min="0" step="any" name="avax" placeholder="0.00000000" data-converter="${prefix}"></div></div>
   <p class="tiny currency-rate-status">${rateText()}</p>
 </div>`;
}
function modalShell(title,body){return `<div class="modalback" data-dismiss="1"><div class="modal" role="dialog" aria-modal="true" aria-label="${clip(title)}"><div class="modalhead"><h2>${clip(title)}</h2><button class="x" data-action="close-modal" aria-label="Close">×</button></div>${body}</div></div>`;}
function renderModal(){if(!state.modal)return '';
 switch(state.modal){
  case'newGroup':return modalShell('Create a Stokvel',`<p class="sub" style="margin-bottom:17px">Choose a stokvel type and set binding withdrawal conditions. A creator cannot change the rules after publishing.</p>
   <form id="new-group">
   <div class="field"><label>Group name</label><input name="name" minlength="2" maxlength="64" required placeholder="e.g. Ubuntu Savings"></div>
   <div class="field"><label>What is this group for? (optional)</label><textarea name="description" maxlength="180" placeholder="Our shared savings goals"></textarea></div>
   <div class="field"><label for="stokvel-type">Type of stokvel</label><select name="stokvel_type" id="stokvel-type" required>
    <option value="1">Savings — withdraw after a chosen date</option><option value="0">Rotating — take turns receiving payouts</option>
    <option value="2">Emergency — request funds when needed</option><option value="3">Investment — funds locked until a chosen date</option></select></div>
   <div class="field"><label>Approvals required for payouts (2–20)</label><input name="threshold" type="number" min="2" max="20" required value="2"><span class="tiny">Your group needs at least this many active on-chain members to approve a withdrawal.</span></div>
   <div class="field" data-v2-date><label for="v2-first-date">Earliest withdrawal / first rotation date</label><input id="v2-first-date" name="first_payout_at_local" type="datetime-local" value="${defaultUnlockLocal()}" required><span class="tiny">Set a future local date and time. The smart contract enforces it.</span></div>
   <div class="field" data-v2-rotation hidden><label>Days between rotating payouts</label><input name="rotation_days" type="number" min="1" max="365" step="1" value="30" disabled><span class="tiny">You will choose the payout order after members join, before contributions start.</span></div>
   <div class="field"><label>Maximum payout per request (%)</label><input name="max_payout_percent" type="number" min="1" max="100" step="1" value="100" required><span class="tiny">The maximum percentage of the current group balance that a single payout can release.</span></div>
   <div class="hint">Group rules are enforced on Avalanche Fuji. All new groups use V2; existing V1 groups remain unchanged.</div>
   <button class="btn primary full" ${working()}>Create Stokvel →</button></form>`);
  case'joinGroup':return modalShell('Join a Stokvel',`<p class="sub" style="margin-bottom:20px">Paste the invitation code you received from the group creator.</p><form id="join-group"><div class="field"><label>Invitation code</label><input name="code" required minlength="6" placeholder="Paste your invitation code" autocomplete="off"></div><button class="btn primary full" ${working()}>Join group</button></form><p class="form-note">You will be a pending member until the creator activates your connected wallet on Fuji.</p>`);
  case'invite':return modalShell('Invite members',`<p class="sub" style="margin-bottom:20px">Generate a private invitation code. Share it with your intended group members.</p><form id="invite"><div class="field"><label>Number of uses</label><input name="max_uses" type="number" min="1" max="50" value="10" required></div><div class="field"><label>Valid for (days)</label><input name="days_valid" type="number" min="1" max="30" value="7" required></div><button class="btn primary full" ${working()}>Create invitation</button></form>${state.invitation?`<div class="space"></div><div class="hint">Copy this code and share it privately. It won't appear again after closing this window.</div><div class="codebox">${clip(state.invitation)}</div><button class="btn pale small" data-action="copy-invite">Copy code</button>`:''}`);
  case'contribute':return modalShell('Make a contribution',`<p class="sub" style="margin-bottom:20px">Enter a rand amount to see the equivalent AVAX for <strong>${clip(state.group.name)}</strong>.</p><form id="contribute">${converter('contribute')}<div class="warning" style="margin-bottom:20px">Confirm the AVAX transfer in your wallet. This uses Avalanche Fuji Testnet.</div><button class="btn primary full" ${working()}>Confirm AVAX contribution →</button></form>`);
  case'payout':return modalShell('Request a payout',`<form id="payout"><div class="field"><label>Pay to group member</label><select name="recipient" required>${(state.chain?.members||[]).filter(m=>!isV2()||state.group.stokvel_type!==0||m.wallet===state.chain.wallets[state.chain.rules.nextRecipientIndex]).map(m=>`<option value="${clip(m.wallet)}">${clip(m.name)} (${short(m.wallet)})</option>`).join('')}</select></div>${converter('payout')}<div class="field"><label>Reason for payout</label><input name="reason" maxlength="120" required placeholder="e.g. Group savings payout"></div>${isV2()?`<div class="hint">${payoutLockMessage()} Limit: ${state.chain?.rules?.maxPayoutBps/100}% of current balance.</div>`:''}<div class="warning" style="margin-bottom:20px">The reason and payout amount will be public on Fuji. Use no personal data. Your request counts as your first approval.</div><button class="btn primary full" ${working()}>Submit payout request</button></form>`);
  case'rotationOrder':return modalShell('Set rotating payout order',`<p class="sub">Arrange all active on-chain members. The order becomes fixed after the first contribution.</p><form id="rotation-order">${(state.chain?.wallets||[]).map((w,i)=>`<div class="field"><label>Position ${i+1}</label><select name="position_${i}" required>${state.chain.wallets.map(x=>`<option value="${clip(x)}" ${x===w?'selected':''}>${clip(nameFor(x))} (${short(x)})</option>`).join('')}</select></div>`).join('')}<button class="btn primary full" ${working()}>Confirm payout order on Fuji</button></form>`);
  default:return '';
 }
}
function render(){root.innerHTML=state.user?appShell():authUI();}
function showModal(name){
 if((name==='newGroup'||name==='joinGroup')&&!state.user?.wallet){toast('Connect and verify your Fuji wallet first.',true);return;}
 if(name==='payout'&&!canRequest()){toast(payoutLockMessage(),true);return;}
 state.invitation='';state.modal=name;render();
}
async function ensureWallet(){
 const w=await wallet();
 if(state.user.wallet && w.address!==state.user.wallet.toLowerCase())throw new Error('Switch your wallet to '+short(state.user.wallet)+'; one wallet per account.');
 const challenge=await api('/api/wallet/challenge',{method:'POST',body:{wallet:w.address}});
 const signature=await window.avalanche.request({
  method: 'personal_sign',
  params: [
    '0x' + Array.from(
      new TextEncoder().encode(challenge.message),
      b => b.toString(16).padStart(2, '0')
    ).join(''),
    (await window.avalanche.request({method:'eth_accounts'}))[0]
  ]
});
 const verified=await api('/api/wallet/verify',{method:'POST',body:{wallet:w.address,signature}});
 state.user=verified.user;state.currentWallet=w.address;
 toast('Wallet verified on your account ✓');render();
}
async function txAction(type,id){
 if(!state.group||!memberActive()) throw new Error('You must be an active on-chain group member');
 const {contract,ethers}=await signedContract(contractAddress(),state.user.wallet,state.group.contract_version);
 let task;
 if(type==='approve')task=contract.approvePayout(state.group.chain_key,Number(id));
 else if(type==='release')task=contract.executePayout(state.group.chain_key,Number(id));
 else throw new Error('Unknown transaction type');
 toast('Please confirm in your wallet. Waiting for Fuji confirmation…');
 const receipt=await walletTx(task);
 toast('Confirmed on Avalanche Fuji ✓');await loadGroup();toast('Blockchain transaction: '+short(receipt.hash));
}
async function onAction(action,id){
 if(state.working)return;
 try{
  if(action==='auth-register'){state.authTab='register';return render();}
  if(action==='auth-login'){state.authTab='login';return render();}
  if(action==='close-modal'){state.modal=null;return render();}
  if(action==='create-group')return showModal('newGroup');
  if(action==='join-group')return showModal('joinGroup');
  if(action==='invite')return showModal('invite');
  if(action==='rotation-order'){if(!owner()||!isV2()||state.group.stokvel_type!==0)throw new Error('Only rotating group creators can set the order');if(!state.chain||state.chain.contributionCount>0||state.chain.rules?.rotationStarted)throw new Error('Rotation order is locked');return showModal('rotationOrder');}
  if(action==='contribute')return showModal('contribute');
  if(action==='payout')return showModal('payout');
  if(action==='copy-invite'){await navigator.clipboard.writeText(state.invitation);toast('Invitation code copied');return;}
  if(action==='logout'){await api('/api/auth/logout',{method:'POST'});Object.assign(state,{user:null,csrf:null,groups:[],group:null,chain:null,page:'dashboard',modal:null});render();return;}
  if(action==='open-group'){state.page='dashboard';return switchGroup(Number(id));}
  if(action==='connect-wallet'){
    state.working=true;await ensureWallet();return;
  }
  if(action==='refresh'){if(state.group)await loadGroup();else await refreshGroups();return;}
  if(action==='publish'){
    if(!contractAddress())throw new Error(isV2()?'Deploy and configure V2 on Fuji before publishing this group.':'Fuji smart contract has not been deployed.');
    if(!owner())throw new Error('Only the creator can publish this group');
    state.working=true;
    const {contract}=await signedContract(contractAddress(),state.user.wallet,state.group.contract_version);
    toast('Sign group creation with your wallet. Waiting for Fuji…');
    const receipt=await walletTx(isV2()
      ?contract.createGroup(state.group.chain_key,state.group.threshold,state.group.stokvel_type,
         state.group.first_payout_at,state.group.rotation_interval,state.group.max_payout_bps)
      :contract.createGroup(state.group.chain_key,state.group.threshold));
    await api(`/api/groups/${state.group.id}/publish`,{method:'POST',body:{tx_hash:receipt.hash}});
    toast('Stokvel published and independently verified on Fuji ✓');await refreshGroups();return;
  }
  if(action==='activate'){
    if(!owner())throw new Error('Only the creator can activate members');
    const member=state.group.members.find(m=>m.id===Number(id));
    if(!member||!member.wallet)throw new Error('Member wallet is not linked');
    state.working=true;
    const {contract}=await signedContract(contractAddress(),state.user.wallet,state.group.contract_version);
    toast('Confirm member activation in wallet…');
    const receipt=await walletTx(contract.addMember(state.group.chain_key,member.wallet));
    await api(`/api/groups/${state.group.id}/members/${id}/activate`,{method:'POST',body:{tx_hash:receipt.hash}});
    toast('Member active on Fuji ✓');await loadGroup();return;
  }
  if(action==='approve'||action==='release'){state.working=true;await txAction(action,id);return;}
 }catch(e){toast(e.message||String(e),true);}
 finally{state.working=false;}
}
async function onForm(form){if(state.working)return;state.working=true;let action=form.id;
 const data=Object.fromEntries(new FormData(form));
 try{
  if(action==='auth-form'){
    const isReg=state.authTab==='register';
    const result=await api(isReg?'/api/auth/register':'/api/auth/login',{method:'POST',body:isReg?{name:data.name,email:data.email,password:data.password}:{email:data.email,password:data.password}});
    state.user=result.user;state.csrf=result.csrf;state.page='dashboard';state.config=await api('/api/config');await refreshGroups();toast('Welcome to Stokvel Vault!');
  }
  if(action==='new-group'){
    const type=Number(data.stokvel_type);
    const firstAt=type===2?0:Math.floor(new Date(data.first_payout_at_local||'').getTime()/1000);
    if(type!==2&&(!Number.isSafeInteger(firstAt)||firstAt<=Date.now()/1000+60))throw new Error('Please select a future payout / unlock date');
    const interval=type===0?Number(data.rotation_days)*86400:0;
    const cap=Number(data.max_payout_percent)*100;
    const result=await api('/api/groups',{method:'POST',body:{name:data.name,description:data.description,
      threshold:Number(data.threshold),stokvel_type:type,first_payout_at:firstAt,
      rotation_interval:interval,max_payout_bps:cap}});
    state.modal=null;await refreshGroups();state.group=state.groups.find(g=>g.id===result.id);state.page='dashboard';await loadGroup();toast('Group created. Publish it on Fuji when the contract is deployed.');
  }
  if(action==='rotation-order'){
    if(!owner()||!state.chain||state.chain.contributionCount!==0)throw new Error('Rotation order can only be set before contributions begin');
    const order=state.chain.wallets.map((_,i)=>data[`position_${i}`]);
    if(order.some(x=>!x)||new Set(order).size!==order.length||order.length!==state.chain.wallets.length)
      throw new Error('Choose every active member exactly once');
    const {contract}=await signedContract(contractAddress(),state.user.wallet,state.group.contract_version);
    toast('Confirm payout order in Core Wallet…');
    await walletTx(contract.setRotationOrder(state.group.chain_key,order));
    state.modal=null;toast('Rotating payout order recorded on Fuji ✓');await loadGroup();
  }
  if(action==='join-group'){
    const result=await api('/api/invitations/join',{method:'POST',body:{code:data.code}});
    state.modal=null;await refreshGroups();state.group=state.groups.find(g=>g.id===result.group_id);state.page='dashboard';await loadGroup();toast('Joined group. Awaiting on-chain activation by the creator.');
  }
  if(action==='invite'){
    const result=await api(`/api/groups/${state.group.id}/invitations`,{method:'POST',body:{max_uses:Number(data.max_uses),days_valid:Number(data.days_valid)}});
    state.invitation=result.code;toast('Private invitation created');
  }
  if(action==='contribute'){
    if(!memberActive())throw new Error('You are not yet an active member');
    const {contract,ethers}=await signedContract(contractAddress(),state.user.wallet,state.group.contract_version);
    const amount=String(data.avax||'').trim();
    if(!/^\d+(\.\d{1,18})?$/.test(amount))throw new Error('Enter a valid AVAX amount with up to 18 decimal places');
    const wei=ethers.parseEther(amount);
    if(wei<=0n)throw new Error('Amount must be greater than zero');
    toast('Confirm contribution in your wallet…');
    const receipt=await walletTx(contract.contribute(state.group.chain_key,{value:wei}));
    state.modal=null;toast('Contribution confirmed on Avalanche Fuji ✓');await loadGroup();
  }
  if(action==='payout'){
    if(!memberActive())throw new Error('You are not yet an active member');
    const {contract,ethers}=await signedContract(contractAddress(),state.user.wallet,state.group.contract_version);
    const amount=String(data.avax||'').trim();
    if(!/^\d+(\.\d{1,18})?$/.test(amount))throw new Error('Enter a valid AVAX amount');
    const wei=ethers.parseEther(amount);
    if(wei<=0n||wei>state.chain.balance)throw new Error('Payout amount exceeds available on-chain group balance');
    if(isV2()){
      if(!canRequest())throw new Error(payoutLockMessage());
      const maxWei=state.chain.balance*BigInt(state.chain.rules.maxPayoutBps)/10000n;
      if(wei>maxWei)throw new Error('Requested payout exceeds the group maximum payout percentage');
    }
    if(!data.reason?.trim())throw new Error('Please enter a reason');
    toast('Confirm payout request in your wallet…');
    await walletTx(contract.requestPayout(state.group.chain_key,data.recipient,wei,data.reason.trim()));
    state.modal=null;toast('Payout request confirmed on Fuji ✓');await loadGroup();
  }
 }catch(e){toast(e.message||String(e),true);}
 finally{state.working=false;render();}
}
root.addEventListener('click',event=>{
 const clicked=event.target.closest('[data-action], [data-page], [data-dismiss]');if(!clicked)return;
 if(clicked.dataset.page){nav(clicked.dataset.page);return;}
 if(clicked.dataset.action){onAction(clicked.dataset.action,clicked.dataset.id);return;}
 if(clicked.dataset.dismiss&&event.target===clicked){state.modal=null;render();}
});
root.addEventListener('submit',event=>{const form=event.target.closest('form');if(!form)return;event.preventDefault();onForm(form);});
function syncV2GroupForm(){
 const select=document.querySelector('#stokvel-type');if(!select)return;
 const type=Number(select.value),date=document.querySelector('[data-v2-date]'),rotation=document.querySelector('[data-v2-rotation]');
 if(date){date.hidden=type===2;date.querySelector('input').disabled=type===2;date.querySelector('input').required=type!==2;}
 if(rotation){rotation.hidden=type!==0;rotation.querySelector('input').disabled=type!==0;rotation.querySelector('input').required=type===0;}
}
root.addEventListener('change',event=>{
 if(event.target.id==='group-select')switchGroup(Number(event.target.value));
 if(event.target.id==='stokvel-type')syncV2GroupForm();
});
root.addEventListener('input',event=>{
 const el=event.target;
 if(!el.dataset.converter)return;
 const prefix=el.dataset.converter;
 const rate=state.rate?.zar_per_avax;
 if(!state.rate?.available||!rate)return;
 const zar=document.querySelector(`#${prefix}-zar`),av=document.querySelector(`#${prefix}-avax`);
 if(!zar||!av)return;
 const value=Number(el.value);
 if(el===zar){av.value=el.value&&Number.isFinite(value)?String(Math.max(0,value/rate).toFixed(12)):'';}
 if(el===av){zar.value=el.value&&Number.isFinite(value)?String(Math.max(0,value*rate).toFixed(2)):'';}
});
if(window.ethereum?.on){window.ethereum.on('accountsChanged',()=>{state.currentWallet=null;toast('Wallet account changed. Verify the linked account before signing new transactions.');});window.ethereum.on('chainChanged',()=>{toast('Network changed. Avalanche Fuji will be required for transactions.');});}
boot();
async function refreshRate(){
 try{state.rate=await api('/api/rate');}catch{state.rate={available:false};}
 if(!state.modal){if(state.user)render();}
 else {
   const available=Boolean(state.rate?.available&&Number(state.rate.zar_per_avax)>0);
   root.querySelectorAll('input[name="zar"][data-converter]').forEach(el=>{el.disabled=!available;});
   root.querySelectorAll('.currency-rate-status').forEach(el=>{el.textContent=rateText();});
 }
}
refreshRate();
setInterval(refreshRate,5*60*1000);
