'use strict';
const $ = id=>document.getElementById(id);
const page=$('page'), layer=$('layer');
const esc = s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths={
  chat:'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H9l-5 3v-4a3 3 0 0 1-1-2V7a3 3 0 0 1 3-3ZM8 9h8m-8 4h5',
  send:'M12 20V4m-7 7 7-7 7 7',
  scan:'M8 3H4a1 1 0 0 0-1 1v4m13-5h4q1 0 1 1v4M3 16v4q0 1 1 1h4m8 0h4q1 0 1-1v-4M3 12h18M7 8h4m2 8h4',
  pc:'M3 4h18v13H3zM8 21h8m-4-4v4',
  add:'M12 4v16M4 12h16',close:'M6 6l12 12M18 6 6 18',down:'m6 9 6 6 6-6',
  more:'m9 5 7 7-7 7',go:'M4 12h16m-7-7 7 7-7 7',
  team:'M15 20v-1a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v1M8.5 4a3.5 3.5 0 1 1 0 7 3.5 3.5 0 1 1 0-7ZM16 4a3.5 3.5 0 0 1 0 7m2 3a5 5 0 0 1 4 5v1',
  check:'m4 12 5 5L20 6',refresh:'M20 10a8 8 0 1 0-1.6 7M20 4v6h-6',doc:'M6 3h12v18H6zM9 9h6m-6 4h6m-6 4h4',
  terminal:'m5 6 6 6-6 6m9-1h6',star:'M12 3v18M3 12h18M5.5 5.5l13 13M5.5 18.5l13-13M8.6 3.7l6.8 16.6M3.7 8.6l16.6 6.8M3.7 15.4l16.6-6.8M8.6 20.3l6.8-16.6',
  gem:'M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z',code:'M3 6h18v12H3zM15 9v6',
  info:'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18ZM12 11v5m0-9v.2',
  trash:'M4 6h16m-11 0V3h6v3m3 0-1 15H7L6 6m4 4v7m4-7v7',
  time:'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18ZM12 7v5l4 2'
};
function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}
const brand=`<span class="brand"><svg viewBox="0 0 36 36"><rect width="36" height="36" rx="11" fill="#162944"/><g stroke="#91efd1" stroke-width="2" stroke-linejoin="round"><rect x="8" y="10" width="15" height="17" rx="3" transform="rotate(-12 8 10)" fill="#162944"/><rect x="13" y="11" width="14" height="16" rx="3" fill="#91efd1"/></g><path d="M17 16h6m-6 4h4" stroke="#162944" stroke-width="2" stroke-linecap="round"/></svg>伙伴台</span>`;
const stages={
  idle:['空闲','green'],busy:['忙碌','blue'],offline:['离线','red'],unknown:['未知','gray'],
  unconfigured:['未配置','muted'],unavailable:['不可用','amber'],running:['进行中','blue'],
  draft:['待派活','gray'],queued:['排队','gray'],pending:['排队','gray'],stopping:['叫停中','amber'],
  delivered:['待验收','amber'],accepted:['已通过','green'],
  stopped:['已停止','gray'],failed:['失败','red'],done:['完成','green']
};
const status = key=>{
  const [text,c]=stages[key]||stages.unknown;
  return `<span class="state ${c}"><i class="dot"></i>${text}</span>`;
};
function partnerKind(p) {
  const kind=p.id.split(/[./]/).pop();
  return kind==='gemini'?'gemini-cli':kind;
}
function mark(p,chosen=false) {
  const kind=partnerKind(p);
  const symbol=({'codex':'terminal','claude-code':'star','gemini-cli':'gem','opencode':'code'})[kind];
  return `<span class="mark ${chosen?'chosen':symbol?esc(kind):''}">${chosen?icon('check'):symbol?icon(symbol):esc(Array.from(p.label)[0]||'P')}</span>`;
}
function btn(act, text, cls='plain',key='',aria='') {
  return `<button type="button" class="${cls}" data-do="${act}" data-key="${esc(key)}" ${aria?'aria-label="'+esc(aria)+'"':''}>${text}</button>`;
}
function field(name,label,placeholder='',type='text',value='') {
  return `<label for="${name}">${label}</label><input id="${name}" type="${type}" spellcheck="false" autocapitalize="none" autocomplete="off" placeholder="${esc(placeholder)}" value="${esc(value)}">`;
}
const val=id=>$(id)?$(id).value.trim():'';
let seq=0;
const waits=new Map();
function native(op,params={}) {
  return new Promise((resolve,reject)=>{
    const id=++seq;
    const timeout=op==='scan'?null:setTimeout(()=>{
      waits.delete(id);
      reject(new Error('未收到电脑回执，请查看最新进度后重试'));
    },30000);
    waits.set(id,{resolve,reject,timeout});
    try { window.Deck.send(JSON.stringify({...params,id,op})); }
    catch(error) {
      clearTimeout(timeout);
      waits.delete(id);
      reject(error);
    }
  });
}
window.deckReply=(id,reply)=>{
  const p=waits.get(id);
  if(!p) return;
  waits.delete(id);
  clearTimeout(p.timeout);
  if(reply.ok) p.resolve(reply.data);
  else p.reject(Object.assign(new Error(reply.error||'连接失败'),{status:reply.status}));
};
let hosts=[],current=null,epoch=0,request=0,loading=false;
let state=null,seen=0,error='',dialog='',focusId='',selected=new Set(),draft='',jobs=new Map(),all=false,toastTimer;
let sending=false;
let wall=false, machine='', posting=null, drafts=new Map(), follow=true;
const pendingChat=new Map();
function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent=message;
  $('toast').hidden=false;
  toastTimer=setTimeout(()=>$('toast').hidden=true,3100);
}
function age(t) {
  if (!t || !Number.isFinite(t)) return '未知';
  const n=Math.max(0,Math.round((Date.now()-t)/1000));
  return n<60?n+' 秒前':n<3600?Math.floor(n/60)+' 分钟前':n<86400?Math.floor(n/3600)+' 小时前':Math.floor(n/86400)+' 天前';
}
function clock(t) {
  const d=new Date(t);
  return !t||!Number.isFinite(+d)?'—':d.toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
}
function hide() {
  dialog='';focusId='';layer.hidden=true;layer.innerHTML='';
  document.body.style.overflow='';
}
function sheet(key,title,body,foot='',id='') {
  dialog=key; focusId=id;
  layer.innerHTML=`<section class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sheetHead between"><h2>${esc(title)}</h2>${btn('close',icon('close'),'icon','','关闭')}</div><div class="body" id="sheetBody">${body}</div><div class="foot" id="foot">${foot}</div></section>`;
  layer.hidden=false;
  document.body.style.overflow='hidden';
}
function pairPage() {
  epoch++; hide(); loading=false; state=null; seen=0;
  page.innerHTML=`<div class="pair">
    <div class="between">${brand}${current?btn('back','返回'):btn('help','怎么连？')}</div>
    <div class="welcome">
      <img src="pair.svg" alt="">
      <h1>连接你的电脑</h1>
      <p>同一可信 Wi-Fi 或 Tailscale</p>
      ${btn('scan',icon('scan')+'扫码配对','primary full')}
      <div class="or">或</div>
      <form id="paste" class="paste" autocomplete="off">
        <input id="uri" type="password" aria-label="配对串" placeholder="粘贴配对串" autocapitalize="none" autocomplete="off" spellcheck="false">
        <button type="submit">连接</button>
      </form>
      <div id="pairNote" class="pairNote" role="alert"></div>
      ${btn('manual','手动输入','plain full')}
    </div>
    ${btn('help',icon('terminal')+'电脑端启动方法','how full')}
  </div>`;
}
function manual() {
  sheet('manual','手动配对',`<form id="manualForm" autocomplete="off">
    <div class="flex"><div class="grow">${field('address','电脑地址','你的电脑 IP')}</div>
    <div style="width:84px">${field('port','端口','3088','tel','3088')}</div></div>
    ${field('secret','配对令牌','配对串中 token 的完整值','password')}
    ${field('nickname','电脑名称','选填')}
    <p>6 位码仅供核对。</p><button class="primary full mt">连接</button>
    <div id="manualNote" class="pairNote"></div></form>`);
}
async function pair(op,params) {
  if (sending) return;
  sending=true;
  const note=$('manualNote')||$('pairNote');
  if(note) note.textContent='连接中…';
  try {
    const info=await native(op,params);
    activate(info); toast('已连接');
  } catch(e) {
    if(note&&note.isConnected) note.textContent=e.message;
    else toast(e.message);
  } finally {sending=false;}
}
function activate(info) {
  hosts=info.hosts;
  current=hosts.find(h=>h.id===info.active)||null;
  epoch++; loading=false; state=null; seen=0; error=''; selected.clear(); all=false; draft='';jobs.clear();hide();
  wall=false; machine=''; posting=null; drafts.clear(); follow=true;
  if (!current) return pairPage();
  page.innerHTML=`<div class="page talking" id="home"><div class="top between">${brand}
    ${btn('hosts',icon('pc')+'<span class="ellipsis">'+esc(current.name)+'</span>'+icon('down'),'computer')}</div>
    <div class="tabs between">
      <nav class="switch" aria-label="工作台">
        ${btn('talk',icon('chat')+'对话','tab')}
        ${btn('wall',icon('team')+'伙伴墙<i id="activity" hidden></i>','tab')}
      </nav>
      <div class="fresh" id="fresh"></div>
    </div>
    <section id="conversation">
      <div id="thread" role="log" aria-label="对话" aria-live="polite"></div>
      <div class="chat-tools">
        ${btn('machines','','target','','执行机器')}
        ${btn('ask','谁有空','chip','谁有空')}
        ${btn('ask','查进度','chip','查进度')}
      </div>
      <div id="chatPartners" hidden></div>
      <form class="composer" id="chatForm">
        ${btn('chat-team',icon('team'),'selected','','组队')}
        <input id="message" placeholder="发消息…" aria-label="消息" autocomplete="off" maxlength="4000" enterkeyhint="send">
        <button class="primary" id="send" aria-label="发送">${icon('send')}</button>
      </form>
    </section>
    <section id="wall" hidden>
    <div class="header between"><h2>伙伴 <span class="count" id="count"></span></h2>
      <div class="tools">${btn('probe',icon('refresh'),'icon','','探测伙伴')}${btn('add',icon('add'),'icon','','添加')}</div></div>
    <div id="partners"></div>
    <div class="header between"><h2>任务 <span class="count" id="teamCount"></span></h2>
      ${btn('all','全部')}</div><div id="tasks"></div>
    <div class="dock"><form class="composer" id="compose">
      ${btn('selection',icon('team')+'<span id="picks"></span>','selected','','已选伙伴')}
      <input id="goal" placeholder="一句话派活…" aria-label="任务目标" autocomplete="off" maxlength="4000" enterkeyhint="go">
      <button class="primary" aria-label="组队">${icon('go')}</button>
    </form></div></section></div>`;
  $('message').addEventListener('input',chatPartners);
  $('thread').addEventListener('scroll',()=>{
    const el=$('thread');
    if(el&&!wall) follow=el.scrollHeight-el.scrollTop-el.clientHeight<42;
  });
  if ('ResizeObserver' in window) {
    const thread=$('thread');
    const observer=new ResizeObserver(()=>{
      if(!thread.isConnected) return observer.disconnect();
      if(!wall&&follow) thread.scrollTop=thread.scrollHeight;
    });
    observer.observe(thread);
  }
  window.scrollTo(0,0); paint(); poll();
}
function api(path,method='GET',body={}) {
  if(!current) return Promise.reject(new Error('请先配对'));
  return native('api',{hostId:current.id,path:'/api/'+path,method,body});
}
async function poll(force=false) {
  if(!current||!$('partners')||posting||(loading&&!force)||document.hidden) return;
  const turn=++request, on=epoch;
  loading=true;
  try {
    const s=await api('state');
    if(on!==epoch||turn!==request) return;
    if(!s.generated_at||!Array.isArray(s.teams)||!Array.isArray(s.partners)) throw Error();
    if(!state||state.generated_at!==s.generated_at) seen=Date.now();
    state=s;error='';
  } catch(e) {
    if(on!==epoch||turn!==request) return;
    error=e.status===401?'配对已失效':'连不上电脑';
  } finally {
    if(on===epoch&&turn===request){loading=false;paint();}
  }
}
const old=()=>!!error || (seen>0 && Date.now()-seen>8000);
const who=id=>state?.partners.find(p=>p.id===id);
const team=id=>state?.teams.find(t=>t.id===id);
function fresh() {
  if(!$('fresh')) return;
  const stale=old();
  const text=stale?(error||'更新延迟')+(seen?' · 上次成功 '+age(seen):' · 未收到数据'):
    (seen?'已连接 · '+age(seen):'连接中…');
  $('fresh').className='fresh'+(stale?' warn':'');
  $('fresh').innerHTML=`<i class="dot ${stale?'red':seen?'green':'muted'}"></i>${text}${state?.warning?' · '+esc(state.warning):''}`;
}
function partners() {
  const grouped=new Map();
  for(const p of state?.partners||[]) {
    const group=p.machine_id||p.machine;
    if(!grouped.has(group)) grouped.set(group,[]);
    grouped.get(group).push(p);
  }
  return Array.from(grouped.values()).map(ps=>{
    const label=grouped.size>1?`<div class="machine">${icon('pc')}${esc(ps[0].machine)}</div>`:'';
    ps.sort((p,q)=>Number(q.can_dispatch)-Number(p.can_dispatch));
    return label+'<div class="list">'+ps.map(p=>{
      const yes=selected.has(p.id);
      return `<div class="row ${yes?'chosen':''}"><button type="button" data-do="pick" data-key="${esc(p.id)}" class="row-main" aria-pressed="${yes}">${mark(p,yes)}<span class="name ellipsis">${esc(p.label)}</span>${status(old()?'unknown':p.status)}</button>${btn('info',icon('info'),'row-info',p.id,p.label+' 详情')}</div>`;
    }).join('')+'</div>';
  }).join('') || '<div class="empty">'+(error?'请检查电脑连接':state?'还没有伙伴':'读取中…')+'</div>';
}
function cards() {
  const list=state?.teams||[];
  const sorted=[...list].sort((a,b)=>priority(a)-priority(b));
  function priority(team){return ({running:1,delivered:2,failed:3,draft:4})[team.status]||5;}
  if(!sorted.length) return `<div class="empty">${icon('doc')}${old()?'暂无数据':'还没有任务'}</div>`;
  return '<div class="list">'+sorted.slice(0,all?sorted.length:4).map(t=>{
    const done=t.branches.filter(b=>b.status==='done').length;
    const count=t.branches.length;
    const color=old()?'muted':(stages[t.status]||stages.unknown)[1];
    return `<button class="task" type="button" data-do="detail" data-key="${esc(t.id)}">
      <span class="between"><span class="title ellipsis">${esc(t.title)}</span><span class="amount">${done}/${count}</span>
      ${old()?'<span class="state gray">上次 · '+esc(stages[t.status]?.[0]||'未知')+'</span>':status(t.status)}</span>
      <div class="track ${color}"><span style="width:${count?done/count*100:0}%"></span></div></button>`;
  }).join('')+'</div>';
}
function replace(el,html) {
  if(el && el._prev!==html){el.innerHTML=html;el._prev=html;}
}
function showWall(value) {
  if(value===wall) return;
  wall=value;
  window.scrollTo(0,0);
  paint();
}
function chatRoute(id) {
  return state?.chat?.backends?.[id] || state?.chat;
}
function machineSheet() {
  const list=[{id:'',name:current.name+' · 本机'},...(state?.machines||[])];
  const rows=list.map(m=>{
    const route=chatRoute(m.id);
    const hint=route?.available===false?(route.reason||'对话未配置'):route?.backend;
    return btn('target',icon(m.id?'terminal':'pc')+'<span class="grow wrap">'+esc(m.name)+
      (hint?'<br><small>'+esc(hint)+'</small>':'')+'</span>'+(m.id===machine?icon('check'):''),'line',m.id);
  });
  sheet('machines','执行机器','<div class="list">'+rows.join('')+'</div>'+btn('remote',icon('add')+'添加 SSH 电脑','secondary full mt'));
}
function pickMachine(id) {
  hide();
  if(id===machine) return;
  drafts.set(machine,$('message').value);
  machine=id;
  $('message').value=drafts.get(machine)||'';
  follow=true;
  renderChat();
}
const teamPrefix='/组队 ';
function teamPrompt(id='') {
  const input=$('message');
  const rest=input.value.slice(teamPrefix.length);
  if(!id){
    input.value=input.value.startsWith(teamPrefix)?rest.slice(rest.indexOf(' ')+1):teamPrefix+' '+input.value;
  }else{
    const parts=rest.split(' ');
    const ids=parts.shift().split(/[,，]/).filter(Boolean);
    const next=ids.includes(id)?ids.filter(x=>x!==id):[...ids,id];
    input.value=teamPrefix+next.join(',')+' '+parts.join(' ');
  }
  chatPartners();
  input.focus();
  input.setSelectionRange(input.value.length,input.value.length);
}
function chatPartners() {
  const strip=$('chatPartners'), input=$('message');
  const choosing=input.value.startsWith(teamPrefix);
  strip.hidden=!choosing;
  input.placeholder=choosing?'选择伙伴，写下任务':'发消息…';
  if(!choosing)return;
  const ids=input.value.slice(teamPrefix.length).split(' ')[0].split(/[,，]/);
  const pool=(state?.partners||[]).filter(p=>p.can_dispatch&&(p.machine_id||'')===machine);
  replace(strip,pool.map(p=>btn('mention',esc(p.label),ids.includes(p.id)?'chip picked':'chip',p.id)).join('')||
    '<small>这台电脑暂无可派伙伴</small>');
}
function renderChat() {
  const chat=state?.chat, legacy=state&&!chat;
  if(legacy) wall=true;
  page.querySelector('.switch').hidden=!!legacy;
  page.querySelector('[data-do="wall"]').setAttribute('aria-pressed',String(wall));
  page.querySelector('[data-do="talk"]').setAttribute('aria-pressed',String(!wall));
  $('home').classList.toggle('talking',!wall);
  $('activity').hidden=old()||!state?.teams.some(t=>t.status==='delivered'||t.status==='running');
  $('wall').hidden=!wall;
  $('conversation').hidden=wall;
  if(wall) return;
  const target=machine?(state?.machines||[]).find(m=>m.id===machine):{name:'本机'};
  const route=chatRoute(machine), backend=route?.backend||'';
  const blocked=!!posting||!chat||old()||!target;
  const targetButton=page.querySelector('[data-do="machines"]');
  replace(targetButton,icon('pc')+'<span class="ellipsis">'+esc(target?.name||'重新选机')+'</span>'+icon('down'));
  for(const el of page.querySelectorAll('#send,[data-do="ask"]')) el.disabled=blocked;
  chatPartners();
  const history=(chat?.messages||[]).filter(m=>(m.machine_id||'')===machine);
  if(posting?.machine_id===machine) history.push({role:'user',status:'sending'});
  let html=history.map(m=>{
    const mine=m.role==='user', failed=m.status==='failed';
    const wait=m.status==='running'&&!mine&&!m.text;
    const caption=failed?'失败':m.status==='sending'?'发送中…':mine?'':m.backend||backend;
    return `<div class="turn ${mine?'mine':'theirs'}${failed?' failed':''}">
      ${caption?'<small>'+esc(caption)+'</small>':''}
      ${m.status==='sending'?'':`<div class="bubble wrap" title="${esc(clock(m.at))}">${wait?'<span class="thinking" aria-label="正在回复"><i></i><i></i><i></i></span>':esc(m.text||'暂无回复')}</div>`}</div>`;
  }).join('');
  if(!html) {
    const title=!state?(error||'连接中…'):old()?'连接已中断':'今天想做什么？';
    const subtitle=route?.available===false?'聊天不可用 · 可查进度':backend;
    html=`<div class="start">${icon('chat')}<h1>${esc(title)}</h1>
      ${subtitle?'<small>'+esc(subtitle)+'</small>':''}</div>`;
  }
  const thread=$('thread');
  if(thread._prev!==html) {
    replace(thread,html);
    if(follow) thread.scrollTop=thread.scrollHeight;
  }
}
async function sendMessage(quick) {
  const input=$('message'), text=quick||input.value;
  if(!text.trim()) return input.focus();
  if(posting||!state?.chat||old())return;
  if(machine&&!state.machines?.some(m=>m.id===machine)) return machineSheet();
  const on=epoch, key=JSON.stringify([current.id,machine,text]);
  let client_request_id=pendingChat.get(key);
  if(!client_request_id) {
    client_request_id=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
    pendingChat.set(key,client_request_id);
  }
  const body={text,machine_id:machine,client_request_id};
  posting=body;
  ++request; // Invalidate a state request started before this turn.
  loading=false;
  follow=true;
  renderChat();
  try {
    const result=await api('chat','POST',body);
    if(!result.chat) throw new Error('未收到电脑回执，请查看最新进度后重试');
    pendingChat.delete(key);
    if(on===epoch) {
      state.chat=result.chat;
      if(!quick && machine===body.machine_id && input.value===text) input.value='';
      if(!quick && drafts.get(body.machine_id)===text) drafts.delete(body.machine_id);
    }
  }catch(e){
    if(on!==epoch)return;
    toast(e.message);
  }finally{
    if(on===epoch) { posting=null; renderChat(); poll(true); }
  }
}
function paint() {
  if(!$('partners')) return;
  fresh();
  renderChat();
  $('count').textContent=state?.partners.length||'';
  $('teamCount').textContent=state?.teams.length||'';
  $('picks').textContent=selected.size||'';
  const more=page.querySelector('[data-do="all"]');
  more.hidden=(state?.teams.length||0)<=4;
  more.textContent=all?'收起':'全部';
  replace($('partners'),partners());
  replace($('tasks'),cards());
  if(dialog==='detail') updateDetail();
  if(dialog==='info') updateInfo();
}


