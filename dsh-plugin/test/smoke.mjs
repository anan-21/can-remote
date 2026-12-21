// Local smoke: fake agents, real dispatch/append/stop, real HTTP page+API.
// Run: node test/smoke.mjs
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createWorkbench, startServer, workbenchTools } from '../index.mjs';

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wb-smoke-'));
process.on('exit', () => fs.rmSync(stateDir, { recursive: true, force: true }));
const tempDir = (prefix) => fs.mkdtempSync(path.join(stateDir, `${prefix}-`));
const fixtureEnv = { ...process.env, HOME: stateDir, PATH: ['/usr/bin', '/bin'].join(path.delimiter) };
const fixtureWorkbench = (options) => createWorkbench({ env: fixtureEnv, ...options });
const wb = fixtureWorkbench({ stateDir, workspace: stateDir });

// A working binary alone says nothing about an authenticated session.
const fixture = tempDir('login');
const env = { HOME: fixture, PATH: fixture };
const loginWb = createWorkbench({ stateDir: fixture, workspace: fixture, env });
const codex = loginWb.snapshot().agents.find((a) => a.id === 'codex');
for (const [message, exit, expected] of [
  ['Not logged in', 1, 'unavailable'], ['no evidence', 0, 'unknown'], ['Logged in using ChatGPT', 0, 'idle'],
]) {
  fs.writeFileSync(path.join(fixture, 'codex'),
    `#!/bin/sh\nif [ "$1" = --version ]; then echo mock; exit 0; fi\necho "${message}" >&2\nexit ${exit}\n`,
    { mode: 0o755 });
  await loginWb.probeAgent(codex);
  assert.equal(codex.status, expected);
  assert.equal(codex.can_accept, expected === 'idle');
}
const brief = (await workbenchTools(loginWb)[0].execute({})).text;
assert.equal(brief.match(/未配置/g)?.length, 1);
assert.match(brief, /未配置 7 位/);
assert.equal(brief.match(/可接活/g)?.length, 1);

// Fake agent A: echoes the prompt from argv placeholder, exits 0.
wb.registerAgent({
  id: 'fake-a', label: '假伙伴A',
  command: [process.execPath, '-e', 'console.log("A 收到:", process.argv[1].slice(0, 60))', '{prompt}'],
});
// Fake agent B: reads prompt from stdin, sleeps (for stop test).
wb.registerAgent({
  id: 'fake-b', label: '假伙伴B',
  command: [process.execPath, '-e', 'process.stdin.resume(); console.log("B 开跑"); setTimeout(()=>console.log("B 睡醒"), 60000)'],
});

const probed = await wb.probeAll();
const a = probed.agents.find((x) => x.id === 'fake-a');
assert.equal(a.status, 'idle', `fake-a 应空闲，实际 ${a.status} ${a.reason}`);
assert.equal(a.can_accept, true);
console.log('✓ 探测：fake-a 空闲可接活，未装的已知 CLI 如实标未配置/不可用:',
  probed.agents.filter((x) => x.source === 'discovered').map((x) => `${x.id}=${x.status}`).join(' '));

const team = wb.createTeam({ title: '冒烟小组任务', goal: '验证派活链路', members: ['fake-a'] });
wb.dispatchTeam(team.id);
await new Promise((r) => setTimeout(r, 800));
let snap = wb.snapshot();
let branch = snap.teams[0].branches[0];
assert.equal(branch.status, 'done', `分支应 done，实际 ${branch.status}`);
assert.equal(branch.substate, 'awaiting_acceptance');
assert.match(branch.output_tail, /A 收到/);
const accepted = wb.acceptTeam(team.id).team;
assert.equal(accepted.substate, 'accepted');
assert.equal(wb.acceptTeam(team.id).team.accepted_at, accepted.accepted_at);
console.log('✓ 派活：fake-a 跑完，交付待验收，输出入账本');

// Append to a finished team re-dispatches with the note.
wb.appendToTeam(team.id, '再补一句汇报');
await new Promise((r) => setTimeout(r, 800));
snap = wb.snapshot();
assert.equal(snap.teams[0].branches[0].status, 'done');
assert.equal(snap.teams[0].branches[0].notes.length, 1);
assert.equal(snap.teams[0].substate, 'awaiting_acceptance');
assert.ok(!snap.teams[0].accepted_at);
console.log('✓ 追加：已交付小组带着追加内容重新派活并完成');

