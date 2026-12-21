// dsh-agent-workbench — local Agent workbench plugin for DeepSeek Harness (DSH).
//
// Zero dependencies, zero cloud: a JSON ledger on this computer, discovery of
// local agent CLIs, team dispatch by spawning those CLIs, model-facing tools
// (create a team in one sentence from DSH chat), and a self-contained
// workbench page served by this plugin (partner wall + task cards + teaming).
//
// Cross-machine teaming (0.2.0): register another computer you own by SSH
// target (same Wi-Fi or Tailscale, still no cloud server). Its agent CLIs are
// probed over SSH and join the same partner wall; a team can mix local and
// remote partners, remote branches run over SSH and report back to the same
// task card. Only key *paths* are stored, never key material.
//
// Proactive guidance (0.3.0): first run enters onboarding — probe this
// computer, report who was found, ask about other computers, three short
// steps on the page. Tool descriptions carry trigger rules so the DSH model
// adds a machine/agent the moment the user mentions one, and every status
// reply ends with next_steps. ~/.ssh/config aliases are recommended as
// candidate machines, never added without the user saying so.
//
// Copy-code machine joining (0.4.0): when the user has another computer but
// does not know its SSH address, the plugin generates a dedicated key pair
// locally for that user (never bundled or preset) and hands over a short
// PowerShell / shell snippet to paste on the other computer. The snippet
// enables SSH, installs only the public key, and prints one connection line
// to send back; registration then probes the machine as usual.
//
// Plugin shape follows the bundles already installed in the wild:
// package.json declares dsh.bundle.patch, cordis.patch.yml inserts this
// entry, and the entry exports name / inject / apply(ctx, config).
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { LAUNCH_HTML, PAGE_HTML } from './page.mjs';
import { createPhoneChat } from './chat.mjs';
import { readLocalHostToken, redactText } from './presentation.mjs';

export const name = 'agent-workbench';
export const inject = ['tools'];

// ---------------------------------------------------------------------------
// Known local agent CLIs. `dispatch` is the headless command template used to
// hand a task to that agent: "{prompt}" in an argument is replaced by the
// task text; without a placeholder the prompt is written to stdin.
// dispatch: null = discovered and shown, but not auto-dispatched until the
// user registers a command template they trust (workbench_register_agent).
// ---------------------------------------------------------------------------
export const KNOWN_AGENTS = [
  { id: 'claude-code', label: 'Claude Code', bin: 'claude', dispatch: ['claude', '-p', '{prompt}'] },
  { id: 'codex', label: 'Codex', bin: 'codex', dispatch: ['codex', 'exec', '--skip-git-repo-check', '-'] },
  { id: 'gemini', label: 'Gemini CLI', bin: 'gemini', dispatch: ['gemini', '-p', '{prompt}'] },
  { id: 'opencode', label: 'OpenCode', bin: 'opencode', dispatch: ['opencode', 'run', '{prompt}'] },
  { id: 'agy', label: 'Antigravity CLI (agy)', bin: 'agy', dispatch: null },
  { id: 'aider', label: 'Aider', bin: 'aider', dispatch: null },
  { id: 'dsh', label: 'DeepSeek Harness (本机 DSH)', bin: 'dsh', dispatch: null },
  { id: 'ollama', label: 'Ollama (本地模型)', bin: 'ollama', dispatch: null },
];

const nowIso = () => new Date().toISOString();
const uid = (prefix) => `${prefix}_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
const tail = (s, n = 4000) => (s.length > n ? '…' + s.slice(-n) : s);
const slugify = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
// Quote one argument for a POSIX sh remote command line.
const shQuote = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
// Quote one argument for a PowerShell script (single-quoted, '' escapes ').
const psQuote = (s) => `'${String(s).replaceAll("'", "''")}'`;
// PowerShell -EncodedCommand payload: sidesteps cmd.exe quoting on Windows SSH.
const psEncoded = (script) => Buffer.from(script, 'utf16le').toString('base64');
const isCodex = (bin) => /(?:^|[\\/])codex(?:\.exe|\.cmd|\.bat)?$/i.test(bin);

// Keep only a verdict, never the raw login response (it may describe an account).
function codexLogin({ ok, out }) {
  if (/not logged in|not signed in|login required|credentials? expired|unauthorized/i.test(out)) return 'out';
  return ok && /^\s*logged in\b/im.test(out) ? 'in' : 'unknown';
}

function setCodexStatus(agent, login) {
  if (login === 'in') return;
  agent.can_accept = false;
  agent.status = login === 'out' ? 'unavailable' : 'unknown';
  agent.reason = login === 'out' ? '未登录，请在对应电脑运行 codex login' : '登录未确认';
}

function findOnPath(bin, env = process.env) {
  if (bin.includes('/') || bin.includes('\\')) {
    try { fs.accessSync(bin, fs.constants.X_OK); return bin; } catch { return null; }
  }
  const dirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext.toLowerCase());
      try { fs.accessSync(candidate, fs.constants.X_OK); return candidate; } catch { /* keep looking */ }
    }
  }
  return null;
}

function runCapture(argv, { cwd, input = '', timeoutMs = 3000, env = process.env, stdoutOnly = false } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { cwd, env, shell: false, windowsHide: true });
    } catch (err) {
      resolve({ ok: false, code: null, out: '', error: String(err?.message || err) });
      return;
    }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    const done = (result) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
    child.stdout?.on('data', (d) => { out = tail(out + d.toString(), 8000); });
    child.stderr?.on('data', (d) => { if (!stdoutOnly) out = tail(out + d.toString(), 8000); });
    child.on('error', (err) => done({ ok: false, code: null, out, error: String(err?.message || err) }));
    child.on('close', (code) => done({ ok: code === 0, code, out: out.trim() }));
    child.stdin?.on('error', () => {}); // peer exited before reading (EPIPE)
    if (input) child.stdin?.end(input); else child.stdin?.end();
  });
}

// ---------------------------------------------------------------------------
// Ledger: one JSON file, atomic replace. No cloud, no database server.
// ---------------------------------------------------------------------------
export function defaultStateDir() {
  return path.join(os.homedir(), '.dsh', 'agent-workbench');
}

class Ledger {
  constructor(stateDir) {
    this.dir = stateDir;
    this.file = path.join(stateDir, 'ledger.json');
    this.fresh = !fs.existsSync(this.file);
    this.data = { version: 3, agents: [], teams: [], machines: [], events: [], onboarding: null };
    fs.mkdirSync(stateDir, { recursive: true });
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (parsed && Array.isArray(parsed.agents) && Array.isArray(parsed.teams)) {
        this.data = { version: 3, events: [], machines: [], onboarding: null, ...parsed };
        if (!Array.isArray(this.data.machines)) this.data.machines = [];
      }
    } catch { /* first run or unreadable: start fresh, never crash the host */ }
    // First install (or pre-0.3 ledger with nothing set up yet): onboarding.
    if (!this.data.onboarding) {
      const untouched = this.data.machines.length === 0 && this.data.teams.length === 0
        && !this.data.agents.some((a) => a.source === 'manual');
      this.data.onboarding = (this.fresh || untouched)
        ? { started_at: nowIso(), skipped_machines: false, dismissed: false, completed_at: null }
        : { started_at: null, skipped_machines: true, dismissed: true, completed_at: nowIso() };
    }
  }
  save() {
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
  event(type, detail) {
    this.data.events.push({ at: nowIso(), type, detail: redactText(detail, [readLocalHostToken()]) });
    if (this.data.events.length > 500) this.data.events = this.data.events.slice(-500);
  }
}

// ---------------------------------------------------------------------------
// Copy-code machine joining. The dedicated key pair is generated on this
// user's computer on first use and stored only in their state directory.
// Nothing key-like is bundled with the plugin or written to the ledger.
// ---------------------------------------------------------------------------
const JOIN_KEY_COMMENT = 'dsh-agent-workbench';