function updateInfo() {
  const p=who(focusId);
  if(!p) return hide();
  const body=`<div class="flex">${status(old()?'unknown':p.status)}<span class="meta">${esc(p.machine)} · ${clock(p.checked_at)}</span></div>
  <p class="mt">${old()?'连接中断，上次记录：':''}${esc(p.reason)}</p>`;
  replace($('sheetBody'),body);
  const dispatchable=p.can_dispatch&&!old();
  replace($('foot'),dispatchable?btn('choose',selected.has(p.id)?'移出团队':'加入团队','primary full',p.id):btn('probe','重新探测','secondary full'));
}
function tasksDetail(t) {
  const done=t.branches.filter(b=>b.status==='done').length;
  return (old()?'<div class="warning">上次记录 · '+age(seen)+'</div>':'')+
    `<div class="between">${status(t.status)}<small>${done}/${t.branches.length} · ${clock(t.created_at)}</small></div>
    <h2 class="mt wrap">${esc(t.title)}</h2>`+
    t.branches.map((b,i)=>`<article class="branch">
      <div class="between"><h3 class="ellipsis">${esc(b.label)}</h3>${status(b.status)}</div>
      <small>${esc(b.machine)} · ${b.ended_at?'结束 '+clock(b.ended_at):b.started_at?'开始 '+clock(b.started_at):'待执行'}</small>
      ${b.task&&b.task!==t.title?'<p class="wrap">'+esc(b.task)+'</p>':''}
      ${b.output_tail?'<pre id="out'+i+'">'+esc(b.output_tail.trimEnd())+'</pre>':''}
      ${b.stop_note?'<p class="note">'+esc(b.stop_note)+'</p>':''}
    </article>`).join('')+
    (t.appends?.length?'<h3 class="mt">追加记录</h3>'+t.appends.map(a=>'<p class="wrap">'+esc(a)+'</p>').join(''):'');
}
function updateDetail() {
  const t=team(focusId);
  if(!t) return hide();
  const body=$('sheetBody');
  const scroll=body.scrollTop, output=[...body.querySelectorAll('pre')].map(el=>[el.id,el.scrollTop,el.scrollHeight-el.clientHeight-el.scrollTop<6]);
  const html=tasksDetail(t);
  if(body._prev!==html) {
    replace(body,html);
    body.querySelectorAll('pre').forEach(el=>{
      const prior=output.find(o=>o[0]===el.id);
      el.scrollTop=prior&&!prior[2]?prior[1]:el.scrollHeight;
    });
    body.scrollTop=scroll;
  }
  const actions=[];
  if(old()) actions.push(btn('refresh','重新连接','secondary'));
  else {
    if(['running','delivered'].includes(t.status)) actions.push(btn('append','追加','secondary',t.id));
    if(t.status==='running') actions.push(btn('stop','叫停','danger',t.id));
    if(t.status==='delivered') actions.push(btn('accept',icon('check')+'通过','primary',t.id));
    if(['accepted','stopped','failed'].includes(t.status)) actions.push(btn('again','用这组再派','secondary',t.id));
  }
  replace($('foot'),'<div class="actions">'+actions.join('')+'</div>');
}
function detail(id) {
  sheet('detail','任务详情','','',id); updateDetail();
}
function hostsSheet() {
  const list=hosts.map(h=>`<div class="row"><button class="row-main" data-do="switch" data-key="${esc(h.id)}">${icon('pc')}<span class="grow ellipsis">${esc(h.name)}<br><small>${esc(h.host)}:${h.port}${h.code?' · '+esc(h.code):''}</small></span>${current?.id===h.id?icon('check'):''}</button>${btn('forget',icon('trash'),'row-info',h.id,'移除连接')}</div>`).join('');
  const remote=(state?.machines||[]).map(m=>`<div class="row"><div class="row-main">${icon('terminal')}<span class="grow ellipsis">${esc(m.name)}<br><small>${esc(m.ssh_target)}</small></span></div>${btn('drop',icon('trash'),'row-info',m.id,'移除 SSH 电脑')}</div>`).join('');
  sheet('hosts','我的电脑','<div class="list">'+list+'</div>'+btn('pair',icon('add')+'连接电脑','secondary full mt')+
    (current?`<hr><div class="between"><h3>${esc(current.name)} · SSH</h3>${btn('remote',icon('add'),'icon','','登记 SSH 电脑')}</div>`+(remote?'<div class="list">'+remote+'</div>':'<p>经当前电脑跨机组队</p>'):''));
}
function addSheet(){
  sheet('add','添加',`<div class="list">
    ${btn('pair',icon('pc')+'连接另一台电脑','line')}
    ${btn('remote',icon('team')+'跨机组队 · SSH','line')}
    ${btn('custom',icon('terminal')+'自定义伙伴','line')}</div>`);
}
function remoteSheet() {
  sheet('remote','登记 SSH 电脑',`<form id="remoteForm">
    ${field('remoteName','电脑名','工作室')}
    ${field('target','SSH 地址','用户名@主机 或 SSH 别名')}
    ${field('sshPort','端口','沿用 SSH 设置','tel')}
    ${field('keyPath','密钥文件路径 · 选填','~/.ssh/id_ed25519')}
    <p>请先在 ${esc(current.name)} 上完成免密连接。只填路径。</p>
    <button class="primary full mt">添加</button></form>`);
}
function customSheet() {
  sheet('custom','自定义伙伴',`<form id="customForm">
    ${field('agentName','名称','文本助手')}
    ${field('agentId','编号','my-helper')}
    <label for="cmd">命令 · JSON 数组</label>
    <textarea id="cmd" rows="3" autocapitalize="none" spellcheck="false" placeholder='["echo", "{prompt}"]'></textarea>
    <p>用 {prompt} 传入任务，省略则走标准输入。不要填密钥。</p>
    <button class="primary full mt">添加</button></form>`);
}
// Local name matching only. The editable review is the one send button.
function assign(text) {
  const available=(state?.partners||[]).filter(p=>p.can_dispatch);
  const mentions=[];
  for (const p of state.partners) {
    const short=partnerKind(p);
    const names=[p.label,p.id,...({codex:['codex'], 'claude-code':['Claude'],'gemini-cli':['Gemini'],opencode:['OpenCode']}[short]||[])];
    const found=names.map(n=>({word:n,index:text.toLowerCase().indexOf(n.toLowerCase())})).filter(m=>m.index>=0)
      .sort((a,b)=>a.index-b.index||b.word.length-a.word.length)[0];
    if(found) mentions.push({...found,p});
  }
  mentions.sort((a,b)=>a.index-b.index || Number(b.p.can_dispatch)-Number(a.p.can_dispatch));
  const distinct=mentions.filter((m,i)=>mentions.findIndex(n=>n.index===m.index)===i);
  for(let i=0;i<distinct.length;i++){
    const {p,index,word}=distinct[i];
    const part=text.slice(index+word.length,distinct[i+1]?.index??text.length).replace(/^[\s:：，,、]+|[\s,，、;；。和与]+$/g,'');
    if(!p.can_dispatch){toast(p.label+' · '+(stages[p.status]?.[0]||'未知')); continue;}
    selected.add(p.id);
    if(part && distinct.length>1 && !/^(一起|共同|并行)/.test(part)) jobs.set(p.id,part);
  }
  if(mentions.length) return;
  const ready=available.filter(p=>p.status==='idle');
  const pool=ready.length?ready:available;
  const count=/一起|组队|分头|并行|互审/.test(text)?3:1;
  for(const p of pool.slice(0,count)) selected.add(p.id);
}
function choose(id) {
  const p=who(id);
  if(selected.has(id)) {selected.delete(id);jobs.delete(id);}
  else if(!p?.can_dispatch || old()) {sheet('info',p?.label||'伙伴','','',id);updateInfo();return;}
  else selected.add(id);
  paint();
}
function saveDraft(){
  if(dialog==='review') {
    draft=$('title').value;
    layer.querySelectorAll('[data-job]').forEach(el=>jobs.set(el.dataset.job,el.value));
  }
}
function review(fromInput=false) {
  if(!state||old()) return toast('请先连接电脑');
  if(fromInput) {
    draft=$('goal').value;
    if(!selected.size&&draft.trim()) assign(draft);
  }
  const people=[...selected].map(who).filter(Boolean);
  const fields=people.map(p=>`<div class="team-label between"><div class="flex grow">${mark(p)}<b class="ellipsis">${esc(p.label)}</b><small class="ellipsis">${esc(p.machine)}</small></div>
      ${btn('remove',icon('close'),'plain',p.id,'移出团队')}</div>
      <textarea class="assign" rows="2" maxlength="12000" data-job="${esc(p.id)}" placeholder="与目标相同">\n${esc(jobs.get(p.id)||'')}</textarea>`).join('');
  const more=(state?.partners||[]).filter(p=>!selected.has(p.id)&&p.can_dispatch).map(p=>
    btn('join',mark(p)+'<span class="grow ellipsis">'+esc(p.label)+' · '+esc(p.machine)+'</span>'+icon('add'),'line',p.id)).join('');
  sheet('review','组队 · '+people.length,`<form id="reviewForm">
    <label for="title">目标</label><textarea id="title" rows="2" maxlength="4000" placeholder="想让伙伴做什么？">\n${esc(draft)}</textarea>
    ${fields}
    ${more?'<details '+(people.length?'':'open')+'><summary>添加伙伴</summary><div class="list mt">'+more+'</div></details>':people.length?'':'<p class="mt">暂无可用伙伴，请在电脑配置 CLI 或添加自定义伙伴。</p>'}
    </form>`,btn('dispatch','就这样派','primary full'));
  paint();
  if(!draft) $('title').focus();
}
function back(){
  if(dialog){
    const id=focusId;
    if(dialog==='append')return detail(id);
    if(dialog==='review'){saveDraft();$('goal').value=draft;}
    hide();
  } else if($('uri') && current) activate({hosts,active:current.id});
  else if(wall && selected.size){selected.clear();jobs.clear();paint();}
  else if(wall && state?.chat) showWall(false);
  else window.Deck.send(JSON.stringify({id:++seq,op:'exit'}));
}
window.deckBack=back;
async function mutate(path,body,callback,method='POST') {
  if(sending) return;
  sending=true;
  const on=epoch;
  try{
    const result=await api(path,method,body);
    if(on!==epoch) return;
    if(result.team && state){
      state.teams=[result.team,...state.teams.filter(t=>t.id!==result.team.id)];
    }
    callback(result); paint();
  }catch(e){
    if(on===epoch) toast(e.message);
  }finally{
    if(on===epoch) poll(true);
    sending=false;
  }
}
function dispatch(){
  saveDraft();
  if(!draft.trim()){$('title').focus();return toast('写一句目标');}
  if(!selected.size) return toast('请选择伙伴');
  if(old()) return toast('连接中断，恢复后再派');
  const branches=[...selected].map(id=>{
    const task=jobs.get(id);
    return {partner_id:id,task:task?.trim()?task:draft};
  });
  return mutate('teams',{title:draft,branches},r=>{
    selected.clear(); jobs.clear(); draft=''; $('goal').value='';
    detail(r.team.id); toast('已受理');
  });
}