// Stop a running branch.
const team2 = wb.createTeam({ title: '叫停测试', members: ['fake-b'] });
wb.dispatchTeam(team2.id);
await new Promise((r) => setTimeout(r, 500));
const { stopped } = wb.stopTeam(team2.id);
assert.deepEqual(stopped, ['fake-b']);
await new Promise((r) => setTimeout(r, 800));
snap = wb.snapshot();
const t2 = snap.teams.find((t) => t.id === team2.id);
assert.equal(t2.branches[0].status, 'stopped', `应 stopped，实际 ${t2.branches[0].status}`);
console.log('✓ 叫停：长跑进程被杀，状态落已叫停');

// Tools layer (what DSH chat calls).
const tools = workbenchTools(wb, 'http://127.0.0.1:0/');
assert.deepEqual(tools.map((t) => t.name),
  ['workbench_status', 'workbench_register_agent', 'workbench_add_machine', 'workbench_add_machine_code',
    'workbench_remove_machine', 'workbench_guide', 'workbench_create_team', 'workbench_append', 'workbench_stop', 'workbench_accept']);
const status = await tools[0].execute({}, {});
assert.match(status.text, /假伙伴A/);
const created = await tools[6].execute({ title: '工具建组', members: ['fake-a'] }, {});
assert.match(created.text, /已建组|派活/);
await new Promise((r) => setTimeout(r, 800));
console.log('✓ 工具层：status/create_team 可用');

// HTTP page + API on an ephemeral loopback port.
const tokenFile = path.join(stateDir, 'token.txt');
const srv = await startServer(wb, { host: '127.0.0.1', port: 0, tokenFile });
assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
const token = fs.readFileSync(tokenFile, 'utf8').trim();
assert.ok(/^[a-f0-9]{64}$/.test(token));
const headers = { authorization: `Bearer ${token}` };
const wrong = (token[0] === '0' ? '1' : '0') + token.slice(1);
const origin = new URL(srv.url).origin;
const launcher = await fetch(srv.url);
const launcherHtml = await launcher.text();
assert.match(launcherHtml, /DSH 启动日志/);
assert.doesNotMatch(launcherHtml, /伙伴墙|组队派活|任务卡/);
assert.match(launcher.headers.get('content-security-policy'), /frame-ancestors 'none'/);
assert.equal(launcher.headers.get('referrer-policy'), 'no-referrer');
const teamCount = wb.snapshot().teams.length;
const rejected = await fetch(`${srv.url}api/teams`, {
  method: 'POST', headers: { origin: 'https://untrusted.example', 'content-type': 'text/plain' }, body: '{}',
});
assert.equal(rejected.status, 403);
assert.equal(wb.snapshot().teams.length, teamCount);
assert.equal((await fetch(`${srv.url}api/state`)).status, 401);
assert.equal((await fetch(`${srv.url}api/state`, { headers: { authorization: `Bearer ${wrong}` } })).status, 401);
assert.equal((await fetch(`${srv.url}api/teams`, { method: 'POST', body: '{}' })).status, 401);
const forgedHostStatus = await new Promise((resolve, reject) => {
  const req = request(`${srv.url}api/state`, { headers: { ...headers, host: `untrusted.example:${srv.port}` } }, (response) => {
    response.resume();
    resolve(response.statusCode);
  });
  req.on('error', reject);
  req.end();
});
assert.equal(forgedHostStatus, 403);
console.log('✓ 插件鉴权：外部 Origin 与伪造 Host 均为 403，缺失或错误凭据均为 401');

const access = new URLSearchParams(new URL(srv.pageUrl).hash.slice(1)).get('access');
assert.ok(access && access !== token && !launcherHtml.includes(access));
const opened = await fetch(`${srv.url}api/session`, {
  method: 'POST', headers: { origin, authorization: `Bearer ${access}` },
});
assert.equal(opened.status, 200);
const session = opened.headers.get('set-cookie');
assert.match(session.split(';').slice(1).join(';'), /HttpOnly; SameSite=Strict/);
const browserUrl = new URL((await opened.json()).page, srv.url);
const cookie = session.split(';')[0];
assert.equal((await fetch(browserUrl)).status, 401);
assert.equal((await fetch(new URL('api/state', browserUrl), { headers: { cookie, 'sec-fetch-site': 'same-site' } })).status, 403);
const page = await (await fetch(browserUrl, { headers: { cookie, 'sec-fetch-site': 'same-origin' } })).text();
assert.match(page, /伙伴墙/); assert.match(page, /组队派活/); assert.match(page, /任务卡/);
assert.match(page, /复制 Windows 代码/); assert.match(page, /复制 Mac\/Linux 代码/);
const state = await (await fetch(new URL('api/state', browserUrl), { headers: { cookie } })).json();
assert.ok(state.agents.length >= 10 && state.teams.length >= 3);
const bridged = await (await fetch(`${srv.url}api/state`, { headers: { ...headers, 'x-partner-deck': '1' } })).json();
assert.ok(bridged.chat);
assert.equal((await fetch(`${srv.url}api/state`, { headers: { cookie } })).status, 401);
const createdViaApi = await (await fetch(new URL('api/teams', browserUrl), {
  method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' },
  body: JSON.stringify({ title: '页面建组', members: ['fake-a'] }),
})).json();
assert.ok(createdViaApi.team.id);
await new Promise((r) => setTimeout(r, 800));
const acceptedViaApi = await (await fetch(new URL(`api/teams/${createdViaApi.team.id}/accept`, browserUrl), {
  method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}',
})).json();
assert.equal(acceptedViaApi.team.substate, 'accepted');
await srv.close();
console.log('✓ 页面/API：同源会话读状态、派活与验收通过，回环 Bearer 转发通');

