#!/usr/bin/env node
// 伙伴台 · Partner Deck v1. No npm install. Run with Node 20+.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:http';

const version = '0.1.0';
const dir = path.resolve(process.env.PARTNERDECK_HOME || process.env.PARTNERDECK_DIR || path.join(os.homedir(), '.partnerdeck'));
const cwd = path.resolve(process.env.PARTNERDECK_WORKDIR || process.cwd());
const host = { name: (process.env.PARTNERDECK_NAME || os.hostname()).replace(/[\x00-\x1f\x7f]/g, '').slice(0,80), version };
const port = Number(process.env.PARTNERDECK_PORT || process.env.PORT || 3088);
const stamp = () => new Date().toISOString();
const uid = (type) => type + '_' + crypto.randomBytes(9).toString('hex');
const ledgerPath = path.join(dir, 'ledger.json');
const secretPath = path.join(dir, 'token.txt');
process.umask(0o077);
fs.mkdirSync(dir, {recursive:true, mode:0o700});
if (!fs.existsSync(secretPath)) {
  fs.writeFileSync(secretPath, crypto.randomBytes(32).toString('base64url') + '\n', {flag:'wx',mode:0o600});
}
fs.chmodSync(secretPath,0o600);
const token = fs.readFileSync(secretPath, 'utf8').trim();
if (!/^[a-zA-Z0-9._~-]{20,256}$/.test(token)) throw Error('token.txt 格式无效，请恢复原文件或移走后重新配对');
const bearer = Buffer.from('Bearer ' + token);
function authorized(req) {
  const input = Buffer.from(req.headers.authorization || '');
  return input.length === bearer.length && crypto.timingSafeEqual(input, bearer);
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
  return clean(s.trim());
}
let ledger;
try {
  ledger = fs.existsSync(ledgerPath) ? JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) :
    {schema:1, teams:[], agents:[], machines:[]};
  if (!['teams','agents','machines'].every(k => Array.isArray(ledger[k]))) throw Error();
} catch {
  throw Error('无法读取 ledger.json，原账本未覆盖。请检查文件或从备份恢复。');
}
let dirtyTimer, failedWrite=false;
function save() {
  clearTimeout(dirtyTimer);
  dirtyTimer = null;
  const temp = ledgerPath + '.tmp-' + process.pid;
  try {
    fs.writeFileSync(temp, JSON.stringify(ledger), {mode:0o600});
    fs.renameSync(temp, ledgerPath);
    failedWrite = false;
  } catch {
    if (!failedWrite) console.error('账本暂时无法写入，请检查状态目录。');
    failedWrite = true;
    return false;
  }
  return true;
}
function later() {
  dirtyTimer ??= setTimeout(save,750);
}
function commit() {
  if (!save()) reject('写入账本失败，请检查磁盘和目录权限',503);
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

// Local child processes and SSH agents. Probes never send a model prompt.
function createRunners({ cwd, clean }) {
  const builtins = [
    { id:'claude-code', label:'Claude Code', command:['claude','-p'] },
    { id:'codex', label:'Codex', command:['codex','exec','--skip-git-repo-check','-'] },
    { id:'gemini-cli', label:'Gemini CLI', command:['gemini'] },
    { id:'opencode', label:'OpenCode', command:['opencode','run'] }
  ];
  const win = process.platform === 'win32';
  const home = os.homedir();
  const apps = ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin',
    '/Applications/Codex.app/Contents/Resources'];
  const dirs = [...new Set([...(process.env.PATH || '').split(path.delimiter),
    path.dirname(process.execPath), path.join(home,'.local','bin'),
    path.join(home,'.opencode','bin'), path.join(home,'.npm-global','bin'),
    ...(win ? [path.join(process.env.APPDATA || home,'npm')] :
        ['/opt/homebrew/bin','/usr/local/bin',...apps])].filter(Boolean))];
  const env = { ...process.env, PATH: dirs.join(path.delimiter), NO_COLOR:'1' };
  // Pairing and host-only settings do not belong to child processes.
  for (const k of Object.keys(env)) if (/^PARTNERDECK_/i.test(k)) delete env[k];

  function field(value, title, max = 96) {
    if (typeof value !== 'string' || !value.trim() || value.length > max ||
        /[\x00-\x1f\x7f]/.test(value) || clean(value) !== value)
      throw new Error('请填写有效的' + title + '，不要附带密钥');
    return value.trim();
  }
  function validateAgent(input) {
    const id = field(input?.id,'伙伴编号',64);
    const label = field(input.label,'伙伴名称');
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id) || builtins.some(a => a.id === id) ||
        Object.hasOwn(Object.prototype,id)) throw new Error('请选择未被占用的英文或数字编号');
    const command = input.command;
    if (!Array.isArray(command) || !command.length || command.length > 96 ||
        command.some(arg => typeof arg !== 'string' || arg.length > 16384 ||
          arg.includes('\0') || clean(arg) !== arg || /-----BEGIN .*PRIVATE KEY-----/.test(arg)))
      throw new Error('请用字符串数组填写命令，凭据请在电脑端配置');
    const file = field(command[0],'可执行文件',1024);
    if (file.includes('{prompt}')) throw new Error('请将 {prompt} 放在参数中');
    return {id, label, command:[file,...command.slice(1)]};
  }
  function validateMachine(input) {
    const name = field(input?.name,'电脑名称');
    const ssh_target = field(input.ssh_target,'SSH 别名或 用户@主机',255);
    if (!/^(?:[a-zA-Z0-9_][\w.-]*@)?(?:[a-zA-Z0-9_][\w.-]*|[0-9a-fA-F]*:[0-9a-fA-F:]+)$/.test(ssh_target))
      throw new Error('SSH 地址请填主机别名、地址或 用户@主机，端口单独填写');
    const m = {name, ssh_target};
    if (input.port != null && input.port !== '') {
      if (!/^\d{1,5}$/.test(String(input.port)) || +input.port < 1 || +input.port > 65535)
        throw new Error('SSH 端口范围为 1–65535');
      m.port = +input.port;
    }
    if (input.key_path) {
      let key = field(input.key_path,'本机 SSH 密钥文件路径',2048);
      if (key.startsWith('~/')) key = path.resolve(home,key.slice(2));
      if (!path.isAbsolute(key) || /-----BEGIN|PRIVATE KEY|^ssh-(rsa|ed25519)/i.test(key))
        throw new Error('仅填写电脑上的 SSH 密钥绝对路径，不要粘贴密钥内容');
      m.key_path = key;
    }
    return m;
  }

  const npmPackages = {claude:'@anthropic-ai/claude-code', codex:'@openai/codex',
                       gemini:'@google/gemini-cli', opencode:'opencode-ai'};
  function executable(name) {
    const file = name.startsWith('~/') ? path.join(home,name.slice(2)) : name;
    const hasDir = path.isAbsolute(file) || file.includes('/') || (win && file.includes('\\'));
    const paths = hasDir ? [path.resolve(cwd,file)] : dirs.map(d => path.join(d,file));
    for (const base of paths) {
      for (const entry of win && !path.extname(base) ? [base+'.exe',base+'.com'] : [base]) {
        try {
          if (!fs.statSync(entry).isFile()) continue;
          fs.accessSync(entry,fs.constants.X_OK);
          if (win && /\.(bat|cmd)$/i.test(entry)) continue;
          return [entry];
        } catch {}
      }
      // Windows npm shims need a shell. Run the package's Node entry point directly.
      if (win && Object.hasOwn(npmPackages,name)) {
        try {
          const root = path.join(path.dirname(base),'node_modules',npmPackages[name]);
          const bin = JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).bin;
          const script = path.join(root,typeof bin === 'string' ? bin : bin[name]);
          if (fs.statSync(script).isFile()) return [process.execPath, script];
        } catch {}
      }
    }
    return null;
  }

  function sshArgs(machine,script) {
    const m = validateMachine(machine);
    const args = ['-T','-o','BatchMode=yes','-o','ConnectTimeout=6','-o','ConnectionAttempts=1',
      '-o','StrictHostKeyChecking=yes','-o','UpdateHostKeys=no','-o','ForwardAgent=no',
      '-o','ClearAllForwardings=yes','-o','ServerAliveInterval=12','-o','ServerAliveCountMax=2'];
    if (m.port) args.push('-p',String(m.port));
    if (m.key_path) args.push('-i',m.key_path,'-o','IdentitiesOnly=yes');
    return [...args, '--', m.ssh_target, 'sh -c ' + quote(script)];
  }
  const quote = value => "'" + value.replace(/'/g,"'\\''") + "'";
  const remotePath = 'PATH="$PATH:$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:' +
    apps.join(':') + '"\nfor d in "$HOME"/.nvm/versions/node/*/bin; do [ ! -d "$d" ] || PATH="$PATH:$d"; done\nexport PATH NO_COLOR=1\n';
  function check(file,args,timeout=5000) {
    return new Promise(resolve => {
      const child = execFile(file,args,{env,cwd,windowsHide:true,timeout,killSignal:'SIGKILL',
        maxBuffer:65536}, (err,out,diagnostic) => resolve({err,out,diagnostic}));
      child.stdin?.on('error',()=>{});
      child.stdin?.end();
    });
  }

  const result = (status,reason,can_dispatch = status === 'idle') => ({status,reason,can_dispatch});
  const noCli = result('unconfigured','未找到命令，请在该电脑安装并配置 PATH');
  const unknown = result('unknown','已找到命令，登录状态未确认，可尝试派发',true);
  const signedOut = result('unavailable','本机 CLI 尚未登录，请在对应电脑完成登录');
  const signedIn = result('idle','CLI 已登录，伙伴台内无任务');
  const outcomes = new Map();
  const keyFor = (agent,machine) => JSON.stringify([machine?.ssh_target,machine?.port,machine?.key_path,agent.command]);
  function sshProblem(msg) {
    if (/permission denied|host key verification|identification has changed|bad permissions|no such identity/i.test(msg))
      return result('unavailable','SSH 授权或主机身份待确认，请在电脑终端检查免密连接');
    if (/connection refused|no route to host|network is unreachable|could not resolve hostname/i.test(msg))
      return result('offline','SSH 当前连不上，请检查电脑地址和网络');
    return result('unknown','SSH 未确认，请检查网络、登录权限和远端 shell',true);
  }
  const checks = new Map();
  function remoteInventory(machine) {
    const key = JSON.stringify([machine.ssh_target,machine.port,machine.key_path]);
    if (checks.has(key)) return checks.get(key);
    const script = remotePath + builtins.map(({command:[cli]}) =>
      'if command -v ' + cli + ' >/dev/null 2>&1; then echo PD_' + cli +
      '=found; else echo PD_' + cli + '=missing; fi').join('\n');
    const query = check('ssh',sshArgs(machine,script),9000);
    checks.set(key,query);
    query.finally(()=>checks.delete(key));
    return query;
  }

  async function probe(agent,machine=null) {
    const cli = agent.command[0];
    const builtin = builtins.find(a => a.command[0] === cli && (machine || a.id === agent.id));
    const prior = outcomes.get(keyFor(agent,machine));
    const recent = prior && Date.now() < prior.until ? prior.hint : null;
    if (machine) {
      if (!builtin) return result('unconfigured','SSH 伙伴只支持内置命令');
      const {err,out,diagnostic} = await remoteInventory(machine);
      if (err?.code === 'ENOENT') return result('unconfigured','本机缺少 SSH 命令');
      if (err) return sshProblem(diagnostic);
      const signals = out.split(/\r?\n/);
      if (signals.includes('PD_'+cli+'=missing')) return noCli;
      if (!signals.includes('PD_'+cli+'=found')) return result('unknown','未能识别远程命令状态');
      return recent || unknown;
    }
    const binary = executable(cli);
    if (!binary) return noCli;
    if (!builtin) return recent || result('idle','自定义命令可执行，伙伴台内无任务');
    if (cli === 'claude' || cli === 'codex') {
      const args = cli === 'codex' ? ['login','status'] : ['auth','status'];
      const {err,out,diagnostic} = await check(binary[0],[...binary.slice(1),...args]);
      const text = out + '\n' + diagnostic;
      if (/"loggedIn"\s*:\s*false|not logged in|not signed in/i.test(text)) return signedOut;
      if (!err && /"loggedIn"\s*:\s*true|\blogged in\b/i.test(text)) return recent || signedIn;
    }
    return recent || unknown;
  }

  // Only fixed built-in argv travels in the SSH command. The prompt goes to stdin.
  // A private, per-run marker lets the original remote shell stop its own child,
  // without asking another SSH connection to kill a possibly reused PID.
  function launchRemote(builtin,nonce) {
    const cmd = builtin.command.map(quote).join(' ');
    return remotePath + [
      'umask 077',
      'job="$HOME/.partnerdeck/jobs/' + nonce + '"',
      'mkdir -p "$job" || exit 125',
      'trap \'rm -f "$job/stop"; rmdir "$job" 2>/dev/null || :\' EXIT',
      'test ! -f "$job/stop" || exit 130',
      'exec 3<&0',
      'if command -v setsid >/dev/null 2>&1; then',
      '  setsid ' + cmd + ' <&3 3<&- &',
      '  child=$!; target="-$child"',
      'else',
      '  ' + cmd + ' <&3 3<&- &',
      '  child=$!; target="$child"',
      'fi',
      'exec 3<&-',
      'terminate() {',
      '  trap "" HUP TERM INT',
      '  kill -TERM "$target" 2>/dev/null || :',
      '  sleep 1',
      '  kill -KILL "$target" 2>/dev/null || :',
      '  exit 130',
      '}',
      'trap terminate HUP TERM INT',
      'while kill -0 "$child" 2>/dev/null; do',
      '  test ! -f "$job/stop" || terminate',
      '  sleep 1',
      'done',
      'wait "$child"; exit $?'
    ].join('\n');
  }
  function failure(code,msg,machine) {
    if (machine && code === 255) return sshProblem(msg);
    if (code === 'ENOENT' || code === 127) return noCli;
    if (/not logged in|not signed in|authentication required|invalid api key|login required|credentials?.{0,20}expired|unauthorized\b/i.test(msg))
      return result('unavailable','认证失败，请在对应电脑检查登录和授权');
    if (/insufficient_quota|quota exceeded|usage limit|credits? exhausted/i.test(msg))
      return result('unavailable','当前额度不足，请在对应电脑检查额度');
    if (/\b429\b|too many requests|rate.limit/i.test(msg))
      return result('unavailable','当前限流，请稍后再试');
    if (code === 'EACCES' || code === 'EPERM')
      return result('unavailable','没有执行权限，请检查程序或工作目录');
    return result('unknown','执行未完成，请查看输出或电脑终端',true);
  }
  function run(agent,machine,prompt,onOutput,tag) {
    const nonce = crypto.randomBytes(16).toString('hex');
    let child, done, stopping, finished=false;
    const abort = hint => ({
      done: Promise.resolve({ok:false,reason:hint.reason,status:hint.status}),
      stop: async()=> '未启动进程'
    });
    const key = keyFor(agent,machine);
    let feed = true;
    try {
      let file,args;
      if (machine) {
        const builtin = builtins.find(a => a.command[0] === agent.command[0]);
        if (!builtin) return abort(result('unconfigured','SSH 只支持内置伙伴'));
        file = 'ssh';
        args = sshArgs(machine,launchRemote(builtin,nonce));
      } else {
        const binary = executable(agent.command[0]);
        if (!binary) return abort(noCli);
        file = binary[0];
        args = [...binary.slice(1), ...agent.command.slice(1).map(arg => {
          if (!arg.includes('{prompt}')) return arg;
          feed = false;
          return arg.replaceAll('{prompt}',()=>prompt);
        })];
      }
      child = spawn(file,args,{cwd,env,detached:!win,windowsHide:true,stdio:'pipe',shell:false});
    } catch {
      return abort(result('unknown','命令未启动，请检查工作目录和命令参数',true));
    }
    done = new Promise(resolve => {
      let tail='', spawnError;
      function stream(buf) {
        tail = (tail + buf).slice(-5000);
        onOutput(buf);
      }
      child.stdout.setEncoding('utf8').on('data',stream);
      child.stderr.setEncoding('utf8').on('data',stream);
      child.stdin.on('error',()=>{}); // A CLI may exit without reading stdin.
      child.once('error',err=>{ spawnError = err.code; });
      child.once('close',(code,signal)=>{
        finished=true;
        if (stopping) return resolve({ok:false,reason:'已请求停止'});
        const ok = code === 0 && !spawnError;
        const hint = ok ? result('idle','最近执行成功，伙伴台内无任务')
                        : failure(spawnError || code,tail,machine);
        if (outcomes.size > 512) outcomes.delete(outcomes.keys().next().value);
        outcomes.set(key,{hint,until:Date.now()+(ok?120000:30000)});
        resolve(ok ? {ok:true} : {ok:false,status:hint.status,
          reason:hint.reason+(signal?' ('+signal+')':code>0?' (退出码 '+code+')':'')});
      });
      child.stdin.end(feed ? prompt + '\n' : undefined);
    });

    async function stopImpl() {
      if (finished || !child?.pid) return '进程已结束或未启动';
      const pid = child.pid;
      async function exited(ms) {
        let timer;
        await Promise.race([done,new Promise(resolve=>{timer=setTimeout(resolve,ms);})]);
        clearTimeout(timer);
        return finished;
      }
      let remoteNote='';
      if (machine) {
        try {
          const flag = 'umask 077; d="$HOME/.partnerdeck/jobs/' + nonce +
            '"; test -d "$d" && : > "$d/stop"';
          const {err} = await check('ssh',sshArgs(machine,flag),8000);
          if (!err && await exited(2800)) return '远程停止请求已送达，SSH 会话已结束';
          remoteNote = '已尝试远程停止，远端进程状态未确认';
        } catch { remoteNote = '远程停止未确认，请到对应电脑查看'; }
      }
      if (!finished) {
        if (win) {
          await check('taskkill.exe',['/PID',String(pid),'/T','/F'],4000);
        } else {
          try { process.kill(-pid,'SIGTERM'); } catch {}
          if (!await exited(1000)) {
            try { process.kill(-pid,'SIGKILL'); } catch {}
          }
        }
      }
      if (remoteNote) return remoteNote;
      return await exited(1200) ? '本机进程已停止' : '已请求停止，进程状态未确认';
    }
    return {done, stop:()=> (stopping ||= stopImpl())};
  }
  return {builtins,validateAgent,validateMachine,probe,run};
}