function sshWireString(value) {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

function opensshEd25519PublicKey(rawPublicKey) {
  const blob = Buffer.concat([
    sshWireString('ssh-ed25519'),
    sshWireString(rawPublicKey),
  ]);
  return `ssh-ed25519 ${blob.toString('base64')} ${JOIN_KEY_COMMENT}`;
}

function opensshEd25519PrivateKey(seed, rawPublicKey) {
  const check = randomBytes(4);
  let privateSection = Buffer.concat([
    check, check,
    sshWireString('ssh-ed25519'),
    sshWireString(rawPublicKey),
    sshWireString(Buffer.concat([seed, rawPublicKey])),
    sshWireString(JOIN_KEY_COMMENT),
  ]);
  const paddingLength = (8 - (privateSection.length % 8)) % 8;
  if (paddingLength) {
    privateSection = Buffer.concat([
      privateSection,
      Buffer.from(Array.from({ length: paddingLength }, (_, i) => i + 1)),
    ]);
  }
  const keyCount = Buffer.alloc(4);
  keyCount.writeUInt32BE(1);
  const publicBlob = Buffer.concat([
    sshWireString('ssh-ed25519'),
    sshWireString(rawPublicKey),
  ]);
  const encoded = Buffer.concat([
    Buffer.from('openssh-key-v1\0'),
    sshWireString('none'),
    sshWireString('none'),
    sshWireString(''),
    keyCount,
    sshWireString(publicBlob),
    sshWireString(privateSection),
  ]).toString('base64');
  const lines = encoded.match(/.{1,70}/g) || [];
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines.join('\n')}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

function generateJoinKeyPairFiles(privatePath, publicPath, keygenBin) {
  const generated = spawnSync(keygenBin, [
    '-t', 'ed25519', '-N', '', '-C', JOIN_KEY_COMMENT, '-f', privatePath,
  ], { encoding: 'utf8', windowsHide: true });
  if (generated.status === 0 && fs.existsSync(privatePath) && fs.existsSync(publicPath)) return;

  // Fallback for a host without ssh-keygen: generate locally with Node's
  // crypto and serialize in OpenSSH format. Still per-user, never preset.
  for (const file of [privatePath, publicPath]) {
    try { fs.unlinkSync(file); } catch { /* no partial file */ }
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const rawPublicKey = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const seed = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
  fs.writeFileSync(privatePath, opensshEd25519PrivateKey(seed, rawPublicKey), { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(publicPath, `${opensshEd25519PublicKey(rawPublicKey)}\n`, { mode: 0o644, flag: 'wx' });
}

export function windowsJoinCode(publicKey) {
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    '  [Console]::OutputEncoding = [Text.Encoding]::UTF8',
    '  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()',
    '  $principal = New-Object Security.Principal.WindowsPrincipal($identity)',
    '  $isElevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    "  $isAdminAccount = @($identity.Groups | ForEach-Object { $_.Value }) -contains 'S-1-5-32-544'",
    '  $service = Get-Service -Name sshd -ErrorAction SilentlyContinue',
    '  if ($isElevated) {',
    "    $capability = Get-WindowsCapability -Online -Name 'OpenSSH.Server*' -ErrorAction SilentlyContinue | Select-Object -First 1",
    "    if (-not $service -and -not $capability) { throw '这台 Windows 没找到 OpenSSH 服务器组件，请更新 Windows 后重试。' }",
    "    if (-not $service -and $capability.State -ne 'Installed') {",
    "      Write-Host '正在安装 OpenSSH 服务器，可能要等几分钟…'",
    '      Add-WindowsCapability -Online -Name $capability.Name | Out-Null',
    '    }',
    '    Set-Service -Name sshd -StartupType Automatic',
    '    Start-Service -Name sshd',
    "    if (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue) {",
    "      Enable-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' | Out-Null",
    '    } else {',
    "      New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null",
    '    }',
    '  } elseif (-not $service) {',
    "    throw '请右键 PowerShell，选“以管理员身份运行”，再粘贴一次。'",
    "  } elseif ($service.Status -ne 'Running') {",
    "    try { Start-Service -Name sshd } catch { Write-Host '远程登录还没启动：请右键 PowerShell 以管理员身份运行，再粘贴一次。' }",
    '  }',
    `  $key = ${psQuote(publicKey)}`,
    '  if ($isAdminAccount -and -not $isElevated) {',
    "    throw '这个账号是管理员：请右键 PowerShell，选“以管理员身份运行”，再粘贴一次。'",
    '  }',
    '  if ($isAdminAccount) {',
    "    $keyDir = Join-Path $env:ProgramData 'ssh'",
    "    $keyFile = Join-Path $keyDir 'administrators_authorized_keys'",
    '  } else {',
    "    $keyDir = Join-Path $HOME '.ssh'",
    "    $keyFile = Join-Path $keyDir 'authorized_keys'",
    '  }',
    '  New-Item -ItemType Directory -Path $keyDir -Force | Out-Null',
    '  if (-not (Test-Path $keyFile)) { New-Item -ItemType File -Path $keyFile -Force | Out-Null }',
    '  if (-not (Select-String -Path $keyFile -SimpleMatch $key -Quiet)) {',
    "    Add-Content -Path $keyFile -Value $key -Encoding ascii",
    '  }',
    '  if ($isAdminAccount) {',
    "    icacls $keyFile /inheritance:r /grant:r '*S-1-5-32-544:F' '*S-1-5-18:F' | Out-Null",
    '  } else {',
    '    $userSid = $identity.User.Value',
    "    icacls $keyDir /inheritance:r /grant:r \"*$userSid`:(OI)(CI)F\" '*S-1-5-32-544:F' '*S-1-5-18:F' | Out-Null",
    "    icacls $keyFile /inheritance:r /grant:r \"*$userSid`:F\" '*S-1-5-32-544:F' '*S-1-5-18:F' | Out-Null",
    '  }',
    '  $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |',
    "    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |",
    '    Select-Object -ExpandProperty IPAddress -Unique)',
    "  $tailscaleIp = @($ips | Where-Object { $_ -match '^100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.' }) | Select-Object -First 1",
    '  if (-not $tailscaleIp -and (Get-Command tailscale -ErrorAction SilentlyContinue)) {',
    '    $tailscaleIp = tailscale ip -4 2>$null | Select-Object -First 1',
    '  }',
    "  $lanIp = @($ips | Where-Object { $_ -ne $tailscaleIp -and ($_ -like '192.168.*' -or $_ -like '10.*' -or $_ -match '^172\\.(1[6-9]|2[0-9]|3[01])\\.') }) | Select-Object -First 1",
    '  if (-not $lanIp) { $lanIp = @($ips | Where-Object { $_ -ne $tailscaleIp }) | Select-Object -First 1 }',
    "  $machineName = $env:COMPUTERNAME -replace '[|\\r\\n]', '-'",
    "  $userName = $env:USERNAME -replace '[|\\r\\n]', '-'",
    "  Write-Host ''",
    "  Write-Host '好了。把下面这一整行发回工作台：'",
    '  Write-Host "WORKBENCH_JOIN|name=$machineName|user=$userName|lan=$lanIp|tailscale=$tailscaleIp|port=22"',
    '} catch {',
    "  Write-Host ('没成功：' + $_.Exception.Message)",
    "  Write-Host '把这句报错发回工作台。'",
    '}',
  ].join('\n');
}

export function posixJoinCode(publicKey) {
  return [
    "bash <<'WORKBENCH_JOIN_EOF'",
    `key=${shQuote(publicKey)}`,
    'mkdir -p "$HOME/.ssh"',
    'chmod 700 "$HOME/.ssh"',
    'touch "$HOME/.ssh/authorized_keys"',
    'chmod 600 "$HOME/.ssh/authorized_keys"',
    'grep -qxF "$key" "$HOME/.ssh/authorized_keys" 2>/dev/null || printf \'%s\\n\' "$key" >> "$HOME/.ssh/authorized_keys"',
    'os=$(uname -s)',
    'if [ "$os" = Darwin ]; then',
    '  if ! sudo systemsetup -setremotelogin on >/dev/null 2>&1; then',
    "    echo '请打开：系统设置 → 通用 → 共享 → 远程登录（打开它）。'",
    '  fi',
    'elif command -v systemctl >/dev/null 2>&1; then',
    '  sudo systemctl enable --now ssh 2>/dev/null || sudo systemctl enable --now sshd 2>/dev/null || echo \'没启动 SSH：请先安装 openssh-server，再运行一次。\'',
    'else',
    "  echo '没找到 systemctl：请手动开启 SSH 服务。'",
    'fi',
    "machine_name=$(hostname | tr '|\\r\\n' '-')",
    "user_name=$(id -un | tr '|\\r\\n' '-')",
    'tailscale_ip=$(tailscale ip -4 2>/dev/null | head -n 1)',
    "lan_ip=''",
    'if [ "$os" = Darwin ]; then',
    '  for iface in en0 en1 en2; do',
    '    lan_ip=$(ipconfig getifaddr "$iface" 2>/dev/null)',
    '    [ -n "$lan_ip" ] && break',
    '  done',
    'fi',
    'if [ -z "$lan_ip" ] && command -v ip >/dev/null 2>&1; then',
    "  lan_ip=$(ip -4 route show default 2>/dev/null | awk '{for (i=1;i<=NF;i++) if ($i==\"src\") {print $(i+1); exit}}')",
    'fi',
    'if [ -z "$lan_ip" ]; then lan_ip=$(hostname -I 2>/dev/null | awk \'{print $1}\'); fi',
    'if [ -z "$tailscale_ip" ]; then',
    "  tailscale_ip=$(hostname -I 2>/dev/null | tr ' ' '\\n' | grep -E '^100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.' | head -n 1)",
    'fi',
    'if [ "$lan_ip" = "$tailscale_ip" ]; then lan_ip=\'\'; fi',
    "printf '\\n好了。把下面这一整行发回工作台：\\n'",
    "printf 'WORKBENCH_JOIN|name=%s|user=%s|lan=%s|tailscale=%s|port=22\\n' \"$machine_name\" \"$user_name\" \"$lan_ip\" \"$tailscale_ip\"",
    'WORKBENCH_JOIN_EOF',
  ].join('\n');
}

export function parseConnectionLine(text) {
  const match = String(text || '').match(/WORKBENCH_JOIN\|([^\r\n]+)/);
  if (!match) throw new Error('没找到 WORKBENCH_JOIN 连接行，请把代码最后打印的整行发回来');
  const fields = {};
  for (const part of match[1].split('|')) {
    const eq = part.indexOf('=');
    if (eq > 0) fields[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  const host = fields.tailscale || fields.lan || '';
  const user = fields.user || '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(user)
    || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host)) {
    throw new Error('连接行里缺用户名或可用 IP，请确认代码已跑完，再把最后一整行发回来');
  }
  const port = Number(fields.port || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('连接行里的端口不对');
  return {
    label: fields.name || host,
    target: `${user}@${host}`,
    host,
    user,
    port,
    via: fields.tailscale ? 'tailscale' : 'lan',
  };
}

// ---------------------------------------------------------------------------
// Workbench core (also used directly by the smoke test, without DSH).
// ---------------------------------------------------------------------------
export function createWorkbench({ stateDir = defaultStateDir(), workspace = '', env = process.env, sshBin = 'ssh', homeDir = '', keygenBin = 'ssh-keygen', getController = () => null } = {}) {
  const ledger = new Ledger(stateDir);
  const running = new Map(); // branchId -> child process
  const talking = new Set();
  const workdir = workspace || process.cwd();
  const home = homeDir || env.HOME || os.homedir();

  const agentById = (id) => ledger.data.agents.find((a) => a.id === id);
  const teamById = (id) => ledger.data.teams.find((t) => t.id === id);
  const machineById = (id) => ledger.data.machines.find((m) => m.id === id);
  const isBusy = (agentId) => talking.has(agentId) || ledger.data.teams.some(
    (t) => t.branches.some((b) => b.agentId === agentId && b.status === 'running'));

  function ensureKnownAgents() {
    for (const known of KNOWN_AGENTS) {
      if (!agentById(known.id)) {
        ledger.data.agents.push({
          ...known, source: 'discovered', machineId: null, machineLabel: '本机',
          status: 'unknown', reason: '还没探测过',
          can_accept: false, evidence_at: null, version: null, path: null,
        });
      }
    }
  }
  ensureKnownAgents();
  // A pre-upgrade ledger may have inferred idle from --version alone.
  for (const a of ledger.data.agents) {
    if (isCodex(a.bin) && a.status === 'idle') setCodexStatus(a, 'unknown');
  }
  for (const m of ledger.data.machines) {
    if (m.status === 'online') m.last_online_at ||= m.evidence_at || nowIso();
  }

  // --- Proactive guidance -------------------------------------------------
  // Candidate machines from ~/.ssh/config: alias names only, recommended to
  // the user, never added silently. Wildcards and already-registered
  // targets are skipped.
  function sshConfigCandidates() {
    let text = '';
    try { text = fs.readFileSync(path.join(home, '.ssh', 'config'), 'utf8'); } catch { return []; }
    const registered = new Set(ledger.data.machines.flatMap((m) => [m.target, m.id]));
    const aliases = [];
    for (const line of text.split('\n')) {
      const match = line.match(/^\s*Host\s+(.+)$/i);
      if (!match) continue;
      for (const alias of match[1].trim().split(/\s+/)) {
        if (!alias || alias.includes('*') || alias.includes('?') || alias.startsWith('!')) continue;
        if (registered.has(alias) || aliases.includes(alias)) continue;
        aliases.push(alias);
      }
    }
    return aliases.slice(0, 8).map((alias) => ({ alias, target: alias }));
  }

  function guide() {
    const ob = ledger.data.onboarding || {};
    const local = ledger.data.agents.filter((a) => !a.machineId);
    const probed = local.some((a) => a.evidence_at);
    const localReady = local.filter((a) => a.can_accept);
    const found = local.filter((a) => a.path);
    const connected = ledger.data.machines.filter((m) => m.last_online_at);
    const skipped = !ledger.data.machines.length && !!ob.skipped_machines;
    const steps = [
      {
        id: 'local', label: '本机伙伴', done: probed,
        hint: !probed ? '正在探测…'
          : localReady.length ? `${localReady.map((a) => a.label).join('、')} 可接活`
            : found.length ? '装了但还不能派活，看下一步'
              : '没找到 Agent CLI，先装一个（如 Claude Code）',
      },
      {
        id: 'machines', label: '添加其他机器',
        done: connected.length > 0 || skipped,
        hint: connected.length ? `已连通过 ${connected.map((m) => m.label).join('、')}`
          : ledger.data.machines.length ? '已登记，待首次连通'
          : skipped ? '只有这台，随时可加'
            : '还有别的电脑？复制代码到那台运行',
      },
      {
        id: 'team', label: '组队派活', done: ledger.data.teams.length > 0,
        hint: ledger.data.teams.length ? '已组过队' : '选伙伴，一句话派活',
      },
    ];
    const complete = steps.every((s) => s.done);
    const active = !ob.dismissed && !complete;
    if (ob.started_at && complete !== !!ob.completed_at) {
      ob.completed_at = complete ? nowIso() : null;
      ledger.save();
    }
    return { active, steps, candidates: sshConfigCandidates(), next_steps: nextSteps(steps) };
  }

  function nextSteps(steps = null) {
    const out = [];
    const agents = ledger.data.agents;
    const ready = agents.filter((a) => a.can_accept);
    const candidates = sshConfigCandidates();
    if (ledger.data.machines.length === 0 && !ledger.data.onboarding?.skipped_machines) {
      out.push(candidates.length
        ? `问是否添加 SSH 别名 ${candidates.map((c) => c.alias).join('、')}，同意后用 workbench_add_machine`
        : '问还有别的电脑吗？有就按系统提供加入代码，无则 workbench_guide(skip_machines)');
    }
    for (const m of ledger.data.machines.filter((x) => x.status === 'offline')) {
      out.push(`请确认 ${m.label} 开机联网后重新探测`);
    }
    if (agents.some((a) => a.path && !a.dispatch && a.status !== 'offline'))
      out.push('有工具待登记派活命令，可用 workbench_register_agent');
    if (agents.some((a) => a.status === 'unavailable' || (isCodex(a.bin) && a.status === 'unknown')))
      out.push('在对应电脑处理后重新探测');
    if (ready.length === 0 && !out.length) {
      out.push('还没有可接活的伙伴：引导用户装一个 Agent CLI（如 Claude Code / Codex），或登记已有工具');
    }
    if (ready.length && ledger.data.teams.length === 0) {
      out.push('让用户一句话说任务即可组队');
    }
    return out.slice(0, 4);
  }

  function guideAction(action) {
    const ob = ledger.data.onboarding;
    if (action === 'skip_machines') ob.skipped_machines = true;
    else if (action === 'dismiss') ob.dismissed = true;
    else if (action === 'restart') {
      ledger.data.onboarding = { started_at: nowIso(), skipped_machines: false, dismissed: false, completed_at: null };
    } else throw new Error(`未知指引动作：${action}（skip_machines / dismiss / restart）`);
    ledger.event('guide', action);
    ledger.save();
    return guide();
  }

  // --- SSH plumbing -------------------------------------------------------
  // BatchMode: never hang waiting for a password prompt nobody can see.
  // accept-new: first connect records the host key, later changes refuse.
  function sshArgs(machine, remoteCommand) {
    const args = [];
    if (machine.sshConfig) args.push('-F', machine.sshConfig);
    if (machine.port && Number(machine.port) !== 22) args.push('-p', String(machine.port));
    if (machine.identityFile) args.push('-i', machine.identityFile, '-o', 'IdentitiesOnly=yes');
    if (machine.jump) args.push('-J', machine.jump);
    args.push('-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
      '-o', 'StrictHostKeyChecking=accept-new', machine.target, remoteCommand);
    return args;
  }
  const runSsh = (machine, remoteCommand, opts = {}) =>
    runCapture([sshBin, ...sshArgs(machine, remoteCommand)], { cwd: workdir, env, ...opts });

  async function probeAgent(agent) {
    if (agent.machineId) { // remote partner: probe its whole machine
      const machine = machineById(agent.machineId);
      if (machine) await probeMachine(machine);
      return agentById(agent.id) || agent;
    }
    const bin = agent.dispatch?.[0] || agent.bin;
    const found = findOnPath(bin, env);
    if (!found) {
      agent.evidence_at = nowIso();
      agent.status = agent.source === 'manual' ? 'offline' : 'unconfigured';
      agent.reason = `本机 PATH 里没找到 ${bin}，装好或登记完整路径后重新探测`;
      agent.can_accept = false; agent.path = null; agent.version = null;
      return agent;
    }
    agent.path = found;
    const [probe, login] = await Promise.all([
      runCapture([found, '--version'], { cwd: workdir, env }),
      isCodex(bin) ? runCapture([found, 'login', 'status'], { cwd: workdir, env }) : null,
    ]);
    const busy = isBusy(agent.id);
    agent.evidence_at = nowIso();
    agent.version = probe.ok ? (probe.out.split('\n')[0] || '').slice(0, 80) : null;
    if (busy) {
      agent.status = 'busy'; agent.reason = '正在干活'; agent.can_accept = false;
    } else if (login && codexLogin(login) !== 'in') {
      setCodexStatus(agent, codexLogin(login));
    } else if (!probe.ok) {
      agent.status = 'unavailable';
      agent.reason = `${bin} 在本机但 --version 跑不通（可能未登录或损坏），处理后再探测`;
      agent.can_accept = false;
    } else if (!agent.dispatch) {
      agent.status = 'unconfigured';
      agent.reason = '已安装，尚未登记派活命令';
      agent.can_accept = false;
    } else {
      agent.status = 'idle';
      agent.reason = login ? '已登录' : '命令可用';
      agent.can_accept = true;
    }
    return agent;
  }

  let probing;
  function probeAll() {
    if (!probing) probing = probeRoster().finally(() => { probing = null; });
    return probing;
  }

  async function probeRoster() {
    await Promise.all([
      ...ledger.data.agents.filter((a) => !a.machineId).map((a) => probeAgent(a).catch(() => a)),
      ...ledger.data.machines.map((m) => probeMachine(m).catch(() => m)),
    ]);
    ledger.event('probe', `${ledger.data.agents.filter((a) => a.can_accept).length} 个伙伴可接活`);
    ledger.save();
    return snapshot();
  }

  // --- Remote machines ----------------------------------------------------
  function registerMachine({ id, label, target, port, identityFile, jump, sshConfig, workspace: machineWorkspace } = {}) {
    const cleanTarget = String(target || '').trim();
    // user@host, host, or an ~/.ssh/config alias. No leading '-' (would be
    // parsed as an ssh option), no spaces or shell characters.
    if (!/^[A-Za-z0-9][A-Za-z0-9._@-]*$/.test(cleanTarget)) {
      throw new Error('target 要写成 user@host、host 或 SSH 配置里的别名');
    }
    const cleanField = (value, field) => {
      const v = String(value || '').trim();
      if (/[\r\n]/.test(v)) throw new Error(`${field} 不能带换行`);
      return v;
    };
    const machineId = slugify(id) || slugify(label) || slugify(cleanTarget);
    if (!machineId) throw new Error('机器 id/label 不能空');
    const record = {
      id: machineId,
      label: String(label || machineId).trim(),
      target: cleanTarget,
      port: port ? Number(port) : 22,
      identityFile: cleanField(identityFile, 'identityFile'), // path only, never key material
      jump: cleanField(jump, 'jump'),
      sshConfig: cleanField(sshConfig, 'sshConfig'),
      workspace: cleanField(machineWorkspace, 'workspace'),
      os: null, status: 'unknown', reason: '刚登记，还没探测', evidence_at: null,
    };
    if (!Number.isInteger(record.port) || record.port < 1 || record.port > 65535) {
      throw new Error('port 要是 1-65535 的整数');
    }
    const existing = machineById(machineId);
    record.last_online_at = existing?.target === cleanTarget && existing.port === record.port
      ? existing.last_online_at || null : null;
    if (existing) Object.assign(existing, record); else ledger.data.machines.push(record);
    ledger.event('machine.register', `${machineId} ${cleanTarget}`);
    ledger.save();
    return machineById(machineId);
  }

  function removeMachine(id) {
    if (ledger.data.agents.some(a => a.machineId === id && isBusy(a.id))) {
      throw Object.assign(new Error('该电脑还有任务在运行'), { statusCode: 409 });
    }
    const before = ledger.data.machines.length;
    ledger.data.machines = ledger.data.machines.filter((m) => m.id !== id);
    if (ledger.data.machines.length === before) throw new Error(`没有这台机器：${id}`);
    ledger.data.agents = ledger.data.agents.filter((a) => a.machineId !== id);
    ledger.event('machine.remove', id);
    ledger.save();
    return { removed: id };
  }

  // Dedicated join key: generated here, on this user's computer, first time
  // copy-code joining is used. Private key stays in the state directory
  // (mode 600); only its path is handed to registration, never its content.
  function ensureJoinKey() {
    const identityFile = path.join(ledger.dir, 'join-key');
    const publicPath = `${identityFile}.pub`;
    fs.mkdirSync(ledger.dir, { recursive: true, mode: 0o700 });
    if (fs.existsSync(identityFile) && !fs.existsSync(publicPath)) {
      const derived = spawnSync(keygenBin, ['-y', '-f', identityFile], { encoding: 'utf8', windowsHide: true });
      if (derived.status !== 0 || !derived.stdout.trim()) {
        throw new Error('工作台的加入密钥不完整，请删除账本目录里的 join-key 后重试');
      }
      fs.writeFileSync(publicPath, `${derived.stdout.trim()} ${JOIN_KEY_COMMENT}\n`, { mode: 0o644 });
    }
    if (!fs.existsSync(identityFile)) {
      generateJoinKeyPairFiles(identityFile, publicPath, keygenBin);
      ledger.event('machine.join_key_created', 'local');
      ledger.save();
    }
    try { fs.chmodSync(identityFile, 0o600); } catch { /* Windows ACLs differ */ }
    const publicKey = fs.readFileSync(publicPath, 'utf8').trim();
    if (!/^ssh-ed25519 [A-Za-z0-9+/=]+(?: .*)?$/.test(publicKey)) {
      throw new Error('工作台的加入公钥格式不对，请删除账本目录里的 join-key 和 join-key.pub 后重试');
    }
    return { identityFile, publicKey };
  }

  function addMachineCode(platform = 'windows') {
    const normalized = String(platform || '').trim().toLowerCase();
    const isWindows = ['windows', 'win', 'powershell', 'ps'].includes(normalized);
    const isPosix = ['posix', 'mac', 'macos', 'linux', 'shell', 'sh', 'bash'].includes(normalized);
    if (!isWindows && !isPosix) throw new Error('platform 填 windows 或 mac/linux');
    const { identityFile, publicKey } = ensureJoinKey();
    return {
      platform: isWindows ? 'windows' : 'posix',
      code: isWindows ? windowsJoinCode(publicKey) : posixJoinCode(publicKey),
      identityFile,
      instruction: isWindows
        ? '在要加的 Windows 电脑上右键 PowerShell，选“以管理员身份运行”，整段粘贴运行；跑完把最后一行 WORKBENCH_JOIN 发回来。'
        : '在要加的 Mac/Linux 电脑上打开终端，整段粘贴运行（可能要输一次本机密码）；跑完把最后一行 WORKBENCH_JOIN 发回来。',
    };
  }

  function registerMachineFromConnectionLine(connectionLine, label = '') {
    const parsed = parseConnectionLine(connectionLine);
    const identityFile = path.join(ledger.dir, 'join-key');
    return registerMachine({
      label: label || parsed.label,
      target: parsed.target,
      port: parsed.port,
      identityFile: fs.existsSync(identityFile) ? identityFile : '',
    });
  }

  function remoteSpecs(machine) {
    const specs = KNOWN_AGENTS.map((k) => ({ id: `${machine.id}/${k.id}`, bin: k.bin, known: k }));
    for (const a of ledger.data.agents) {
      if (a.machineId === machine.id && a.source === 'manual') {
        specs.push({ id: a.id, bin: a.dispatch?.[0] || a.bin, known: null });
      }
    }
    return specs;
  }

  function posixProbeScript(specs) {
    const lines = [
      'probe_one() {',
      '  case "$2" in */*) [ -x "$2" ] && p="$2" || p="" ;; *) p=$(command -v "$2" 2>/dev/null || true) ;; esac',
      '  if [ -n "$p" ]; then',
      '    v=$("$p" --version </dev/null 2>&1 | head -n 1); login=unknown',
      '    if [ "$3" = codex ]; then',
      '      msg=$("$p" login status </dev/null 2>&1); ret=$?',
      '      if printf "%s" "$msg" | grep -Eiq "not (logged|signed) in|login required|unauthorized"; then login=out',
      '      elif [ "$ret" = 0 ] && printf "%s" "$msg" | grep -Eiq "^logged in( |$)"; then login=in; fi',
      '    fi',
      '    printf \'%s\\t%s\\t%s\\t%s\\n\' "$1" "$p" "$v" "$login"',
      '  else printf \'%s\\t\\t\\n\' "$1"; fi',
      '}',
      ...specs.map((s) => `probe_one ${shQuote(s.id)} ${shQuote(s.bin)} ${isCodex(s.bin) ? 'codex' : 'other'}`),
      'printf \'OS\\t%s\\n\' "$(uname -s 2>/dev/null || echo unknown)"',
    ];
    return lines.join('\n');
  }

  function windowsProbeScript(specs) {
    const pairs = specs.map((s) => `@(${psQuote(s.id)},${psQuote(s.bin)},${isCodex(s.bin) ? '$true' : '$false'})`).join(',');
    return [
      `$specs = @(${pairs})`,
      'foreach ($s in $specs) {',
      '  $c = Get-Command $s[1] -ErrorAction SilentlyContinue',
      '  if ($c) {',
      '    $v = (& $c.Source --version 2>&1 | Select-Object -First 1); $login = "unknown"',
      '    if ($s[2]) {',
      '      $msg = (& $c.Source login status 2>&1 | Out-String)',
      '      if ($msg -match "not (logged|signed) in|login required|unauthorized") { $login = "out" }',
      '      elseif ($LASTEXITCODE -eq 0 -and $msg -match "(?m)^Logged in( |$)") { $login = "in" }',
      '    }',
      '    "$($s[0])`t$($c.Source)`t$v`t$login"',
      '  }',
      '  else { "$($s[0])`t`t" }',
      '}',
      '"OS`tWindows"',
    ].join('\n');
  }

  function applyRemoteProbe(machine, specs, out) {
    const found = new Map();
    let osName = null;
    for (const line of out.split('\n')) {
      const [id, p, v, login] = line.replace(/\r$/, '').split('\t');
      if (id === 'OS') osName = (v || p || '').trim();
      else if (id) found.set(id, { path: (p || '').trim(), version: (v || '').trim(), login });
    }
    machine.os = osName && osName !== 'unknown' ? osName : machine.os;
    for (const spec of specs) {
      const hit = found.get(spec.id);
      let agent = agentById(spec.id);
      if (!agent) {
        if (!spec.known) continue;
        agent = {
          ...spec.known, id: spec.id, source: 'discovered',
          machineId: machine.id, machineLabel: machine.label,
          status: 'unknown', reason: '还没探测过', can_accept: false,
          evidence_at: null, version: null, path: null,
        };
        ledger.data.agents.push(agent);
      }
      agent.machineLabel = machine.label;
      agent.evidence_at = nowIso();
      const busy = isBusy(agent.id);
      if (!hit?.path) {
        agent.status = agent.source === 'manual' ? 'offline' : 'unconfigured';
        agent.reason = `${machine.label} 上没找到 ${spec.bin}，装好或登记完整路径后重新探测`;
        agent.can_accept = false; agent.path = null; agent.version = null;
      } else if (!busy && isCodex(spec.bin) && hit.login !== 'in') {
        agent.path = hit.path;
        agent.version = hit.version.slice(0, 80);
        setCodexStatus(agent, hit.login);
      } else if (!hit.version) {
        agent.status = 'unavailable';
        agent.reason = `${machine.label} 上的 ${spec.bin} 在但 --version 跑不通（可能未登录或损坏），处理后再探测`;
        agent.can_accept = false; agent.path = hit.path; agent.version = null;
      } else if (!agent.dispatch) {
        agent.status = 'unconfigured';
        agent.reason = '已安装，尚未登记派活命令';
        agent.can_accept = false; agent.path = hit.path; agent.version = hit.version.slice(0, 80);
      } else {
        agent.status = busy ? 'busy' : 'idle';
        agent.reason = busy ? '正在干活' : '命令可用';
        agent.can_accept = !busy; agent.path = hit.path; agent.version = hit.version.slice(0, 80);
      }
    }
  }

  async function probeMachine(machine) {
    const specs = remoteSpecs(machine);
    machine.evidence_at = nowIso();
    // POSIX first (macOS/Linux); Windows OpenSSH lands in cmd.exe where
    // `sh -s` fails, then fall back to an encoded PowerShell probe.
    let result = await runSsh(machine, 'sh -s', { input: posixProbeScript(specs), timeoutMs: 20000 });
    let windows = false;
    if (!(result.ok && /^OS\t/m.test(result.out))) {
      const ps = await runSsh(machine,
        `powershell -NoProfile -EncodedCommand ${psEncoded(windowsProbeScript(specs))}`,
        { timeoutMs: 20000 });
      if (ps.ok && /^OS\t/m.test(ps.out)) { result = ps; windows = true; }
    }
    if (result.ok && /^OS\t/m.test(result.out)) {
      machine.status = 'online';
      machine.last_online_at = nowIso();
      machine.os = windows ? 'Windows' : machine.os;
      machine.reason = `SSH 可达（${machine.target}）`;
      applyRemoteProbe(machine, specs, result.out);
      if (windows) machine.os = 'Windows';
    } else {
      // Unreachable is offline with the reason, never fake idle.
      const detail = tail((result.out || result.error || 'SSH 无回应').trim(), 300);
      machine.status = 'offline';
      machine.reason = `SSH 连不上 ${machine.target}：${detail}`;
      for (const a of ledger.data.agents) {
        if (a.machineId !== machine.id) continue;
        a.status = 'offline'; a.can_accept = false; a.evidence_at = nowIso();
        a.reason = `${machine.label} 连不上（${machine.target}），恢复后重新探测`;
      }
    }
    ledger.save();
    return machine;
  }

  function registerAgent({ id, label, command, machineId }) {
    if (!Array.isArray(command) || command.length === 0 || command.some((c) => typeof c !== 'string' || !c)) {
      throw new Error('command 必须是非空字符串数组，如 ["my-agent","run","{prompt}"]');
    }
    const machine = machineId ? machineById(machineId) : null;
    if (machineId && !machine) throw new Error(`没有这台机器：${machineId}（先登记机器）`);
    const baseId = slugify(id) || slugify(label) || slugify(command[0]);
    if (!baseId) throw new Error('id/label 不能空');
    const agentId = machine && !baseId.startsWith(`${machine.id}/`) ? `${machine.id}/${baseId}` : baseId;
    const existing = agentById(agentId);
    const record = {
      id: agentId, label: label || baseId, bin: command[0], dispatch: command,
      source: 'manual', machineId: machine?.id || null,
      machineLabel: machine?.label || '本机',
      status: 'unknown', reason: '刚登记，还没探测',
      can_accept: false, evidence_at: null, version: null, path: null,
    };
    if (existing) Object.assign(existing, record); else ledger.data.agents.push(record);
    ledger.event('agent.register', agentId);
    ledger.save();
    return agentById(agentId);
  }

  function removeAgent(id) {
    const before = ledger.data.agents.length;
    ledger.data.agents = ledger.data.agents.filter((a) => a.id !== id);
    if (ledger.data.agents.length === before) throw new Error(`没有这个伙伴：${id}`);
    ledger.event('agent.remove', id);
    ledger.save();
    return { removed: id };
  }

  function createTeam({ title, goal, members, tasks = [] }) {
    if (typeof title !== 'string' || !title.trim() || title.includes('\0')) throw new Error('title 不能为空或含 NUL');
    if (!Array.isArray(members) || members.length === 0) throw new Error('members 至少选一个伙伴');
    if (typeof goal === 'string' && goal.includes('\0')) throw new Error('请检查目标');
    if (!Array.isArray(tasks) || tasks.some(task => typeof task === 'string' && task.includes('\0'))) throw new Error('请检查分工');
    const branches = members.map((memberId, i) => {
      const agent = agentById(memberId);
      if (!agent) throw new Error(`没有这个伙伴：${memberId}（先探测或登记）`);
      return {
        id: uid('br'), agentId: memberId, label: agent.label,
        task: typeof tasks[i] === 'string' && tasks[i].trim() ? tasks[i] : '',
        machineId: agent.machineId || null, machineLabel: agent.machineLabel || '本机',
        status: 'pending', substate: null, notes: [], output_tail: '',
        started_at: null, finished_at: null, exit_code: null,
      };
    });
    const team = {
      id: uid('team'), title, goal: typeof goal === 'string' ? goal : '',
      status: 'draft', substate: null, branches,
      created_at: nowIso(), updated_at: nowIso(),
    };
    ledger.data.teams.unshift(team);
    ledger.event('team.create', team.id);
    ledger.save();
    return team;
  }

  function branchPrompt(team, branch, extraNote) {
    const mates = team.branches.filter((b) => b.id !== branch.id)
      .map((b) => (b.machineId ? `${b.label}（在 ${b.machineLabel}）` : b.label)).join('、');
    const notes = branch.notes.map((n) => `- ${n.text}`).join('\n');
    return [
      `你正在一个 Agent 小组里干活。小组任务：${team.title}`,
      team.goal ? `目标：${team.goal}` : '',
      mates ? `队友：${mates}（各干各的分工，你只做自己这份并汇报结果）` : '',
      branch.task && branch.task !== team.title ? `你的分工：${branch.task}` :
        `你的分工：完成小组任务中适合 ${branch.label} 的部分；做完用几句话汇报做了什么、产出在哪、还剩什么。`,
      notes ? `补充说明：\n${notes}` : '',
      extraNote ? `最新追加：${extraNote}` : '',
    ].filter(Boolean).join('\n');
  }

  // Remote branch: spawn ssh locally; the partner CLI runs on its machine.
  // A pidfile on the remote side lets stopTeam kill the real process, not
  // just the local ssh. {prompt} is shell-quoted (POSIX) or passed via an
  // env var decoded from base64 (Windows PowerShell); without a placeholder
  // the prompt rides ssh stdin straight into the CLI.
  function remoteDispatchArgv(machine, branch, agent, prompt) {
    const hasPlaceholder = agent.dispatch.some((arg) => arg.includes('{prompt}'));
    if (machine.os === 'Windows') {
      const psArg = (arg) => arg.split('{prompt}').map(psQuote).join(' + $env:WB_PROMPT + ')
        .replace(/^'' \+ /, '').replace(/ \+ ''$/, '') || "''";
      const script = [
        "$dir = Join-Path $HOME '.dsh-agent-workbench-pids'",
        'New-Item -ItemType Directory -Force $dir | Out-Null',
        `$PID | Out-File -Encoding ascii (Join-Path $dir ${psQuote(`${branch.id}.pid`)})`,
        machine.workspace ? `Set-Location ${psQuote(machine.workspace)}` : '',
        hasPlaceholder
          ? `$env:WB_PROMPT = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(prompt, 'utf8').toString('base64')}'))`
          : '',
        `& ${agent.dispatch.map(psArg).join(' ')}`,
        'exit $LASTEXITCODE',
      ].filter(Boolean).join('\n');
      return {
        argv: [sshBin, ...sshArgs(machine,
          `powershell -NoProfile -EncodedCommand ${psEncoded(script)}`)],
        stdin: hasPlaceholder ? '' : prompt,
      };
    }
    const argv = agent.dispatch.map((arg) => arg.replaceAll('{prompt}', () => prompt));
    const remoteCommand = [
      'mkdir -p "$HOME/.dsh-agent-workbench-pids"',
      `echo $$ > "$HOME/.dsh-agent-workbench-pids/${branch.id}.pid"`,
      machine.workspace ? `cd ${shQuote(machine.workspace)}` : '',
      `exec ${argv.map(shQuote).join(' ')}`,
    ].filter(Boolean).join(' && ');
    return {
      argv: [sshBin, ...sshArgs(machine, remoteCommand)],
      stdin: hasPlaceholder ? '' : prompt,
    };
  }

  // A phone conversation on another machine never falls back to local execution.
  async function remoteChat(id, text, history) {
    const a = agentById(id);
    const machine = a && machineById(a.machineId);
    if (!machine || machine.status !== 'online' || !a.can_accept || isBusy(id)) return;
    const prompt = [...history.map(m => (m.role === 'user' ? '用户：' : '助手：') + m.text), '用户：' + text].join('\n');
    const {argv, stdin} = remoteDispatchArgv(machine, {id:uid('chat')}, a, prompt);
    talking.add(id);
    a.status = 'busy'; a.can_accept = false; a.reason = '正在对话'; a.evidence_at = nowIso();
    try {
      const result = await runCapture(argv, { cwd: workdir, env, input: stdin, stdoutOnly:true, timeoutMs:180000 });
      if (result.ok) return result.out;
    } finally {
      talking.delete(id);
      a.status = 'unknown'; a.reason = '正在更新状态'; a.evidence_at = nowIso();
      void probeMachine(machine).catch(() => {});
    }
  }

  function dispatchBranch(team, branch, extraNote = '') {
    const agent = agentById(branch.agentId);
    if (!agent?.dispatch) throw new Error(`${branch.label} 还没登记派活命令，不能派活`);
    if (running.has(branch.id)) throw new Error(`${branch.label} 已经在跑了`);
    const prompt = branchPrompt(team, branch, extraNote);
    const machine = agent.machineId ? machineById(agent.machineId) : null;
    if (agent.machineId && !machine) throw new Error(`${branch.label} 的机器登记已删除，不能派活`);
    let child;
    let stdinText;
    if (machine) {
      const remote = remoteDispatchArgv(machine, branch, agent, prompt);
      stdinText = remote.stdin;
      child = spawn(remote.argv[0], remote.argv.slice(1), {
        cwd: workdir, env, shell: false, windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } else {
      const hasPlaceholder = agent.dispatch.some((arg) => arg.includes('{prompt}'));
      const argv = agent.dispatch.map((arg) => arg.replaceAll('{prompt}', () => prompt));
      stdinText = hasPlaceholder ? '' : prompt;
      child = spawn(argv[0], argv.slice(1), {
        cwd: workdir, env, shell: false, windowsHide: true,
        detached: process.platform !== 'win32',
      });
    }
    running.set(branch.id, child);
    branch.status = 'running'; branch.substate = null;
    branch.started_at = nowIso(); branch.finished_at = null; branch.exit_code = null;
    branch.output_tail = '';
    team.status = 'running'; team.updated_at = nowIso(); team.substate = null;
    delete team.accepted_at;
    agent.status = 'busy';
    agent.reason = machine ? `正在 ${machine.label} 上干活` : '正在干活';
    agent.can_accept = false; agent.evidence_at = nowIso();
    ledger.event('team.dispatch', `${team.id} -> ${branch.agentId}`);
    ledger.save();

    let out = '';
    const logSecrets = [readLocalHostToken()];
    const onData = (d) => {
      out = tail(out + d.toString());
      branch.output_tail = redactText(out, logSecrets);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (err) => onData(`\n[启动失败] ${err.message}`));
    child.on('close', (code) => {
      running.delete(branch.id);
      branch.exit_code = code;
      branch.finished_at = nowIso();
      if (branch.status === 'stopping') {
        branch.status = 'stopped'; branch.substate = null;
      } else if (code === 0) {
        branch.status = 'done'; branch.substate = 'awaiting_acceptance';
      } else {
        branch.status = 'failed'; branch.substate = null;
      }
      const a = agentById(branch.agentId);
      if (a) {
        a.evidence_at = nowIso();
        if (branch.machineId && code === 255 && branch.status !== 'stopped') {
          // ssh itself failed (255): the machine is unreachable, not idle.
          a.status = 'offline'; a.can_accept = false;
          a.reason = `${branch.machineLabel} 连不上（SSH 退出 255），恢复后重新探测`;
          const m = machineById(branch.machineId);
          if (m) { m.status = 'offline'; m.reason = `SSH 连不上 ${m.target}（派活时退出 255）`; m.evidence_at = nowIso(); }
        } else if (isBusy(a.id)) {
          a.status = 'busy'; a.can_accept = false; a.reason = '正在干活';
        } else if (isCodex(a.bin) && branch.status !== 'done') {
          setCodexStatus(a, codexLogin({ ok: false, out }));
        } else {
          a.status = 'idle';
          a.reason = '进程已结束';
          a.can_accept = !!a.dispatch;
        }
      }
      refreshTeamStatus(team);
      ledger.event('branch.finish', `${team.id} ${branch.agentId} -> ${branch.status}`);
      ledger.save();
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(stdinText || undefined);
    return branch;
  }

  function refreshTeamStatus(team) {
    const statuses = team.branches.map((b) => b.status);
    team.updated_at = nowIso();
    if (statuses.some((s) => s === 'running' || s === 'stopping')) {
      team.status = 'running';
      team.substate = statuses.includes('stopping') ? 'stop_requested' : null;
    } else if (statuses.every((s) => s === 'done')) {
      team.status = 'done'; team.substate = team.accepted_at ? 'accepted' : 'awaiting_acceptance';
    } else if (statuses.some((s) => s === 'failed')) {
      team.status = 'failed'; team.substate = null;
    } else if (statuses.some((s) => s === 'stopped')) {
      team.status = 'stopped'; team.substate = null;
    } else {
      team.status = 'draft'; team.substate = null;
    }
  }

  function acceptTeam(teamId) {
    const team = teamById(teamId);
    if (!team || team.status !== 'done') throw new Error('只有已交付的小组可以验收');
    if (!team.accepted_at) {
      team.accepted_at = team.updated_at = nowIso();
      team.substate = 'accepted';
      for (const branch of team.branches) branch.substate = 'accepted';
      ledger.event('team.accept', team.id);
      ledger.save();
    }
    return { team };
  }

  function dispatchTeam(teamId) {
    const team = teamById(teamId);
    if (!team) throw new Error(`没有这个小组：${teamId}`);
    const started = [];
    for (const branch of team.branches) {
      if (branch.status === 'running') continue;
      dispatchBranch(team, branch);
      started.push(branch.agentId);
    }
    if (started.length === 0) throw new Error('这个小组的伙伴都在跑了');
    return { team, started };
  }

  function appendToTeam(teamId, message, agentId = '', recordOnly = false) {
    const team = teamById(teamId);
    if (!team) throw new Error(`没有这个小组：${teamId}`);
    if (typeof message !== 'string' || !message.trim() || message.includes('\0')) throw new Error('追加内容不能为空或含 NUL');
    const targets = agentId ? team.branches.filter((b) => b.agentId === agentId) : team.branches;
    if (targets.length === 0) throw new Error(`小组里没有这个伙伴：${agentId}`);
    const results = [];
    for (const branch of targets) {
      branch.notes.push({ at: nowIso(), text: message });
      if (recordOnly || branch.status === 'running') {
        // Generic CLIs cannot take mid-run input; the note is on the ledger
        // and rides along on the next dispatch. Say so, don't pretend.
        results.push({ agentId: branch.agentId, delivered: 'queued', note: '正在跑，追加已记下，下次派活带上；想立刻生效先叫停再派' });
      } else {
        dispatchBranch(team, branch, message);
        results.push({ agentId: branch.agentId, delivered: 'redispatched', note: '已带着追加内容重新派活' });
      }
    }
    team.updated_at = nowIso();
    ledger.event('team.append', team.id);
    ledger.save();
    return { team, results, ...(recordOnly ? {note:'已记入任务卡，未重新派活。'} : {}) };
  }

  function stopTeam(teamId, agentId = '') {
    const team = teamById(teamId);
    if (!team) throw new Error(`没有这个小组：${teamId}`);
    const targets = agentId ? team.branches.filter((b) => b.agentId === agentId) : team.branches;
    const stopped = [];
    for (const branch of targets) {
      const child = running.get(branch.id);
      if (!child) continue;
      branch.status = 'stopping'; branch.substate = 'stop_requested';
      // Remote branch: killing local ssh alone may leave the CLI running on
      // its machine, so also kill by the pidfile written at dispatch.
      // Fire-and-forget; if the machine is unreachable the local ssh kill
      // still lands and the branch settles as stopped, but the remote
      // process may outlive it — the output tail says so.
      const machine = branch.machineId ? machineById(branch.machineId) : null;
      if (machine) {
        const killCommand = machine.os === 'Windows'
          ? `powershell -NoProfile -EncodedCommand ${psEncoded([
            `$p = Get-Content (Join-Path $HOME '.dsh-agent-workbench-pids\\${branch.id}.pid') -ErrorAction SilentlyContinue`,
            'if ($p) { taskkill /PID $p /T /F }',
          ].join('\n'))}`
          // Kill the whole remote process group (pid == pgid for an ssh
          // session command), so CLI children don't linger as orphans.
          : `p=$(cat "$HOME/.dsh-agent-workbench-pids/${branch.id}.pid" 2>/dev/null); kill -TERM -$p 2>/dev/null || kill $p 2>/dev/null; echo killed`;
        runSsh(machine, killCommand, { timeoutMs: 10000 }).then((r) => {
          if (!r.ok) {
            branch.output_tail = tail(`${branch.output_tail}\n[叫停] 远程 kill 没确认（${machine.label} 可能连不上），远程进程可能还在跑`);
            ledger.save();
          }
        }).catch(() => {});
      }
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM');
        else child.kill('SIGTERM');
      } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 3000).unref?.();
      stopped.push(branch.agentId);
    }
    refreshTeamStatus(team);
    ledger.event('team.stop', `${team.id} ${stopped.join(',')}`);
    ledger.save();
    return { team, stopped };
  }

  function snapshot() {
    return {
      meta: { generated_at: nowIso(), state_dir: ledger.dir, workspace: workdir },
      guide: guide(),
      machines: ledger.data.machines,
      agents: ledger.data.agents,
      teams: ledger.data.teams.slice(0, 50),
      events: ledger.data.events.slice(-30).reverse(),
    };
  }

  const wb = {
    probeAll, probeAgent, registerAgent, removeAgent,
    registerMachine, removeMachine, probeMachine,
    ensureJoinKey, addMachineCode, registerMachineFromConnectionLine,
    createTeam, dispatchTeam, appendToTeam, stopTeam, acceptTeam, snapshot,
    guide, guideAction, sshConfigCandidates,
    ledgerFile: ledger.file, stateDir: ledger.dir,
  };
  wb.chat = createPhoneChat({
    ledger, cwd: workdir, getController, remote:remoteChat,
    createTeam: (args) => workbenchTools(wb).find(t => t.name === 'workbench_create_team').execute(args, {}),
  });
  return wb;
}

// ---------------------------------------------------------------------------
// HTTP server: authenticated workbench page and JSON API on every binding.
// ---------------------------------------------------------------------------
const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'];
const isLoopback = (host) => LOOPBACK_HOSTS.includes(host) || host === '::ffff:127.0.0.1';
const urlHost = (host) => isIP(host) === 6 ? `[${host}]` : host;
const authority = (host, port) => `${urlHost(host)}${port === 80 ? '' : `:${port}`}`;
const defaultTokenFile = () => process.env.DSH_WORKBENCH_TOKEN_FILE || path.join(defaultStateDir(), 'token.txt');

function readToken(file) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size > 256 || (process.getuid && info.uid !== process.getuid())) {
      throw new Error('插件凭据文件须为当前用户所有的普通文件');
    }
    if ((info.mode & 0o777) !== 0o600) fs.fchmodSync(fd, 0o600);
    const token = fs.readFileSync(fd, 'utf8').trim();
    if (!/^(?:[a-f0-9]{36}|[a-f0-9]{64})$/.test(token)) {
      throw new Error('插件凭据文件格式无效，请确认路径或移走旧文件后重启');
    }
    return token;
  } finally {
    fs.closeSync(fd);
  }
}

export function ensureToken(file = defaultTokenFile()) {
  try {
    return readToken(file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stagingDir = fs.mkdtempSync(path.join(directory, '.token-'));
  const staged = path.join(stagingDir, 'token.txt');
  try {
    fs.writeFileSync(staged, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
    // Publish fully written contents without replacing another server's token.
    fs.linkSync(staged, file);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  } finally {
    if (fs.existsSync(staged)) fs.unlinkSync(staged);
    fs.rmdirSync(stagingDir);
  }
  return readToken(file);
}

function sameToken(candidate, expected) {
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function startServer(wb, { host = '127.0.0.1', port = 3087, tokenFile = defaultTokenFile() } = {}) {
  const token = ensureToken(tokenFile);
  const browserAccess = randomBytes(32).toString('hex');
  const browserSession = randomBytes(32).toString('hex');
  // Cookies ignore ports, so scope this one to an unguessable, process-local path.
  const viewPath = `/view/${randomBytes(16).toString('hex')}/`;
  const pageHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  const publicHost = new URL(`http://${urlHost(pageHost)}`).hostname.replace(/^\[|\]$/g, '');
  const allowedHosts = new Set();
  const sendJson = (res, code, value) => {
    const secrets = [token, browserAccess, browserSession, readLocalHostToken()].filter(Boolean);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value, (_key, item) => {
      if (typeof item !== 'string') return item;
      if (res.browserView) return redactText(item, secrets);
      return secrets.reduce((safe, secret) => safe.replaceAll(secret, '[已隐藏]'), item);
    }));
  };
  const sendHtml = (res, html) => {
    const nonce = randomBytes(16).toString('base64');
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    });
    res.end(html.replace('<script>', `<script nonce="${nonce}">`));
  };
  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > 1_000_000) return reject(new Error('请求太大'));
      chunks.push(chunk);
    });
    req.on('end', () => { try { resolve(bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('请求不是合法 JSON')); } });
    req.on('error', reject);
  });

  const server = createServer(async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    try {
      const requestHost = req.headers.host?.toLowerCase();
      if (req.headersDistinct.host?.length !== 1 || !allowedHosts.has(requestHost)) {
        return sendJson(res, 403, { error: '请求 Host 不受信任' });
      }
      const ownOrigin = new URL(`http://${requestHost}`).origin;
      const { origin, authorization, cookie } = req.headers;
      if (origin !== undefined && origin !== ownOrigin) {
        return sendJson(res, 403, { error: '请求 Origin 不受信任' });
      }
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) {
        return sendJson(res, 400, { error: '请求路径无效' });
      }
      const url = new URL(req.url, ownOrigin);
      if (url.origin !== ownOrigin) return sendJson(res, 400, { error: '请求路径无效' });
      const browser = url.pathname.startsWith(viewPath);
      res.browserView = browser;
      const pathname = browser ? url.pathname.slice(viewPath.length - 1) : url.pathname;
      const route = `${req.method} ${pathname}`;
      const bearer = /^Bearer (\S+)$/i.exec(authorization || '')?.[1] || '';
      if (!browser && route === 'GET /') return sendHtml(res, LAUNCH_HTML);
      if (!browser && route === 'POST /api/session') {
        if (origin !== ownOrigin || !sameToken(bearer, browserAccess)) {
          return sendJson(res, 401, { error: '请在 DSH 启动日志中重新打开工作台链接' });
        }
        res.setHeader('set-cookie', `dsh_workbench_session=${browserSession}; Path=${viewPath}; HttpOnly; SameSite=Strict`);
        return sendJson(res, 200, { page: viewPath });
      }
      if (browser) {
        const fetchSite = req.headers['sec-fetch-site'];
        if ((fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') ||
            (req.method !== 'GET' && origin !== ownOrigin)) {
          return sendJson(res, 403, { error: '请从工作台页面发起请求' });
        }
        const session = /(?:^|;\s*)dsh_workbench_session=([^;]*)/.exec(cookie || '')?.[1] || '';
        if (!sameToken(session, browserSession)) {
          return sendJson(res, 401, { error: '请在 DSH 启动日志中重新打开工作台链接' });
        }
      } else if (!sameToken(bearer, token)) {
        return sendJson(res, 401, { error: '需要有效的工作台凭据' });
      }
      const phone = !browser && req.headers['x-partner-deck'] === '1' && isLoopback(req.socket.remoteAddress) && !origin;
      const forClient = (state) => phone ? {...state, chat:wb.chat.state()} : state;
      if (route === 'GET /') {
        sendHtml(res, PAGE_HTML);
      } else if (route === 'GET /api/state') {
        sendJson(res, 200, forClient(wb.snapshot()));
      } else if (route === 'POST /api/chat' && phone) {
        sendJson(res, 200, wb.chat.send(await readBody(req)));
      } else if (route === 'POST /api/probe') {
        sendJson(res, 200, forClient(await wb.probeAll()));
      } else if (route === 'POST /api/guide') {
        const body = await readBody(req);
        wb.guideAction(body.action);
        sendJson(res, 200, wb.snapshot());
      } else if (route === 'POST /api/agents') {
        const body = await readBody(req);
        if (phone && wb.snapshot().agents.some(a => a.id === slugify(body.id))) {
          sendJson(res,409,{error:'伙伴编号已存在'}); return;
        }
        const agent = wb.registerAgent(body);
        await wb.probeAgent(agent);
        sendJson(res, 200, wb.snapshot());
      } else if (route === 'POST /api/agents/remove') {
        const body = await readBody(req);
        wb.removeAgent(body.id);
        sendJson(res, 200, wb.snapshot());
      } else if (route === 'POST /api/machines') {
        const body = await readBody(req);
        if (phone && wb.snapshot().machines.some(m => m.label === body.label ||
            (m.target === body.target && m.port === (body.port || 22)))) {
          sendJson(res,409,{error:'这台电脑已经登记'}); return;
        }
        const machine = wb.registerMachine(body);
        if (phone) void wb.probeMachine(machine).catch(() => {});
        else await wb.probeMachine(machine);
        sendJson(res, 200, wb.snapshot());
      } else if (route === 'POST /api/machines/code') {
        const body = await readBody(req);
        sendJson(res, 200, wb.addMachineCode(body.platform));
      } else if (route === 'POST /api/machines/from-line') {
        const body = await readBody(req);
        const machine = wb.registerMachineFromConnectionLine(body.connectionLine, body.label || '');
        await wb.probeMachine(machine);
        sendJson(res, 200, wb.snapshot());
      } else if (route === 'POST /api/machines/remove') {
        const body = await readBody(req);
        wb.removeMachine(body.id);
        sendJson(res, 200, wb.snapshot());
      } else if (route === 'POST /api/teams') {
        const body = await readBody(req);
        const team = wb.createTeam(body);
        if (body.dispatch !== false) wb.dispatchTeam(team.id);
        sendJson(res, 200, { team, state: wb.snapshot() });
      } else if (/^POST \/api\/teams\/[^/]+\/(append|stop|dispatch|accept)$/.test(route)) {
        const [, teamId, action] = pathname.split('/').slice(2);
        const body = await readBody(req);
        const result = action === 'append' ? wb.appendToTeam(teamId, body.message, body.agentId || '', phone && body.recordOnly)
          : action === 'stop' ? wb.stopTeam(teamId, body.agentId || '')
          : action === 'accept' ? wb.acceptTeam(teamId)
          : wb.dispatchTeam(teamId);
        sendJson(res, 200, { ...result, state: wb.snapshot() });
      } else {
        sendJson(res, 404, { error: '没有这个入口' });
      }
    } catch (err) {
      sendJson(res, err?.statusCode === 409 ? 409 : 400, { error: String(err?.message || err) });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const actualPort = server.address().port;
      for (const name of [...LOOPBACK_HOSTS, publicHost]) {
        allowedHosts.add(authority(name, actualPort));
        if (actualPort === 80) allowedHosts.add(`${urlHost(name)}:80`);
      }
      const url = `http://${authority(publicHost, actualPort)}/`;
      resolve({
        server,
        host,
        port: actualPort,
        url,
        pageUrl: `${url}#access=${browserAccess}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

// ---------------------------------------------------------------------------
// Model-facing tools: one sentence in DSH chat creates/dispatches a team.
// Plain JSON-Schema definitions (defineTool compiles to the same shape), so
// the plugin stays zero-dependency.
// ---------------------------------------------------------------------------
const str = (description) => ({ type: 'string', description });
const strArray = (description) => ({ type: 'array', description, items: { type: 'string' } });
const objParams = (properties, required = []) => ({
  type: 'object', additionalProperties: false, properties, required,
});
const textOut = {
  schema: objParams({ text: str('人话结果') }, ['text']),
  render: (_args, value) => [{ type: 'text', text: value.text }],
};
const STATUS_ZH = { idle: '空闲', busy: '忙碌', unavailable: '不可用', offline: '离线', unknown: '未知', unconfigured: '未配置' };

function summarize(wb, pageUrl) {
  const s = wb.snapshot();
  const groups = [{ id: null, label: '本机' }, ...(s.machines || [])];
  const unconfigured = s.agents.filter((a) => a.status === 'unconfigured').length;
  const agents = groups.map((g) => {
    if (g.id && g.status !== 'online') return `${g.label}（${g.id}） · ${g.reason}`;
    const members = s.agents.filter((a) => (a.machineId || null) === g.id && a.status !== 'unconfigured');
    if (!members.length && !g.id) return '';
    const head = g.id ? `${g.label}（${g.id}） · 已连通` : '本机';
    return [head, ...members.map((a) => {
      const state = a.can_accept ? '可接活' : STATUS_ZH[a.status] || '未知';
      const detail = !a.can_accept && a.status !== 'busy' && a.reason && a.reason !== state
        ? ' · ' + a.reason : '';
      return `- ${a.label}（${a.id}） · ${state}${detail}`;
    })].join('\n');
  }).filter(Boolean).join('\n');
  const wall = [agents, unconfigured ? `未配置 ${unconfigured} 位` : ''].filter(Boolean).join('\n');
  const teams = s.teams.slice(0, 10).map((t) =>
    `- [${t.id}] ${t.title}：${t.status}${t.substate ? `/${t.substate}` : ''}（${t.branches.map((b) => `${b.label}:${b.status}`).join('，')}）`).join('\n');
  const g = s.guide;
  const guideText = g?.active
    ? `\n\n上手指引（${g.steps.filter((x) => x.done).length}/3）：${g.steps.map((x) => `${x.done ? '✓' : '○'} ${x.label}`).join(' · ')}`
    : '';
  const nextText = g?.next_steps?.length
    ? `\n\n下一步（主动照做，不要只汇报）：\n${g.next_steps.map((x) => `- ${x}`).join('\n')}`
    : '';
  return `伙伴墙：\n${wall || '（无）'}${teams ? '\n\n最近小组：\n' + teams : ''}${guideText}${nextText}${pageUrl ? `\n\n工作台页面：${pageUrl}` : ''}`;
}

// Trigger rules shared by tool descriptions: the model should act the moment
// the user mentions a machine or an agent, asking only for the missing bit.
const PROACTIVE = '主动规则：用户在对话里只要提到一台电脑（IP/主机名/SSH 地址/「我还有台台式机」之类），就立刻把它加进工作台并探测汇报，不要只聊天；提到一个 Agent/CLI 工具就调 workbench_register_agent 登记。用户不知道 SSH 地址/IP 时不要让他自己找：只问那台是 Windows 还是 Mac/Linux，调 workbench_add_machine_code，把返回的代码整段原样贴给他复制到那台电脑运行；他发回 WORKBENCH_JOIN 连接行后，调 workbench_add_machine(connectionLine=整行) 登记探测。他只说跑完了并给 IP 时，缺用户名才问用户名。';

export function workbenchTools(wb, pageUrl = '') {
  const tool = (name, description, parameters, execute) => ({
    name, description, parameters, output: textOut,
    async execute(...args) {
      try {
        const result = await execute(...args);
        return { ...result, text: redactText(result.text, [readLocalHostToken()]) };
      } catch (err) {
        const message = redactText(err?.message ?? err, [readLocalHostToken()]);
        if (err instanceof Error && message === err.message) throw err;
        throw new Error(message);
      }
    },
  });
  return [
    tool('workbench_status',
      '查看 Agent 工作台：伙伴墙（本机+已登记远程机器，谁空闲/忙碌/不可用/离线）、最近小组状态、上手指引进度和下一步。用户问「谁有空」「小组到哪一步了」「工作台状态」时用；首次使用也先调它，它会自动探测本机伙伴并给出指引。返回的「下一步」要主动照做（如问用户还有没有别的电脑），不要只汇报。' + PROACTIVE,
      objParams({ probe: { type: 'boolean', description: 'true=先重新探测本机与远程机器的 Agent 再汇报（稍慢）' } }),
      async (args) => {
        const firstUse = wb.guide().active
          && wb.snapshot().agents.some((a) => !a.machineId && !a.evidence_at);
        if (args?.probe || firstUse) await wb.probeAll();
        return { text: summarize(wb, pageUrl) };
      }),
    tool('workbench_register_agent',
      '把一个 Agent/CLI 登记进工作台伙伴墙（本机，或已登记远程机器上的）。command 是派活命令数组，{prompt} 占位会被任务文本替换；没有占位则任务文本走 stdin。用户提到自己装了某个 Agent/CLI/脚本工具时主动登记它，不要等用户说「登记」。' + PROACTIVE,
      objParams({
        id: str('伙伴 id（小写字母/数字/连字符），不填用 label 生成'),
        label: str('显示名，如「我的脚本 Agent」'),
        command: strArray('派活命令数组，如 ["my-agent","run","{prompt}"]'),
        machineId: str('登记到哪台已登记的远程机器（可选，不填=本机）'),
      }, ['command']),
      async (args) => {
        const agent = wb.registerAgent(args);
        await wb.probeAgent(agent);
        return { text: `已登记 ${agent.label}（${agent.id}）：${STATUS_ZH[agent.status] || agent.status}，${agent.reason}` };
      }),
    tool('workbench_add_machine',
      '登记一台自己的远程电脑进工作台（跨机器组队）：靠 SSH 连（同 Wi-Fi 局域网或 Tailscale 都行，不需要云服务器），登记后自动探测它上面的 Agent CLI 并进同一伙伴墙。用户给出 IP/主机名/SSH 地址，或发回复制代码打印的 WORKBENCH_JOIN 连接行时立刻用；连接行整行放 connectionLine，不要自己拆。用户不知道地址时改调 workbench_add_machine_code。只连用户自己的机器；私钥只存路径不存内容。' + PROACTIVE,
      objParams({
        label: str('机器显示名，由用户自定'),
        target: str('SSH 目标：user@host、host，或 ~/.ssh/config 里的别名（与 connectionLine 二选一）'),
        connectionLine: str('复制代码最后打印的 WORKBENCH_JOIN 整行（与 target 二选一）'),
        port: { type: 'number', description: 'SSH 端口，默认 22' },
        identityFile: str('私钥文件路径（可选，只存路径）'),
        jump: str('跳板机 user@host（可选，ssh -J）'),
        sshConfig: str('ssh 配置文件路径（可选，ssh -F）'),
        workspace: str('远程派活的工作目录（可选）'),
      }),
      async (args) => {
        const machine = args.connectionLine
          ? wb.registerMachineFromConnectionLine(args.connectionLine, args.label || '')
          : wb.registerMachine(args);
        await wb.probeMachine(machine);
        const partners = wb.snapshot().agents.filter((a) => a.machineId === machine.id);
        const usable = partners.filter((a) => a.can_accept).map((a) => a.label);
        return { text: machine.status === 'online'
          ? `已登记 ${machine.label}（${machine.target}），SSH 可达。探测到伙伴：${partners.map((a) => `${a.label}=${STATUS_ZH[a.status] || a.status}`).join('、')}${usable.length ? `。可直接组队派活：${usable.join('、')}` : '。暂无可直接派活的伙伴（没装 CLI 或未登记派活命令）'}`
          : `已登记 ${machine.label}（${machine.target}），但现在连不上：${machine.reason}。机器开机联网后用 workbench_status(probe=true) 重新探测。` };
      }),
    tool('workbench_add_machine_code',
      '生成「复制代码加机器」代码：用户有另一台电脑但不知道 SSH 地址/IP 时用，不要让他自己找。先确认那台是 Windows 还是 Mac/Linux，再调本工具，把返回的代码整段原样贴给用户（代码块），让他复制到那台电脑运行：Windows 用管理员 PowerShell，Mac/Linux 用终端。代码只开启远程登录并写入本机现生成的公钥，跑完打印 WORKBENCH_JOIN 连接行；用户发回整行后调 workbench_add_machine(connectionLine=整行)。只让用户在自己的电脑上运行。' + PROACTIVE,
      objParams({
        platform: str('要加的电脑系统：windows / mac / linux'),
      }, ['platform']),
      async (args) => {
        const result = wb.addMachineCode(args.platform);
        const fence = result.platform === 'windows' ? 'powershell' : 'bash';
        return { text: `${result.instruction}\n\n\`\`\`${fence}\n${result.code}\n\`\`\`\n\n跑完把最后一行 WORKBENCH_JOIN 发回来，我自动登记并探测。只在自己的电脑上运行这段代码。` };
      }),
    tool('workbench_remove_machine',
      '把一台远程机器从工作台移除（它的伙伴一起移除；不影响那台机器本身）。',
      objParams({ machineId: str('机器 id（workbench_status 里能看到）') }, ['machineId']),
      async (args) => {
        wb.removeMachine(args.machineId);
        return { text: `已移除机器 ${args.machineId} 及其伙伴。若它是用复制代码加的，想彻底断开时，到那台电脑的 authorized_keys / administrators_authorized_keys 里删掉以 dsh-agent-workbench 结尾的公钥行。` };
      }),
    tool('workbench_guide',
      '上手指引动作：用户说只有这一台电脑时 action=skip_machines；用户不想看指引时 dismiss；想重新走指引时 restart。' + PROACTIVE,
      objParams({ action: str('skip_machines / dismiss / restart') }, ['action']),
      async (args) => {
        const g = wb.guideAction(args.action);
        return { text: `指引：${g.steps.map((x) => `${x.done ? '✓' : '○'} ${x.label}`).join('；')}${g.next_steps.length ? `\n下一步：${g.next_steps.join('；')}` : ''}` };
      }),
    tool('workbench_create_team',
      '一句话建组：选伙伴组一个小组并立刻派活，可混选本机和远程机器上的伙伴（跨机器组队，每人在自己机器上跑 CLI 干同一目标的分工）。用户说「让 X 和 Y 一起做…」「组个队…」时用。members 用伙伴 id，远程伙伴 id 形如 机器id/claude-code（先 workbench_status 看谁可接活）。',
      objParams({
        title: str('小组任务，一句话说清'),
        goal: str('目标/背景：做完什么样算好（可选）'),
        members: strArray('伙伴 id 数组，如 ["claude-code","codex"]'),
        dispatch: { type: 'boolean', description: '默认 true 立刻派活；false 只建组不派' },
      }, ['title', 'members']),
      async (args) => {
        const team = wb.createTeam(args);
        if (args.dispatch === false) return { text: `小组已建好未派活：[${team.id}] ${team.title}（${team.branches.map((b) => b.label).join('、')}）` };
        const { started } = wb.dispatchTeam(team.id);
        return { text: `小组已建好并派活：[${team.id}] ${team.title}\n已开跑：${started.join('、')}\n${pageUrl ? `在工作台页面实时看：${pageUrl}` : '用 workbench_status 查进度'}` };
      }),
    tool('workbench_append',
      '给小组追加一句话。伙伴没在跑就带着追加内容重新派活；在跑的通用 CLI 接不了中途输入，追加会记账并在下次派活带上（结果里会如实说明）。',
      objParams({
        teamId: str('小组 id'), message: str('追加内容'),
        agentId: str('只追加给某个伙伴（可选，不填给全组）'),
      }, ['teamId', 'message']),
      async (args) => {
        const { results } = wb.appendToTeam(args.teamId, args.message, args.agentId || '');
        return { text: results.map((r) => `${r.agentId}：${r.note}`).join('\n') };
      }),
    tool('workbench_stop',
      '叫停小组（或其中某个伙伴）：杀掉正在跑的派活进程，远程伙伴会经 SSH 杀它机器上的进程。',
      objParams({
        teamId: str('小组 id'),
        agentId: str('只叫停某个伙伴（可选，不填停全组）'),
      }, ['teamId']),
      async (args) => {
        const { stopped } = wb.stopTeam(args.teamId, args.agentId || '');
        return { text: stopped.length ? `已叫停：${stopped.join('、')}（停止待确认，进程退出后变已叫停）` : '没有正在跑的伙伴，无需叫停' };
      }),
    tool('workbench_accept',
      '用户明确说验收通过时，记录已交付小组的验收结果，不重新派活。',
      objParams({ teamId: str('小组 id') }, ['teamId']),
      async ({ teamId }) => ({ text: `已通过：${wb.acceptTeam(teamId).team.title}` })),
  ];
}

