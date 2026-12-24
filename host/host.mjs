#!/usr/bin/env node
// 伙伴台 · Partner Deck · phone gateway for the local DSH workbench. No npm install. Run with Node 20+.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';

const version = '0.2.1';
const dir = path.resolve(process.env.PARTNERDECK_HOME || process.env.PARTNERDECK_DIR || path.join(os.homedir(), '.partnerdeck'));
const host = { name: (process.env.PARTNERDECK_NAME || os.hostname()).replace(/[\x00-\x1f\x7f]/g, '').slice(0,80), version };
const port = Number(process.env.PARTNERDECK_PORT || process.env.PORT || 3088);
const bind = process.env.PARTNERDECK_BIND || '127.0.0.1';
const isTailscale = ip => /^100\./.test(ip) && Number(ip.split('.')[1]) >= 64 && Number(ip.split('.')[1]) < 128;
const isPrivate = ip => /^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip);
if (bind !== '127.0.0.1' && (!isIPv4(bind) || (!isPrivate(bind) && !isTailscale(bind)))) {
  throw Error('PARTNERDECK_BIND 只能填 127.0.0.1、可信 Wi-Fi 或 Tailscale 的本机 IPv4 地址');
}
const secretPath = path.join(dir, 'token.txt');
process.umask(0o077);
fs.mkdirSync(dir, {recursive:true, mode:0o700});
if (!fs.existsSync(secretPath)) {
  fs.writeFileSync(secretPath, crypto.randomBytes(32).toString('base64url') + '\n', {flag:'wx',mode:0o600});
}
fs.chmodSync(secretPath,0o600);
const token = fs.readFileSync(secretPath, 'utf8').trim();
if (!/^[a-zA-Z0-9._~-]{20,256}$/.test(token)) throw Error('token.txt 格式无效，请恢复原文件或移走后重新配对');
const digest = text => crypto.createHash('sha256').update(text).digest();
const bearer = digest('Bearer ' + token);
function authorized(req) {
  return crypto.timingSafeEqual(digest(req.headers.authorization || ''), bearer);
}

const authFailures = new Map();
const authWindowMs = 60_000;
const maxAuthFailures = 5;
const maxFailureSources = 1024;
function retryAfterAuthFailure(peer) {
  const now = performance.now();
  for (const [peer, failure] of authFailures) {
    if (failure.until > now) break;
    authFailures.delete(peer);
  }
  const failure = authFailures.get(peer);
  if (failure?.count >= maxAuthFailures) return Math.ceil((failure.until - now) / 1000);
  if (!failure && authFailures.size >= maxFailureSources) {
    const oldest = authFailures.values().next().value;
    return Math.ceil((oldest.until - now) / 1000);
  }
  return 0;
}
function recordAuthFailure(peer) {
  const failure = authFailures.get(peer);
  if (failure) failure.count++;
  else authFailures.set(peer, { count: 1, until: performance.now() + authWindowMs });
}