const runner = createRunners({cwd,clean});
const health = new Map(), probing = new Map(), active = new Map();
const statuses = new Set(['idle','busy','unavailable','offline','unknown','unconfigured']);
let closing = false;
function roster() {
  const all = new Map();
  for (const a of [...runner.builtins,...ledger.agents]) all.set(a.id,{agent:a, machine:null});
  for (const m of ledger.machines) {
    for (const a of runner.builtins) all.set(m.id + '.' + a.id, {agent:a, machine:m});
  }
  return all;
}
function observed(id,value,failedJob=false) {
  if (!roster().has(id)) return;
  health.set(id,{
    status:statuses.has(value.status) ? value.status : 'unknown',
    reason:clean(value.reason || '状态待确认').slice(0,240),
    can_dispatch:!!value.can_dispatch, checked_at:stamp(), failedJob
  });
}
async function probeOne(id, entry, manual) {
  if (active.has(id) || closing) return;
  if (probing.has(id)) return probing.get(id);
  const before = health.get(id);
  const p = (async () => {
    let h;
    try { h = await runner.probe(entry.agent, entry.machine); }
    catch { h = {status:'unknown',reason:'暂时读不到伙伴状态',can_dispatch:false}; }
    if (active.has(id) || health.get(id)!==before) return;
    // Executable presence alone must not clear a real runtime error.
    if (before?.failedJob && !manual && ['idle','unknown'].includes(h.status)) return;
    observed(id,h);
  })();
  probing.set(id,p);
  try { await p; } finally { probing.delete(id); }
}
async function probeAll(manual=false) {
  await Promise.all(Array.from(roster(),([id,entry])=>probeOne(id,entry,manual)));
}
function partner(id,entry) {
  const {agent,machine} = entry;
  const identity = {id,label:agent.label,machine:machine?.name || '本机',machine_id:machine?.id || null};
  const last = health.get(id);
  if (active.has(id)) return {...identity,status:'busy',reason:'正在执行任务，新任务会排队',can_dispatch:true,checked_at:stamp()};
  if (!last) return {...identity,status:'unknown',reason:'正在探测',can_dispatch:false,checked_at:null};
  const {failedJob,...data} = last;
  if (Date.now()-Date.parse(data.checked_at)>100000 && data.status !== 'unconfigured') {
    data.status='unknown'; data.reason='上次记录已过期 · ' + data.reason;
  }
  return {...identity,...data};
}
function snapshot() {
  const entries = roster();
  const partners = Array.from(entries,([id,entry])=>partner(id,entry));
  const machines = ledger.machines.map(({id,name,ssh_target,port})=>({id,name,ssh_target,port}));
  return {generated_at:stamp(),host,partners,machines,teams:ledger.teams,...(failedWrite?{warning:'账本未能保存'}:{})};
}
function finish(team) {
  if (team.status!=='running') return;
  if (team.branches.some(b=>b.status==='running'||b.status==='queued')) return;
  team.status = team.branches.some(b=>b.status==='failed')?'failed':'delivered';
  team.ended_at = stamp();
}
function output(b,text) {
  b.output_tail = clean((b.output_tail || '') + text).slice(-6000);
  later();
}
async function execute(team,b,entry) {
  const id=b.partner_id;
  const slot={team,b};
  active.set(id,slot);
  b.status='running'; b.started_at=stamp();
  let raw='';
  try {
    const prompt = [team.title, b.task===team.title?'':'你的分工：'+b.task,
      ...team.appends.map(x=>'追加：'+x)].filter(Boolean).join('\n\n');
    if (!save()) throw Error();
    slot.handle=runner.run(entry.agent,entry.machine,prompt,chunk=>{
      if(b.status!=='running') return;
      raw=(raw+String(chunk)).slice(-16384);
      b.output_tail=clean(raw).slice(-6000);
      later();
    }, uid('pd'));
    const result=await slot.handle.done;
    if (b.status==='stopped') return;
    b.status=result.ok?'done':'failed';
    if (!result.ok) {
      const reason=clean(result.reason || '执行失败');
      output(b,'\n'+reason);
      if(result.status) observed(id,{status:result.status,reason,can_dispatch:result.status==='unknown'},true);
    } else {
      observed(id,{status:'idle',reason:'上次执行成功，当前无占用',can_dispatch:true});
    }
  } catch {
    if (b.status!=='stopped') {
      b.status='failed'; output(b,'\n未能执行，请检查命令、工作目录或账本权限');
    }
  } finally {
    raw='';
    b.ended_at ||= stamp();
    finish(team);
    active.delete(id);
    save();
    if (!closing) setImmediate(pump);
  }
}
// FIFO per partner. Different partners start independently, even on different hosts.
function pump() {
  if (closing) return;
  const entries=roster();
  for (const team of [...ledger.teams].reverse()) {
    if (team.status!=='running') continue;
    for (const b of team.branches) {
      if (b.status!=='queued'||active.has(b.partner_id)) continue;
      const entry = entries.get(b.partner_id);
      if (!entry) {
        b.status='failed'; b.ended_at=stamp(); output(b,'找不到这位伙伴');
        finish(team); continue;
      }
      void execute(team,b,entry);
    }
  }
}
async function stop(team) {
  if (team.status!=='running') reject('任务已经结束',409);
  team.status='stopped'; team.ended_at=stamp();
  const attempts=[];
  for (const b of team.branches) {
    if (!['running','queued'].includes(b.status)) continue;
    const slot=active.get(b.partner_id);
    b.status='stopped'; b.ended_at=team.ended_at;
    if(slot?.b!==b || !slot.handle) continue;
    b.stop_note='已停止后续安排，正在请求进程退出';
    attempts.push((async()=>{
      try { b.stop_note=clean(await slot.handle.stop()) || '已发送停止请求'; }
      catch { b.stop_note='进程停止未确认，请在对应电脑核对'; }
      return b.label+' · '+b.stop_note;
    })());
  }
  save();
  const notes=await Promise.all(attempts);
  save();
  return notes.join('；') || '已取消排队';
}
function newTeam(body) {
  const title=field(body.title,'任务标题',4000);
  if(!Array.isArray(body.branches)||!body.branches.length) reject('请至少选一位伙伴');
  const seen=new Set(), available=roster();
  const branches=body.branches.map(input=>{
    const pid=input?.partner_id;
    if(!available.has(pid)) reject('未找到所选伙伴');
    if(seen.has(pid)) reject('同一组内请为每位伙伴指定一项分工');
    seen.add(pid);
    const p=partner(pid,available.get(pid));
    if (!p.can_dispatch && p.status!=='unknown') reject(p.label+' · '+p.reason,409);
    return {partner_id:pid, label:p.label, machine:p.machine,task:field(input.task||title,'分工'),
      status:'queued',output_tail:'',started_at:null,ended_at:null};
  });
  const team={id:uid('team'),title,status:'running',created_at:stamp(),branches,appends:[]};
  ledger.teams.unshift(team);
  if (!save()) { ledger.teams.shift(); reject('账本保存失败，本次没有派发',503); }
  setImmediate(pump);
  return team;
}
async function route(method,url,body) {
  if (method==='GET' && url==='/api/state') return snapshot();
  if(method==='POST' && url==='/api/probe') {await probeAll(true); return snapshot();}
  if(method==='POST' && url==='/api/teams') return {ok:true,team:newTeam(body)};
  const action=/^\/api\/teams\/([a-zA-Z0-9_-]+)\/(append|stop|accept)$/.exec(url);
  if (method==='POST' && action) {
    const t=ledger.teams.find(item=>item.id===action[1]);
    if (!t) reject('找不到这条任务',404);
    if (action[2]==='stop') return {ok:true,note:await stop(t),team:t};
    if(action[2]==='accept') {
      if (!['delivered','accepted'].includes(t.status)) reject('只有已交付的任务可以通过',409);
      t.status='accepted'; t.accepted_at ||= stamp(); commit();
      return {ok:true,team:t};
    }
    if(!['running','delivered'].includes(t.status)) reject('该任务已经结束',409);
    const text=field(body.text,'追加内容');
    t.appends.push(text);
    const queued=t.branches.filter(b=>b.status==='queued').length;
    const note=queued?'已记下，未启动的 '+queued+' 个分支将收到追加。已启动分支不会中途插入。':'已记下，已启动的 CLI 不会收到中途输入。';
    commit(); return {ok:true,note,team:t};
  }
  if(method==='POST' && url==='/api/agents') {
    let a;
    try { a=runner.validateAgent(body); } catch(e){ reject(clean(e.message)); }
    if (roster().has(a.id)) reject('伙伴 ID 已存在',409);
    if(JSON.stringify(a)!==JSON.stringify(JSON.parse(JSON.stringify(a),(k,v)=>typeof v==='string'?clean(v):v))) reject('命令中不能保存密钥或令牌');
    ledger.agents.push(a); commit();
    const entry={agent:a,machine:null};
    await probeOne(a.id,entry,true);
    return {ok:true,partner:partner(a.id,entry)};
  }
  if(method==='POST' && url==='/api/machines') {
    let values;
    try { values=runner.validateMachine(body); } catch(e){ reject(clean(e.message)); }
    if (ledger.machines.some(m=>m.name===values.name || (m.ssh_target===values.ssh_target && m.port===values.port))) reject('这台电脑已经登记',409);
    const m={...values,id:uid('machine')};
    ledger.machines.push(m); commit();
    setImmediate(()=>void probeAll());
    return {ok:true,id:m.id,machine:{id:m.id,name:m.name,ssh_target:m.ssh_target,port:m.port}};
  }
  const drop=/^\/api\/machines\/([a-zA-Z0-9_-]+)$/.exec(url);
  if(method==='DELETE' && drop) {
    const m=ledger.machines.find(m=>m.id===drop[1]);
    if(!m) reject('找不到这台电脑',404);
    const prefix=m.id+'.';
    if (ledger.teams.some(t=>t.status==='running' && t.branches.some(b=>b.partner_id.startsWith(prefix)&&['running','queued'].includes(b.status)))) reject('这台电脑仍有任务',409);
    ledger.machines=ledger.machines.filter(x=>x!==m);
    for(const id of health.keys()) if(id.startsWith(prefix)) health.delete(id);
    commit(); return {ok:true};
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
  function send(status,data) {
    if(res.destroyed||res.headersSent) return;
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(JSON.stringify(data));
  }
  try {
    const url=req.url.split('?')[0];
    if(req.method==='GET' && url==='/api/ping') return send(200,{ok:true,...host,time:stamp()});
    if(!authorized(req)) return send(401,{ok:false,error:'unauthorized'});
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
  console.log('\n  伙伴台  /  Partner Deck  '+version+'    ·    '+host.name);
  console.log('  1  保持本窗口开启，手机和电脑连接同一可信网络或 Tailscale');
  console.log('  2  手机安装「伙伴台」，打开配对页');
  console.log('  3  扫下方二维码，或复制配对串。仅限本人使用，勿转发、截图或映射到公网。');
  const ips=[...new Set(Object.values(os.networkInterfaces()).flat()
    .filter(n=>n && n.family==='IPv4' && !n.internal && !n.address.startsWith('169.254.')).map(n=>n.address))];
  const tail=ip=>/^100\./.test(ip)&&Number(ip.split('.')[1])>=64&&Number(ip.split('.')[1])<128;
  const rank=ip=>/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(ip)?0:tail(ip)?1:2;
  ips.sort((a,b)=>rank(a)-rank(b));
  if(!ips.length) ips.push('127.0.0.1');
  const link=ip=>'partnerdeck://pair?'+new URLSearchParams({host:ip,port:String(port),token,name:host.name}).toString();
  for(const ip of ips) {
    console.log('\n  '+(tail(ip)?'Tailscale':ip==='127.0.0.1'?'仅本机': '直连')+'    http://'+ip+':'+port);
    if(process.stdout.isTTY) console.log(link(ip));
  }
  if(!process.stdout.isTTY) {
    console.log('  非交互模式已隐藏配对串，请在本人终端运行以配对。'); return;
  }
  const code=String(crypto.createHash('sha256').update(token).digest().readUInt32BE(0)%1000000).padStart(6,'0');
  console.log('\n  配对码  '+code+'  ·  仅供核对  ·  Ctrl+C 退出\n');
  const qr=pairingQR(link(ips[0]));
  if(qr) console.log('  扫码连接 '+ips[0]+'\n'+qr);
}
let timer;
server.listen(port,'0.0.0.0',()=>{
  // Never replay an old CLI after a host crash.
  for(const t of ledger.teams) if(t.status==='running') {
    for(const b of t.branches) if(['queued','running'].includes(b.status)) {
      b.status='failed'; b.ended_at=stamp();
      output(b,'\n电脑端重启，原进程状态未知，未重复派发。');
    }
    finish(t);
  }
  if(!save()) { console.error('无法保存状态，请检查目录权限'); server.close(); process.exitCode=1; return; }
  intro();
  void probeAll();
  timer=setInterval(()=>void probeAll(),45000);
});
async function shutdown() {
  if(closing) return;
  closing=true; clearInterval(timer); server.close();
  const end=setTimeout(()=>{save();process.exit(0);},5000);
  await Promise.allSettled(ledger.teams.filter(t=>t.status==='running').map(t=>stop(t)));
  server.closeAllConnections();
  clearTimeout(end);
  save();
  process.exit(0);
}
process.on('SIGTERM',shutdown);
process.on('SIGINT',shutdown);