// Cross-machine: fake ssh that really executes the "remote" command locally,
// so probe script, dispatch quoting, pidfile stop all run for real.
const fakeSsh = path.join(stateDir, 'fake-ssh.sh');
fs.writeFileSync(fakeSsh, [
  '#!/bin/sh',
  '# strip ssh options, last two args are target + remote command',
  'while [ $# -gt 2 ]; do shift; done',
  'shift',
  'exec sh -c "$1"',
  '',
].join('\n'), { mode: 0o755 });
const wb2 = fixtureWorkbench({ stateDir: tempDir('cross-machine'), workspace: stateDir, sshBin: fakeSsh });
const machine = wb2.registerMachine({ label: '假远程机', target: 'me@desktop' });
await wb2.probeMachine(machine);
assert.equal(machine.status, 'online', `假远程机应 online，实际 ${machine.status} ${machine.reason}`);
const remoteAgents = wb2.snapshot().agents.filter((a) => a.machineId === machine.id);
assert.ok(remoteAgents.length >= 8, '远程伙伴应进伙伴墙');
console.log('✓ 跨机探测：机器 online，远程伙伴进墙:', remoteAgents.map((a) => `${a.id}=${a.status}`).join(' '));

// Manual echo partner on the remote machine + local partner, one mixed team.
wb2.registerAgent({
  id: 'echo-remote', label: '远程回声', machineId: machine.id,
  command: ['sh', '-c', 'cat; echo REMOTE_DONE'],
});
wb2.registerAgent({
  id: 'echo-local', label: '本机回声',
  command: [process.execPath, '-e', 'console.log("LOCAL_DONE")'],
});
await wb2.probeAll();
const echoRemote = wb2.snapshot().agents.find((a) => a.id === `${machine.id}/echo-remote`);
assert.equal(echoRemote.can_accept, true, `远程回声应可接活，实际 ${echoRemote.status} ${echoRemote.reason}`);
const xteam = wb2.createTeam({ title: '跨机混组', members: ['echo-local', echoRemote.id] });
wb2.dispatchTeam(xteam.id);
await new Promise((r) => setTimeout(r, 1500));
const xt = wb2.snapshot().teams.find((t) => t.id === xteam.id);
assert.equal(xt.status, 'done', `跨机组应 done，实际 ${xt.status} ${JSON.stringify(xt.branches.map((b) => [b.agentId, b.status, b.output_tail.slice(-120)]))}`);
assert.match(xt.branches.find((b) => b.machineId).output_tail, /REMOTE_DONE/);
assert.match(xt.branches.find((b) => !b.machineId).output_tail, /LOCAL_DONE/);
console.log('✓ 跨机组队：本机+远程混组派活，输出回收同一任务卡');

// Remote stop: long-running remote branch killed via pidfile + local ssh.
wb2.registerAgent({
  id: 'sleep-remote', label: '远程长跑', machineId: machine.id,
  command: ['sh', '-c', 'echo REMOTE_SLEEPING; sleep 60'],
});
await wb2.probeAll();
const steam = wb2.createTeam({ title: '跨机叫停', members: [`${machine.id}/sleep-remote`] });
wb2.dispatchTeam(steam.id);
await new Promise((r) => setTimeout(r, 800));
const { stopped: xStopped } = wb2.stopTeam(steam.id);
assert.deepEqual(xStopped, [`${machine.id}/sleep-remote`]);
await new Promise((r) => setTimeout(r, 1200));
const st = wb2.snapshot().teams.find((t) => t.id === steam.id);
assert.equal(st.branches[0].status, 'stopped', `远程分支应 stopped，实际 ${st.branches[0].status}`);
console.log('✓ 跨机叫停：远程长跑分支已停');