function clean(value) {
  return String(value ?? '').split(token).join('[已隐藏]')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'')
    .replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g,'[已隐藏]')
    .replace(/(?:partnerdeck:\/\/pair\?\S+|(?:Bearer|Basic)\s+[\w+/=.~-]+|(?:sk-|ghp_|github_pat_)[\w-]{8,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/gi,'[已隐藏]')
    .replace(/((?:api[-_ ]?key|token|password|passwd|secret|authorization|cookie|密钥|令牌|密码)["']?\s*[:=：]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,'$1[已隐藏]');
}
function reject(message, code=400) {
  const e = new Error(message);
  e.statusCode = code;
  throw e;
}
function field(s, title, max=12000) {
  if(typeof s !== 'string' || !s.trim() || s.includes('\0') || s.length > max) reject('请检查' + title);
  return s;
}

// QR Model 2, byte mode. V6–9/L use exactly two equal Reed–Solomon blocks.
// The rendered symbol is itself a credential: emit only to the user's TTY.
function pairingQR(text) {
  const bytes = Buffer.from(text, 'utf8');
  const profile = [[6,68,18], [7,78,20], [8,97,24], [9,116,30]]
    .find(([, data]) => bytes.length + 2 <= data * 2);
  if (!profile) return '';
  const [version, data, ec] = profile, size = 17 + 4 * version;

  // 4 mode bits, 8 count bits, bytes, 4 terminator bits, alternating pads.
  const payload = [0x40 | (bytes.length >> 4)];
  let tail = (bytes.length & 15) << 4;
  for (const b of bytes) {
    payload.push(tail | (b >> 4));
    tail = (b & 15) << 4;
  }
  payload.push(tail);
  for (let i = 0; payload.length < data * 2; ++i) payload.push(i % 2 ? 0x11 : 0xec);

  function mul(a, b) {
    let out = 0;
    while (b) {
      if (b & 1) out ^= a;
      a = (a << 1) ^ ((a & 128) ? 0x11d : 0);
      b >>= 1;
    }
    return out;
  }
  const generator = [1];
  for (let i = 0, root = 1; i < ec; ++i, root = mul(root, 2)) {
    generator.push(0);
    for (let j = i + 1; j > 0; --j) generator[j] ^= mul(generator[j-1], root);
  }
  function block(part) {
    const work = [...part, ...Array(ec).fill(0)];
    for (let i = 0; i < data; ++i) {
      const k = work[i];
      for (let j = 1; j <= ec; ++j) work[i+j] ^= mul(generator[j], k);
    }
    return [...part, ...work.slice(data)];
  }
  const a = block(payload.slice(0, data)), b = block(payload.slice(data));
  const stream = a.flatMap((v, i) => [v, b[i]]);

  const grid = Array.from({length:size}, () => Array(size).fill(null));
  const mark = (x, y, value) => { grid[y][x] = +value; };
  function target(cx, cy, radius, rings) {
    for (let y = Math.max(0, cy-radius); y <= Math.min(size-1, cy+radius); ++y)
      for (let x = Math.max(0, cx-radius); x <= Math.min(size-1, cx+radius); ++x)
        mark(x, y, rings[Math.max(Math.abs(x-cx), Math.abs(y-cy))]);
  }
  for (const [x, y] of [[3,3], [size-4,3], [3,size-4]]) target(x,y,4,[1,1,0,1,0]);
  for (let x = 8; x < size - 8; ++x) {
    mark(x,6,1-x%2);
    mark(6,x,1-x%2);
  }
  const last = size - 7, middle = size >> 1;
  const centers = version === 6 ? [last] : [6,middle,last];
  for (const x of centers) for (const y of centers) {
    if ((x === 6 && y !== middle) || (y === 6 && x !== middle)) continue;
    target(x,y,2,[1,0,1]);
  }
  if (version >= 7) {
    let v = version << 12;
    for (let i = 5; i >= 0; --i) if (v & (1 << (i+12))) v ^= 0x1f25 << i;
    v |= version << 12;
    for (let i = 0; i < 18; ++i) {
      const x = size - 11 + i % 3, y = Math.floor(i/3);
      mark(x,y,(v >> i) & 1);
      mark(y,x,(v >> i) & 1);
    }
  }
  // BCH format word for level L and checkerboard mask 0.
  for (let i = 0; i < 15; ++i) {
    const bit = (0x77c4 >> i) & 1;
    if (i < 8) mark(8,i < 6 ? i : i+1,bit);
    else mark(i === 8 ? 7 : 14-i,8,bit);
    if (i < 8) mark(size-1-i,8,bit);
    else mark(8,size-15+i,bit);
  }
  mark(8,size-8,1);
  let pos = 0, up = true;
  for (let right = size-1; right > 0; right -= 2, up = !up) {
    if (right === 6) --right;
    for (let j = 0; j < size; ++j) {
      const y = up ? size-1-j : j;
      for (let x = right; x >= right-1; --x) {
        if (grid[y][x] !== null) continue;
        const bit = (stream[pos >> 3] >> (7 - (pos % 8))) & 1;
        mark(x,y,bit ^ ((x+y)%2 === 0));
        ++pos;
      }
    }
  }
  const lines = [];
  for (let y = -4; y < size+4; y += 2) {
    let row = '\x1b[30;107m';
    for (let x = -4; x < size+4; ++x) {
      row += ' ▀▄█'[(grid[y]?.[x] || 0) + 2*(grid[y+1]?.[x] || 0)];
    }
    lines.push(row + '\x1b[0m');
  }
  return lines.join('\n');
}

// The phone can only reach the workbench APIs below. Never relay the
// phone's URL, Authorization header or machine-specific SSH configuration.
const workbenchPort = Number(process.env.DSH_WORKBENCH_PORT || 3087);
if (!Number.isInteger(workbenchPort) || workbenchPort < 1 || workbenchPort > 65535 || workbenchPort === port) {
  throw Error('请检查 DSH_WORKBENCH_PORT，它须与手机配对端口不同');
}
const workbench = 'http://127.0.0.1:' + workbenchPort;
const workbenchTokenFile = process.env.DSH_WORKBENCH_TOKEN_FILE || path.join(os.homedir(), '.dsh', 'agent-workbench', 'token.txt');
const disconnected = '连不上本机工作台，请启动 dsh web 并检查插件端口';
const workbenchAuthError = '工作台认证失败，请检查 DSH_WORKBENCH_TOKEN_FILE 和插件版本';

function workbenchAuthorization() {
  let token;
  try {
    token = fs.readFileSync(workbenchTokenFile, 'utf8').trim();
  } catch {
    reject('未找到工作台凭据，请启动 dsh web 并检查 DSH_WORKBENCH_TOKEN_FILE', 503);
  }
  if (!/^[a-zA-Z0-9._~-]{20,256}$/.test(token)) reject(workbenchAuthError, 503);
  return 'Bearer ' + token;
}

async function callWorkbench(endpoint, body) {
  const authorization = workbenchAuthorization();
  let response, result;
  try {
    response = await fetch(workbench + '/api/' + endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers: {'Content-Type':'application/json', 'X-Partner-Deck':'1', Authorization:authorization},
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(endpoint === 'probe' ? 16000 : 5500),
    });
    result = await response.json();
  } catch (e) {
    if (e.name === 'TimeoutError') reject('工作台响应超时，请查看最新进度后再试', 504);
    reject(disconnected, 503);
  }
  if (response.status === 401 || response.status === 403)
    reject(workbenchAuthError, 503);
  if (response.status >= 500) reject(disconnected, 503);
  if (!response.ok || result?.error) {
    const message = result?.error || '工作台未完成请求，请检查插件版本';
    reject(display(message).slice(0, 300), response.ok ? 400 : response.status);
  }
  if (!result || typeof result !== 'object') reject(disconnected, 503);
  return result;
}

// Allowlist public fields. The plugin's snapshot also contains launch argv,
// identity file paths and other information that belongs only on the PC.
function display(value) {
  return clean(value)
    .replace(/\b(?:ssh-(?:rsa|ed25519)|ecdsa-sha2-[\w-]+)\s+[A-Za-z0-9+/=]{32,}/g, '[已隐藏]')
    .replace(/(?:\/(?:home|Users)\/[^/\s]+|[a-z]:\\Users\\[^\\\s]+)/gi,'~');
}
function partner(a) {
  return {
    id:a.id, label:display(a.label), machine:display(a.machineLabel || '本机'), machine_id:a.machineId || null,
    status:a.status, reason:display(a.reason), can_dispatch:!!a.can_accept, checked_at:a.evidence_at,
  };
}
function machine(m) {
  return {id:m.id, name:display(m.label), ssh_target:display(m.target), port:m.port, status:m.status};
}
function team(t) {
  if (!t?.id || !Array.isArray(t.branches)) reject('工作台未返回任务，请查看进度', 502);
  const status = t.status === 'done' ? (t.substate === 'accepted' ? 'accepted' : 'delivered') : t.status;
  // One group-wide note can appear on every branch of the plugin ledger.
  const appends = t.appends || t.branches.flatMap(b => b.notes || []);
  return {
    id:t.id, title:display(t.title), status, created_at:t.created_at, accepted_at:t.accepted_at,
    appends:[...new Set(appends.map(n => display(n?.text ?? n)))],
    branches:t.branches.map(b => ({
      partner_id:b.agentId, label:display(b.label), machine:display(b.machineLabel || '本机'),
      task:display(b.task || t.goal || t.title),
      status:b.status === 'pending' ? 'queued' : b.status === 'stopping' ? 'running' : b.status,
      started_at:b.started_at, ended_at:b.finished_at, output_tail:display(b.output_tail).slice(-6000),
      stop_note:b.status === 'stopping' ? '正在请求进程停止' : display(b.stop_note),
    })),
  };
}
function chat(data) {
  if (!Array.isArray(data?.messages)) reject('请更新工作台插件并重启 DSH', 503);
  const info = source => ({
    backend:display(source.backend), available:!!source.available, reason:display(source.reason),
  });
  return {
    ...info(data),
    backends:Object.fromEntries(Object.entries(data.backends || {}).map(([id, route]) => [id, info(route)])),
    messages:data.messages.map(m => ({
      id:m.id, role:m.role, text:display(m.text).slice(0,24000), at:m.at, machine_id:m.machine_id || '',
      status:m.status, backend:display(m.backend),
    })),
  };
}
function snapshot(s) {
  if (!s.meta?.generated_at || !Array.isArray(s.agents) || !Array.isArray(s.teams))
    reject('工作台版本不匹配，请更新插件并重启 DSH', 503);
  return {
    generated_at:s.meta.generated_at, host:{...host, name:display(host.name)}, partners:s.agents.map(partner), machines:s.machines.map(machine),
    teams:s.teams.map(team), chat:chat(s.chat),
  };
}
function identifier(value, title, remote=false) {
  const id = field(value, title, 600).trim();
  const valid = remote ? /^[\w-]+(?:\/[\w-]+)?$/ : /^[\w-]+$/;
  if (!valid.test(id)) reject('请检查' + title);
  return id;
}
function agentInput(input) {
  const id = identifier(input.id, '伙伴编号').toLowerCase();
  const label = field(input.label, '伙伴名称', 96).trim();
  if (id.length > 64 || id.startsWith('-') || id.endsWith('-') ||
      Object.hasOwn(Object.prototype,id) || /[\x00-\x1f\x7f]/.test(label)) reject('请检查伙伴编号或名称');
  const command = input.command;
  if (!Array.isArray(command) || !command.length || command.length > 96 ||
      command.some(arg => typeof arg !== 'string' || !arg || arg.length > 16384 || arg.includes('\0') ||
        clean(arg) !== arg || /^ssh-(?:rsa|ed25519)\s/i.test(arg) ||
        /-----BEGIN|^--(?:api-key|token|password|secret)$/i.test(arg)))
    reject('请用字符串数组填写命令，凭据请在电脑端配置');
  if (!command[0].trim() || command[0].includes('{prompt}')) reject('请将 {prompt} 放在参数中');
  return {id, label, command};
}
function machineInput(input) {
  const label = field(input.name, '电脑名称', 96).trim();
  const target = field(input.ssh_target, 'SSH 地址', 255).trim();
  if (!/^(?:[a-zA-Z0-9][\w.-]*@)?[a-zA-Z0-9][\w.-]*$/.test(target)) reject('请填 SSH 别名或 用户@主机，端口单独填写');
  const m = {id:'machine_' + crypto.randomBytes(9).toString('hex'), label, target};
  if (input.port != null && input.port !== '') {
    if (!/^\d{1,5}$/.test(String(input.port)) || +input.port < 1 || +input.port > 65535)
      reject('SSH 端口范围为 1–65535');
    m.port = Number(input.port);
  }
  if (input.key_path) {
    let key = field(input.key_path,'本机 SSH 密钥文件路径',2048).trim();
    if (key.startsWith('~/')) key = path.resolve(os.homedir(),key.slice(2));
    if (!path.isAbsolute(key) || /[\r\n]|-----BEGIN|PRIVATE KEY|^ssh-(rsa|ed25519)/i.test(key))
      reject('只填本机密钥文件路径');
    m.identityFile = key;
  }
  return m;
}
async function route(method, url, body) {
  if (method === 'GET' && url === '/api/state') return snapshot(await callWorkbench('state'));
  const drop = /^\/api\/machines\/([\w-]+)$/.exec(url);
  if (method === 'DELETE' && drop) {
    await callWorkbench('machines/remove',{id:drop[1]});
    return {ok:true};
  }
  if (method !== 'POST') reject('请求路径或操作不存在',404);
  if (url === '/api/probe') return snapshot(await callWorkbench('probe',{}));
  if (url === '/api/chat') {
    const machine_id = body.machine_id ? identifier(body.machine_id,'执行机器') : '';
    const client_request_id = body.client_request_id;
    if (client_request_id !== undefined && (typeof client_request_id !== 'string' || !/^[a-f0-9]{32}$/.test(client_request_id))) {
      reject('聊天请求编号无效');
    }
    const r = await callWorkbench('chat',{text:field(body.text,'消息'),machine_id,client_request_id});
    return {ok:true,chat:chat(r.chat),...(r.replayed === true ? {replayed:true} : {})};
  }
  if (url === '/api/teams') {
    const title = field(body.title,'任务标题',4000);
    if (!Array.isArray(body.branches) || !body.branches.length) reject('请至少选一位伙伴');
    const members = body.branches.map(b => identifier(b?.partner_id,'伙伴编号',true));
    if (new Set(members).size !== members.length) reject('同一组内请为每位伙伴指定一项分工');
    const tasks = body.branches.map(b => field(b.task || title,'分工'));
    const r = await callWorkbench('teams',{title,members,tasks});
    return {ok:true,team:team(r.team)};
  }
  const action = /^\/api\/teams\/([\w-]+)\/(append|stop|accept)$/.exec(url);
  if (action) {
    const [,id,op] = action;
    const payload = op === 'append' ? {message:field(body.text,'追加内容'),recordOnly:true} : {};
    const r = await callWorkbench('teams/'+id+'/'+op,payload);
    let note = r.note;
    if (op === 'stop') note = r.stopped?.length ? '已请求停止，请查看任务状态' : '没有正在运行的分支';
    if (op === 'append') note ||= '已记下，已运行的分支不会收到中途输入';
    return {ok:true,team:team(r.team),note:note ? display(note) : undefined};
  }
  if (url === '/api/agents') {
    const a = agentInput(body);
    const r = await callWorkbench('agents',a);
    const added = r.agents?.find(x => x.id === a.id);
    if (!added) reject('未找到新伙伴，请刷新伙伴墙',502);
    return {ok:true,partner:partner(added)};
  }
  if (url === '/api/machines') {
    const m = machineInput(body);
    const r = await callWorkbench('machines',m);
    const added = r.machines?.find(x => x.id === m.id);
    if (!added) reject('未找到新电脑，请刷新伙伴墙',502);
    return {ok:true,id:m.id,machine:machine(added)};
  }
  reject('请求路径或操作不存在',404);
}

async function readBody(req) {
  const parts=[];
  let length=0;
  for await (const part of req) {
    length+=part.length;
    if(length>1024*1024) reject('请求过大',413);
    parts.push(part);
  }
  if(!length) return {};
  try {
    const data=JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (data && typeof data==='object' && !Array.isArray(data)) return data;
  } catch {}
  reject('需要 JSON 对象');
}
const server=createServer(async (req,res)=>{
  function send(status,data,headers={}) {
    if(res.destroyed||res.headersSent) return;
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers});
    res.end(JSON.stringify(data).replaceAll(token,'[已隐藏]'));
  }
  try {
    const url=req.url.split('?')[0];
    if(req.method==='GET' && url==='/api/ping') return send(200,{ok:true,version});
    if (!req.headers.authorization) return send(401,{ok:false,error:'unauthorized'});
    const peer = req.socket.remoteAddress;
    const retryAfter = retryAfterAuthFailure(peer);
    if (retryAfter) return send(429,{ok:false,error:'配对失败次数过多，请稍后重试'},{'Retry-After':retryAfter});
    if(!authorized(req)) {
      recordAuthFailure(peer);
      return send(401,{ok:false,error:'unauthorized'});
    }
    if(closing) return send(503,{ok:false,error:'电脑端正在退出'});
    const body=req.method==='POST'?await readBody(req):{};
    send(200,await route(req.method,url,body));
  } catch(e){ send(e.statusCode||500,{ok:false,error:e.statusCode?clean(e.message):'电脑端请求失败'}); }
});
server.requestTimeout=15000;
server.headersTimeout=10000;
server.on('error',e=>{
  console.error(e.code==='EADDRINUSE'?'端口已占用，请关闭重复的伙伴台进程或修改 PARTNERDECK_PORT':'无法开启伙伴台，请检查网络与端口');
  process.exitCode=1;
});
function intro() {
  const actualPort = server.address().port;
  const name = display(host.name);
  const local = bind === '127.0.0.1';
  const link = 'partnerdeck://pair?' + new URLSearchParams({host:bind,port:String(actualPort),token,name}).toString();
  console.log('\n  伙伴台  /  Partner Deck  '+version+'    ·    '+name);
  console.warn('  【安全警告】伙伴台使用明文 HTTP。仅限本机、自己的 Tailscale 网络或可信 Wi-Fi，切勿开放公网端口。');
  console.warn('  可信 Wi-Fi 上的其他设备仍可能监听配对令牌。持有令牌即可派活并执行电脑命令。外出或跨网请使用 Tailscale。');
  if (local) console.log('  当前仅监听本机。连接实体手机时，请用 PARTNERDECK_BIND 指定电脑的可信 Wi-Fi 或 Tailscale IPv4。');
  console.log('  保持 dsh web 和本窗口开启。在手机配对页扫码或粘贴配对串。请勿转发或截图。');
  console.log('\n  '+(local?'仅本机':isTailscale(bind)?'Tailscale':'可信 Wi-Fi')+'    http://'+bind+':'+actualPort);
  if(!process.stdout.isTTY) {
    console.log('  非交互模式已隐藏配对串，请在本人终端运行以配对。'); return;
  }
  console.log(link);
  const code=String(digest(token).readUInt32BE(0)%1000000).padStart(6,'0');
  console.log('\n  配对码  '+code+'  ·  仅供核对  ·  Ctrl+C 退出\n');
  const qr=pairingQR(link);
  if(qr) console.log('  扫码连接 '+bind+'\n'+qr);
}

let closing=false;
server.listen(port,bind,intro);
function shutdown() {
  if (closing) return;
  closing=true;
  server.close();
  // The plugin owns the running jobs. Closing this gateway only disconnects phones.
  setTimeout(() => server.closeAllConnections(), 3000).unref();
}
process.on('SIGTERM',shutdown);
process.on('SIGINT',shutdown);