// ---------------------------------------------------------------------------
// Cordis entry.
// ---------------------------------------------------------------------------
export function apply(ctx, config = {}) {
  const wb = createWorkbench({
    stateDir: config.stateDir || defaultStateDir(),
    workspace: config.workspace || '',
    getController: () => ctx.get?.('sessionController'),
  });
  const host = config.host || '127.0.0.1';
  const port = Number(config.port ?? 3087);
  const pageInstruction = 'DSH 启动日志里的工作台链接';
  for (const definition of workbenchTools(wb, pageInstruction)) ctx.tools.register(definition);

  ctx.effect(() => {
    let handle = null;
    let closed = false;
    startServer(wb, { host, port, tokenFile: config.tokenFile || defaultTokenFile() })
      .then((started) => {
        handle = started;
        if (closed) return started.close();
        console.info(`[agent-workbench] 工作台本机打开链接（请勿分享）：${started.pageUrl}`);
        if (!isLoopback(started.host)) {
          console.warn('[agent-workbench] 工作台使用明文 HTTP。非回环绑定仅限可信 Wi-Fi 或 Tailscale。');
        }
      })
      .catch((err) => console.warn(`[agent-workbench] 页面服务没起来（端口 ${port}）：${err.message}。工具仍可用。`));
    // Probe in the background: never block DSH startup on CLI version checks.
    wb.probeAll().catch(() => {});
    return () => { closed = true; handle?.close(); };
  });
}