// Unreachable machine: offline with reason, partners never fake idle.
const wb3 = fixtureWorkbench({ stateDir: tempDir('offline'), workspace: stateDir, sshBin: '/bin/false' });
const dead = wb3.registerMachine({ label: '连不上的机', target: 'offline-demo' });
await wb3.probeMachine(dead);
assert.equal(dead.status, 'offline');
assert.equal(wb3.guide().steps[1].done, false);
assert.ok(wb3.guide().next_steps.some((step) => step.includes('重新探测')));
assert.equal(JSON.parse(fs.readFileSync(wb3.ledgerFile)).onboarding.completed_at, null);
assert.ok(wb3.snapshot().agents.filter((a) => a.machineId === dead.id).every((a) => !a.can_accept));
console.log('✓ 连不上：机器离线带原因，伙伴不假空闲');

// Onboarding (0.3.0): fresh ledger guides, ssh-config candidates, one
// sentence adds a machine, steps tick off.
const homeDir = tempDir('home');
fs.mkdirSync(path.join(homeDir, '.ssh'), { recursive: true });
fs.writeFileSync(path.join(homeDir, '.ssh', 'config'),
  'Host desktop\n  HostName workstation\n  User me\nHost *.internal\n  User x\nHost laptop\n  HostName notebook\n');
const wb4 = fixtureWorkbench({
  stateDir: tempDir('guide'),
  workspace: stateDir, sshBin: fakeSsh, homeDir,
});
let g = wb4.guide();
assert.equal(g.active, true, '全新账本应进入指引');
assert.deepEqual(g.steps.map((x) => x.done), [false, false, false]);
assert.deepEqual(g.candidates.map((c) => c.alias), ['desktop', 'laptop'], 'ssh config 候选应推荐且跳过通配符');
assert.ok(g.next_steps.some((x) => x.includes('desktop')), '下一步应主动推荐候选机器');
const tools4 = workbenchTools(wb4, 'http://127.0.0.1:0/');
const firstStatus = await tools4[0].execute({}, {});
assert.match(firstStatus.text, /上手指引（1\/3）/, '首次 status 应自动探测并报指引');
assert.match(firstStatus.text, /下一步（主动照做/);
assert.equal(wb4.guide().steps[0].done, true, '探测后第 1 步勾上');
// User mentions a machine in chat -> model calls add_machine -> step ticks.
const added = await tools4[2].execute({ label: '台式机', target: 'desktop' }, {});
assert.match(added.text, /已登记 台式机/);
g = wb4.guide();
assert.equal(g.steps[1].done, true, '加机器后第 2 步勾上');
assert.ok(!g.candidates.some((c) => c.alias === 'desktop'), '已登记的不再推荐');
wb4.registerAgent({ id: 'echo-guide', label: '回声', command: [process.execPath, '-e', 'console.log("GUIDE_DONE")'] });
await wb4.probeAll();
const gteam = wb4.createTeam({ title: '指引收尾组', members: ['echo-guide'] });
wb4.dispatchTeam(gteam.id);
await new Promise((r) => setTimeout(r, 800));
g = wb4.guide();
assert.deepEqual(g.steps.map((x) => x.done), [true, true, true]);
assert.equal(g.active, false, '三步全勾指引结束');
const reboot = fixtureWorkbench({ stateDir: wb4.stateDir, sshBin: '/bin/false', homeDir });
await reboot.probeMachine(reboot.snapshot().machines[0]);
assert.equal(reboot.guide().steps[1].done, true, '曾连通过的电脑暂时离线不应重置指引');
// skip path: only-one-computer user
const wb5 = fixtureWorkbench({ stateDir: tempDir('skip'), workspace: stateDir, homeDir: tempDir('skip-home') });
await wb5.probeAll();
wb5.guideAction('skip_machines');
assert.equal(wb5.guide().steps[1].done, true);
assert.ok(!wb5.guide().next_steps.some((x) => x.includes('别的电脑')), '跳过后不再催加机器');
console.log('✓ 主动指引：首启三步、ssh 候选推荐、一句话加机器勾步、跳过路径');

