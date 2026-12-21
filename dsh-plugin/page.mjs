// Self-contained workbench page: partner wall + task cards + teaming.
// No external assets, so it works on a computer with no cloud and no CDN.
export const LAUNCH_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>打开 Agent 工作台</title></head><body>
<p id="status">请打开 DSH 启动日志中的工作台链接。</p>
<script>
const access = new URLSearchParams(location.hash.slice(1)).get('access');
if (location.hash) history.replaceState(null, '', location.pathname);
if (/^[a-f0-9]{64}$/.test(access || '')) {
  document.getElementById('status').textContent = '正在打开工作台…';
  fetch('/api/session', {method:'POST', headers:{authorization:'Bearer '+access}, mode:'same-origin', redirect:'error'})
    .then(function (response) {
      if (!response.ok) throw new Error('凭据已失效');
      return response.json();
    })
    .then(function (result) { location.replace(result.page); })
    .catch(function () { document.getElementById('status').textContent = '请在 DSH 启动日志中重新打开工作台链接。'; });
}
</script></body></html>`;

export const PAGE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent 工作台</title>
<style>
:root{--bg:#0f1115;--card:#1a1e27;--line:#2a3040;--text:#e8eaf0;--muted:#9aa3b5;--accent:#6ea8fe;--ok:#3fb96f;--busy:#f0b429;--bad:#e5534b;--off:#6b7280}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
header{position:sticky;top:0;background:rgba(15,17,21,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line);padding:12px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap;z-index:5}
header h1{font-size:18px;margin:0}header .fresh{color:var(--muted);font-size:13px;margin-left:auto}
main{max-width:1080px;margin:0 auto;padding:16px;display:grid;gap:20px}
h2{font-size:16px;margin:0 0 10px}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px}
.card .row{display:flex;align-items:center;gap:8px}.dot{width:10px;height:10px;border-radius:50%;flex:none}
.idle{background:var(--ok)}.busy{background:var(--busy)}.unavailable{background:var(--bad)}.offline,.unknown,.unconfigured{background:var(--off)}
.name{font-weight:600}.tag{margin-left:auto;font-size:12px;color:var(--muted);border:1px solid var(--line);border-radius:99px;padding:1px 8px;white-space:nowrap}
.reason{color:var(--muted);font-size:13px;margin-top:6px;word-break:break-all}
label.pick{display:flex;gap:8px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px 10px;cursor:pointer}
input[type=text],textarea{width:100%;background:#12151d;color:var(--text);border:1px solid var(--line);border-radius:10px;padding:10px;font:inherit}
textarea{min-height:64px;resize:vertical}.form{display:grid;gap:10px}
button{background:var(--accent);color:#0b1020;border:0;border-radius:10px;padding:9px 16px;font:inherit;font-weight:600;cursor:pointer}
button.ghost{background:transparent;color:var(--text);border:1px solid var(--line);font-weight:400}
button:disabled{opacity:.45;cursor:not-allowed}
.team .branches{display:grid;gap:8px;margin-top:10px}.branch{border:1px solid var(--line);border-radius:10px;padding:10px}
pre{white-space:pre-wrap;word-break:break-word;background:#12151d;border-radius:8px;padding:8px;font-size:12.5px;color:var(--muted);max-height:180px;overflow:auto;margin:8px 0 0}
.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.empty{color:var(--muted)}
@media (max-width:560px){main{padding:12px}header .fresh{margin-left:0}}
</style></head><body>
<header><h1>Agent 工作台</h1><button class="ghost" id="probe">重新探测伙伴</button>
<span class="fresh" id="fresh">加载中…</span></header>
<main>
<section id="guide"></section>
<section><h2>伙伴墙</h2><div id="agents"></div></section>
<section><h2>远程机器（跨机器组队）</h2><div class="card form">
<div class="reason">不知道地址？复制代码到那台运行。只连自己的。</div>
<div class="actions"><button id="copywin">复制 Windows 代码</button><button id="copymac">复制 Mac/Linux 代码</button><span class="reason" id="codemsg"></span></div>
<textarea id="joincode" readonly placeholder="代码会显示在这里" style="display:none;min-height:180px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px"></textarea>
<div class="actions"><input type="text" id="joinline" placeholder="跑完把 WORKBENCH_JOIN 整行粘这里" style="flex:1;min-width:220px"><button id="addfromline">自动添加</button></div>
<div class="reason">已知道 SSH 地址，也可以直接填：</div>
<div class="grid">
<input type="text" id="m-label" placeholder="机器名，如：台式机">
<input type="text" id="m-target" placeholder="SSH 目标 user@host 或别名">
<input type="text" id="m-port" placeholder="端口（默认 22）">
<input type="text" id="m-identity" placeholder="私钥路径（可选）">
<input type="text" id="m-workspace" placeholder="远程工作目录（可选）">
</div>
<div class="actions"><button id="addmachine">登记并探测</button><span class="reason" id="machinemsg"></span></div>
<div id="machines"></div>
</div></section>
<section><h2>组队派活</h2><div class="card form">
<input type="text" id="title" placeholder="小组任务，一句话说清，如：把这个仓库的测试跑通并修掉失败项">
<textarea id="goal" placeholder="目标 / 背景（可选）：做完什么样算好、有什么约束"></textarea>
<div class="grid" id="picks"></div>
<div class="actions"><button id="create">建组并派活</button><span class="reason" id="formmsg"></span></div>
</div></section>
<section><h2>任务卡</h2><div style="display:grid;gap:12px" id="teams"></div></section>
</main>
<script>
var STATUS = {idle:'空闲',busy:'忙碌',unavailable:'不可用',offline:'离线',unknown:'未知',unconfigured:'未配置'};
var SUB = {delivered_unconfirmed:'送达未确认',stop_requested:'停止待确认',awaiting_acceptance:'待验收',accepted:'已通过'};
var TEAM = {draft:'待派活',running:'进行中',done:'已交付',failed:'有失败',stopped:'已叫停'};
var BR = {pending:'待派活',running:'进行中',stopping:'叫停中',done:'已交付',failed:'失败',stopped:'已叫停'};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function ago(iso){if(!iso)return'从未';var s=Math.max(0,Math.round((Date.now()-Date.parse(iso))/1000));if(s<60)return s+' 秒前';if(s<3600)return Math.round(s/60)+' 分钟前';return Math.round(s/3600)+' 小时前'}
function api(path,body){return fetch('.'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||r.status);return j})})}
var state=null;
function render(){
  if(!state)return;
  document.getElementById('fresh').textContent='账本 '+ago(state.meta.generated_at)+' · 每 3 秒自动刷新';
  var g=state.guide;
  document.getElementById('guide').innerHTML=(g&&g.active)
    ? '<div class="card"><div class="row"><span class="name">开始用</span><span class="tag">'+g.steps.filter(function(x){return x.done}).length+'/3</span></div>'
      +g.steps.map(function(x,i){return '<div class="row" style="margin-top:8px"><span>'+(x.done?'✓':'○')+'</span><span class="name">'+(i+1)+' '+esc(x.label)+'</span><span class="reason" style="margin:0">'+esc(x.hint)+'</span></div>'}).join('')
      +(g.candidates&&g.candidates.length?'<div class="reason" style="margin-top:10px">SSH 配置里有：'+g.candidates.map(function(c){return '<button class="ghost" data-addcand="'+esc(c.alias)+'">加 '+esc(c.alias)+'</button>'}).join(' ')+'</div>':'')
      +'<div class="actions"><button data-joincode="windows">复制 Windows 代码</button><button data-joincode="posix">复制 Mac/Linux 代码</button><button class="ghost" id="skipmachines">只有这台</button><button class="ghost" id="dismissguide">知道了</button></div></div>'
    : '';
  document.querySelectorAll('[data-addcand]').forEach(function(btn){btn.onclick=function(){api('/api/machines',{label:btn.dataset.addcand,target:btn.dataset.addcand}).then(function(s2){state=s2;render()}).catch(alert)}});
  document.querySelectorAll('[data-joincode]').forEach(function(btn){btn.onclick=function(){copyJoinCode(btn.dataset.joincode)}});
  var sk=document.getElementById('skipmachines');if(sk)sk.onclick=function(){api('/api/guide',{action:'skip_machines'}).then(function(s2){state=s2;render()}).catch(alert)};
  var dg=document.getElementById('dismissguide');if(dg)dg.onclick=function(){api('/api/guide',{action:'dismiss'}).then(function(s2){state=s2;render()}).catch(alert)};
  var groups=[{id:null,label:'本机'}].concat(state.machines||[]);
  document.getElementById('agents').innerHTML=groups.map(function(g){
    var members=state.agents.filter(function(a){return (a.machineId||null)===g.id});
    if(!members.length)return'';
    var head=g.id?esc(g.label)+' · '+esc(g.target)+' · '+(g.status==='online'?'SSH 可达':'<span style="color:var(--bad)">'+esc(g.reason||'连不上')+'</span>'):'本机';
    return '<h2 style="font-size:14px;color:var(--muted);margin:14px 0 8px">'+head+'</h2><div class="grid">'
      +members.map(function(a){
        return '<div class="card"><div class="row"><span class="dot '+esc(a.status)+'"></span><span class="name">'+esc(a.label)+'</span><span class="tag">'+esc(STATUS[a.status]||'未知')+'</span></div>'
          +'<div class="reason">'+esc(a.reason||'')+'</div>'
          +'<div class="reason">'+(a.version?esc(a.version)+' · ':'')+'证据 '+ago(a.evidence_at)+'</div></div>';
      }).join('')+'</div>';
  }).join('')||'<p class="empty">还没有伙伴，点「重新探测伙伴」。</p>';
  document.getElementById('machines').innerHTML=(state.machines||[]).map(function(m){
    return '<div class="row" style="display:flex;gap:8px;align-items:center;margin-top:8px"><span class="dot '+(m.status==='online'?'idle':'offline')+'"></span><span class="name">'+esc(m.label)+'</span><span class="reason">'+esc(m.target)+(m.os?' · '+esc(m.os):'')+' · '+esc(m.reason||'')+'</span><button class="ghost" data-rmmachine="'+esc(m.id)+'" style="margin-left:auto">移除</button></div>';
  }).join('');
  document.querySelectorAll('[data-rmmachine]').forEach(function(btn){btn.onclick=function(){api('/api/machines/remove',{id:btn.dataset.rmmachine}).then(function(s){state=s;render()}).catch(alert)}});
  var picked={};document.querySelectorAll('#picks input:checked').forEach(function(i){picked[i.value]=1});
  document.getElementById('picks').innerHTML=state.agents.map(function(a){
    var dis=a.can_accept?'':'disabled';
    return '<label class="pick"><input type="checkbox" value="'+esc(a.id)+'" '+dis+(picked[a.id]?' checked':'')+'><span class="dot '+esc(a.status)+'"></span>'+esc(a.label)+(a.machineId?'（'+esc(a.machineLabel)+'）':'')+(a.dispatch?'':'（未登记派活命令）')+'</label>';
  }).join('');
  document.getElementById('teams').innerHTML=state.teams.map(function(t){
    var branches=t.branches.map(function(b){
      return '<div class="branch"><div class="row" style="display:flex;gap:8px;align-items:center"><span class="name">'+esc(b.label)+(b.machineId?'（'+esc(b.machineLabel)+'）':'')+'</span><span class="tag">'+esc(BR[b.status]||b.status)+(b.substate?' · '+esc(SUB[b.substate]||b.substate):'')+'</span></div>'
        +(b.notes.length?'<div class="reason">追加：'+b.notes.map(function(n){return esc(n.text)}).join('；')+'</div>':'')
        +(b.output_tail?'<pre>'+esc(b.output_tail)+'</pre>':'')+'</div>';
    }).join('');
    return '<div class="card team"><div class="row" style="display:flex;gap:8px;align-items:center"><span class="name">'+esc(t.title)+'</span><span class="tag">'+esc(TEAM[t.status]||t.status)+(t.substate?' · '+esc(SUB[t.substate]||t.substate):'')+'</span></div>'
      +(t.goal?'<div class="reason">'+esc(t.goal)+'</div>':'')
      +'<div class="branches">'+branches+'</div>'
      +'<div class="actions"><input type="text" placeholder="追加一句话给全组…" id="app-'+esc(t.id)+'" style="flex:1;min-width:180px">'
      +'<button class="ghost" data-append="'+esc(t.id)+'">追加</button>'
      +(t.status==='running'?'<button class="ghost" data-stop="'+esc(t.id)+'">叫停全组</button>':'')
      +(t.substate==='awaiting_acceptance'?'<button data-accept="'+esc(t.id)+'">通过</button>':'')+'</div></div>';
  }).join('')||'<p class="empty">还没有小组。选伙伴建组，或对话里一句话。</p>';
  document.querySelectorAll('[data-accept]').forEach(function(btn){btn.onclick=function(){api('/api/teams/'+btn.dataset.accept+'/accept',{}).then(load).catch(alert)}});
  document.querySelectorAll('[data-stop]').forEach(function(btn){btn.onclick=function(){api('/api/teams/'+btn.dataset.stop+'/stop',{}).then(load).catch(alert)}});
  document.querySelectorAll('[data-append]').forEach(function(btn){btn.onclick=function(){var v=document.getElementById('app-'+btn.dataset.append).value;if(!v.trim())return;api('/api/teams/'+btn.dataset.append+'/append',{message:v}).then(load).catch(alert)}});
}
function load(){return api('/api/state').then(function(s){state=s;render()}).catch(function(e){document.getElementById('fresh').textContent='连不上插件服务：'+e.message})}
function copyJoinCode(platform){
  var msg=document.getElementById('codemsg');msg.textContent='生成代码中…';
  return api('/api/machines/code',{platform:platform}).then(function(result){
    var box=document.getElementById('joincode');box.style.display='block';box.value=result.code;box.focus();box.select();
    var done=function(){msg.textContent=result.instruction+' 跑完把最后一行粘到下面。'};
    if(navigator.clipboard&&navigator.clipboard.writeText)return navigator.clipboard.writeText(result.code).then(done).catch(function(){document.execCommand('copy');done()});
    document.execCommand('copy');done();
  }).catch(function(e){msg.textContent=e.message});
}
document.getElementById('copywin').onclick=function(){copyJoinCode('windows')};
document.getElementById('copymac').onclick=function(){copyJoinCode('posix')};
document.getElementById('addfromline').onclick=function(){
  var msg=document.getElementById('codemsg');msg.textContent='登记并探测中…';
  api('/api/machines/from-line',{connectionLine:document.getElementById('joinline').value})
    .then(function(s){state=s;render();msg.textContent='已添加，伙伴墙已更新'})
    .catch(function(e){msg.textContent=e.message});
};
document.getElementById('probe').onclick=function(){this.disabled=true;api('/api/probe',{}).then(function(s){state=s;render()}).catch(alert).finally(function(){document.getElementById('probe').disabled=false})};
document.getElementById('addmachine').onclick=function(){
  var msg=document.getElementById('machinemsg');msg.textContent='登记并探测中…';
  api('/api/machines',{label:document.getElementById('m-label').value,target:document.getElementById('m-target').value,
    port:Number(document.getElementById('m-port').value)||22,identityFile:document.getElementById('m-identity').value,
    workspace:document.getElementById('m-workspace').value})
    .then(function(s){state=s;render();msg.textContent='已登记，伙伴墙已更新'})
    .catch(function(e){msg.textContent=e.message});
};
document.getElementById('create').onclick=function(){
  var members=[].map.call(document.querySelectorAll('#picks input:checked'),function(i){return i.value});
  var msg=document.getElementById('formmsg');
  api('/api/teams',{title:document.getElementById('title').value,goal:document.getElementById('goal').value,members:members,dispatch:true})
    .then(function(){msg.textContent='已建组并派活';document.getElementById('title').value='';document.getElementById('goal').value='';load()})
    .catch(function(e){msg.textContent=e.message});
};
load();setInterval(load,3000);
</script></body></html>`;