async function act(action,id) {
  switch(action) {
    case 'close':case 'back':return back();
    case 'help':return sheet('help','连接电脑',`<h3>01　电脑</h3><p>在仓库根目录安装插件并启动 DSH Web。另开终端运行 host，将下方地址替换为电脑在可信 Wi-Fi 或 Tailscale 上的 IPv4 地址。</p><pre>dsh plugin --profile web add ./dsh-plugin\nPARTNERDECK_BIND=电脑网络地址 node host/host.mjs</pre>
      <h3 class="mt">02　手机</h3><p>同一可信 Wi-Fi 下直接扫码。跨网时两端单独安装 Tailscale，登录同一账号，粘贴对应配对串。</p>
      <h3 class="mt">03　对话</h3><p>在对话里派活，到伙伴墙看结果。配对串请保密。</p>`);
    case 'talk':return showWall(false);
    case 'wall':return showWall(true);
    case 'machines':return machineSheet();
    case 'target':return pickMachine(id);
    case 'ask':return sendMessage(id);
    case 'chat-team':return teamPrompt();
    case 'mention':return teamPrompt(id);
    case 'pair':return pairPage();
    case 'manual':return manual();
    case 'scan':return pair('scan',{});
    case 'hosts':return hostsSheet();
    case 'switch':case 'forget':{
      if(sending) return;
      const info=await native(action,{hostId:id}); activate(info);
      if(action==='forget') toast('已移除本机保存的连接');
      return;
    }
    case 'add':return addSheet();
    case 'remote':return remoteSheet();
    case 'custom':return customSheet();
    case 'drop':return mutate('machines/'+encodeURIComponent(id),{},()=>{hide();toast('已移除 SSH 电脑');},'DELETE');
    case 'probe': {
      if(loading&&old())return toast('正在重连…');
      const on=epoch;
      toast('探测中…');
      try{
        await api('probe','POST',{});
        if(epoch===on){await poll(true); if(!old()) toast('已更新');}
      }catch(e){if(epoch===on) {toast(e.message);poll(true);}}
      return;
    }
    case 'refresh':return poll(true);
    case 'all':all=!all;paint();return;
    case 'info':sheet('info',who(id)?.label||'伙伴','','',id);return updateInfo();
    case 'choose':hide();return choose(id);
    case 'pick':return choose(id);
    case 'selection':return review(true);
    case 'join':case 'remove':saveDraft();choose(id);return review();
    case 'dispatch':return dispatch();
    case 'detail':return detail(id);
    case 'append':
      return sheet('append','追加',`<form id="appendForm">
        <textarea id="addition" rows="4" maxlength="12000" placeholder="补充要求"></textarea>
        <p>已启动分支只记账，下一次派活时带上。</p>
        <button class="primary full mt">追加</button></form>`,'',id);
    case 'stop':case 'accept':
      return mutate('teams/'+id+'/'+action,{},r=>{
        if(dialog==='detail'&&focusId===id)updateDetail();
        toast(action==='accept'?'已通过':r.note||'已请求停止');
      });
    case 'again':{
      const t=team(id);if(!t)return;
      selected.clear();jobs.clear();draft=t.title;
      for(const b of t.branches) if(who(b.partner_id)?.can_dispatch){
        selected.add(b.partner_id);jobs.set(b.partner_id,b.task===draft?'':b.task);
      }
      return review();
    }
  }
}
function onForm(id) {
  switch(id){
    case 'paste':{
      const uri=val('uri');
      if(!uri) return $('uri').focus();
      return pair('pair',{uri});
    }
    case 'manualForm':return pair('pair',{host:val('address'),port:val('port'),token:val('secret'),name:val('nickname')});
    case 'chatForm':return sendMessage();
    case 'compose':return review(true);
    case 'reviewForm':return dispatch();
    case 'appendForm':{
      const key=focusId, text=$('addition').value;
      if(!text.trim()) return toast('请写下追加要求');
      return mutate('teams/'+key+'/append',{text},r=>{detail(key);toast(r.note||'已追加');});
    }
    case 'remoteForm':return mutate('machines',{name:val('remoteName'),ssh_target:val('target'),port:val('sshPort'),key_path:val('keyPath')},()=>{
      hide();toast('已登记 · 正在探测');
    });
    case 'customForm':{
      let command;
      try{ command=JSON.parse(val('cmd')); }
      catch { return toast('请填写 JSON 命令数组'); }
      return mutate('agents',{id:val('agentId'),label:val('agentName'),command},()=>{hide();toast('已添加伙伴');});
    }
  }
}
document.addEventListener('click',e=>{
  if(e.target===layer) return back();
  const b=e.target.closest('[data-do]');
  if(b)act(b.dataset.do,b.dataset.key).catch(e=>toast(e.message));
});
document.addEventListener('submit',e=>{e.preventDefault();onForm(e.target.id);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden) { paint(); poll(true); }});
setInterval(()=>poll(),2400);
let wasOld=false;
setInterval(()=>{
  if(document.hidden||!$('partners'))return;
  if(old()!==wasOld){wasOld=old();paint();} else fresh();
},1000);
native('hosts').then(activate).catch(e=>{pairPage();toast(e.message);});