// Copy-code joining (0.4.0): per-user local key, snippets, connection line.
const wb6Dir = tempDir('join');
const wb6 = fixtureWorkbench({ stateDir: wb6Dir, workspace: stateDir, sshBin: fakeSsh });
const winCode = wb6.addMachineCode('windows');
const posixCode = wb6.addMachineCode('mac');
const joinPrivate = path.join(wb6Dir, 'join-key');
const joinPublic = fs.readFileSync(`${joinPrivate}.pub`, 'utf8').trim();
assert.ok(fs.existsSync(joinPrivate), '加入私钥应在账本目录本地生成');
if (process.platform !== 'win32') {
  assert.equal(fs.statSync(joinPrivate).mode & 0o777, 0o600, '加入私钥权限应为 600');
}
assert.ok(winCode.code.includes(joinPublic), 'Windows 代码应嵌入本机生成的公钥');
assert.ok(posixCode.code.includes(joinPublic), 'Mac/Linux 代码应嵌入同一把公钥');
assert.ok(!winCode.code.includes('PRIVATE KEY') && !posixCode.code.includes('PRIVATE KEY'), '代码里绝不能有私钥');
assert.match(winCode.code, /OpenSSH\.Server/);
assert.match(winCode.code, /administrators_authorized_keys/);
assert.match(winCode.code, /isAdminAccount/, '管理员账号未提权时也不能写错公钥文件');
assert.match(winCode.code, /Select-String .*SimpleMatch/, 'Windows 写公钥应幂等');
assert.match(winCode.code, /S-1-5-32-544/, 'Windows ACL 应使用语言无关 SID');
assert.match(winCode.code, /WORKBENCH_JOIN\|name=/);
assert.match(posixCode.code, /grep -qxF/, 'POSIX 写公钥应幂等');
assert.match(posixCode.code, /systemsetup -setremotelogin on/);
assert.match(posixCode.code, /systemctl enable --now ssh/);
assert.match(posixCode.code, /WORKBENCH_JOIN\|name=/);
const again = wb6.addMachineCode('windows');
assert.equal(again.code, winCode.code, '重复生成应复用同一把本地密钥');
assert.ok(!fs.readFileSync(path.join(wb6Dir, 'ledger.json'), 'utf8').includes(joinPublic.split(' ')[1]),
  '账本不应存公钥内容，更不应存私钥');
// Fallback key generation (no ssh-keygen) still yields a valid OpenSSH key,
// and a different user/state gets a different key.
const wb7Dir = tempDir('join-fallback');
const wb7 = fixtureWorkbench({ stateDir: wb7Dir, workspace: stateDir, keygenBin: '/nonexistent/ssh-keygen' });
const fallback = wb7.ensureJoinKey();
const derived = execFileSync('ssh-keygen', ['-y', '-f', fallback.identityFile], { encoding: 'utf8' }).trim();
assert.equal(derived.split(' ').slice(0, 2).join(' '),
  fallback.publicKey.split(' ').slice(0, 2).join(' '), 'Node 兜底生成的私钥应能被 ssh-keygen 读');
assert.notEqual(fallback.publicKey, joinPublic, '不同用户本地生成的密钥应不同');
// Connection line -> registration with the join identity, then probe.
const joined = wb6.registerMachineFromConnectionLine(
  '好了\nWORKBENCH_JOIN|name=台式机|user=me|lan=desktop|tailscale=|port=22');
assert.equal(joined.target, 'me@desktop');
assert.equal(joined.identityFile, joinPrivate);
await wb6.probeMachine(joined);
assert.equal(joined.status, 'online');
const joinTools = workbenchTools(wb6, 'http://127.0.0.1:0/');
const codeTool = joinTools.find((t) => t.name === 'workbench_add_machine_code');
const codeReply = await codeTool.execute({ platform: 'windows' }, {});
assert.match(codeReply.text, /```powershell/);
assert.match(codeReply.text, /WORKBENCH_JOIN/);
const tokenFile6 = path.join(wb6.stateDir, 'token.txt');
const srv6 = await startServer(wb6, { host: '127.0.0.1', port: 0, tokenFile: tokenFile6 });
const headers6 = { 'content-type': 'application/json', authorization: `Bearer ${fs.readFileSync(tokenFile6, 'utf8').trim()}` };
const codeViaApi = await (await fetch(`${srv6.url}api/machines/code`, {
  method: 'POST', headers: headers6,
  body: JSON.stringify({ platform: 'posix' }),
})).json();
assert.match(codeViaApi.code, /authorized_keys/);
const joinedViaApi = await (await fetch(`${srv6.url}api/machines/from-line`, {
  method: 'POST', headers: headers6,
  body: JSON.stringify({ connectionLine: 'WORKBENCH_JOIN|name=笔记本|user=me|lan=laptop|tailscale=|port=22' }),
})).json();
assert.ok(joinedViaApi.machines.some((m) => m.target === 'me@laptop'));
await srv6.close();
console.log('✓ 复制代码加机器：本地现生成密钥、两种代码、连接行自动登记、API/工具通');

assert.ok(fs.existsSync(path.join(stateDir, 'ledger.json')));
console.log('✓ 账本落盘');
console.log('SMOKE OK');
