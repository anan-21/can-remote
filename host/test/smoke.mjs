import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createWorkbench, startServer } from '../../dsh-plugin/index.mjs';

const lab = await fs.mkdtemp(path.join(os.tmpdir(), 'partner-deck-smoke-'));
const hostDir = path.join(lab, 'host');
const tokenFile = path.join(lab, 'credentials', 'workbench.txt');
const hostScript = fileURLToPath(new URL('../host.mjs', import.meta.url));
const computer = 'Fixture Computer';
const previousHostDir = process.env.PARTNERDECK_HOME;
process.env.PARTNERDECK_HOME = hostDir;

async function until(check, label) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(40);
  }
  assert.fail(label);
}

async function request(base, route, { token, body } = {}) {
  const headers = {};
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${base}/api/${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(2500),
  });
  return { status: response.status, data: await response.json(), headers: response.headers };
}

const events = [];
const agent = {
  whenIdle: async () => {},
  session: { get seq() { return events.length; }, eventAt: i => events[i] },
};
let promptText;
const controller = {
  create: async () => ({ sessionId: 'fixture-session' }),
  resolveAgent: async () => ({ agent }),
  prompt: async ({ content: [{ text }] }) => {
    promptText = text;
    events.push(
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } },
      { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    );
  },
};

let plugin;
let host;
try {
  const env = { HOME: lab, PATH: lab, DSH_WORKBENCH_TOKEN_FILE: tokenFile, PARTNERDECK_HOME: hostDir };
  const wb = createWorkbench({ stateDir: lab, workspace: lab, env, getController: () => controller });
  const echo = wb.registerAgent({
    id: 'fixture-echo', label: '回声',
    command: [process.execPath, '-e', 'process.stdin.pipe(process.stdout)'],
  });
  await wb.probeAgent(echo);
  plugin = await startServer(wb, { host: '127.0.0.1', port: 0, tokenFile });
  const workbenchPort = new URL(plugin.url).port;
  const hostEnv = {
    ...env, PARTNERDECK_PORT: '0', PARTNERDECK_NAME: computer, DSH_WORKBENCH_PORT: workbenchPort,
  };
  const rejectedHost = spawn(process.execPath, [hostScript], {
    env: { ...hostEnv, PARTNERDECK_BIND: '0.0.0.0' }, stdio: 'ignore',
  });
  const invalidBind = await Promise.race([once(rejectedHost, 'exit'), delay(2000, null, { ref: false })]);
  if (!invalidBind) rejectedHost.kill();
  assert.ok(invalidBind?.[0] > 0, 'host must reject a wildcard bind');

  host = spawn(process.execPath, [hostScript], { env: hostEnv, stdio: ['ignore', 'pipe', 'ignore'] });
  let startup = '';
  host.stdout.setEncoding('utf8');
  host.stdout.on('data', chunk => { startup += chunk; });
  const base = await until(() => {
    assert.equal(host.exitCode, null, 'isolated host exited during startup');
    return startup.match(/http:\/\/127\.0\.0\.1:[1-9]\d+/)?.[0];
  }, 'host did not announce a loopback listener');
  const phoneToken = (await fs.readFile(path.join(hostDir, 'token.txt'), 'utf8')).trim();
  const workbenchToken = (await fs.readFile(tokenFile, 'utf8')).trim();
  assert.ok(phoneToken && workbenchToken && phoneToken !== workbenchToken, 'host and plugin credentials must differ');
  assert.ok(!startup.includes(phoneToken) && !startup.includes(workbenchToken), 'noninteractive startup exposed a credential');
  assert.ok(!startup.includes('partnerdeck://pair?'), 'noninteractive startup exposed a pairing URI');
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(tokenFile)).mode & 0o777, 0o600);
    assert.equal((await fs.stat(path.join(hostDir, 'token.txt'))).mode & 0o777, 0o600);
  }

  const ping = await request(base, 'ping');
  assert.equal(ping.status, 200);
  assert.deepEqual(ping.data, { ok: true, version: '0.2.1' });
  assert.equal((await request(base, 'state')).status, 401);
  assert.equal((await request(base, 'state', { token: 'invalid' })).status, 401);
  assert.equal((await request(new URL(plugin.url).origin, 'state', { token: phoneToken })).status, 401);

  const paired = await request(base, 'state', { token: phoneToken });
  assert.equal(paired.status, 200);
  assert.equal(paired.data.host.name, computer);
  assert.ok(paired.data.partners.find(p => p.id === echo.id)?.can_dispatch);
  console.log('✓ 配对 API：公开 ping 200 无电脑名，state 无/错凭据 401，正确凭据可转发');

  const title = '  整理周报 token=demo  ';
  const task = `  编写摘要\n${phoneToken}  `;
  const note = `  补充说明 ${phoneToken}  `;
  const message = `  记下这条消息\n${phoneToken}  `;
  const session = { token: phoneToken };
  const created = await request(base, 'teams', {
    ...session, body: { title, branches: [{ partner_id: echo.id, task }] },
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.team.title, '  整理周报 token=[已隐藏]  ');
  const id = created.data.team.id;
  const current = () => request(base, 'state', session).then(r => r.data.teams?.find(t => t.id === id));
  const delivered = await until(async () => {
    const team = await current();
    return team?.status === 'delivered' && team;
  }, 'branch did not deliver');
  assert.match(delivered.branches[0].output_tail, /编写摘要/);
  assert.ok(!JSON.stringify(delivered).includes(phoneToken), 'team display exposed the host credential');

  const appended = await request(base, `teams/${id}/append`, { ...session, body: { text: note } });
  assert.equal(appended.status, 200);
  assert.ok(!JSON.stringify(appended.data).includes(phoneToken), 'append response exposed the host credential');
  const accepted = await request(base, `teams/${id}/accept`, { ...session, body: {} });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.team.status, 'accepted');
  assert.equal(wb.snapshot().teams.find(t => t.id === id).substate, 'accepted');

  const chatBody = { text: message, client_request_id: '1'.repeat(32) };
  const sent = await request(base, 'chat', { ...session, body: chatBody });
  assert.equal(sent.status, 200);
  const replay = await request(base, 'chat', { ...session, body: chatBody });
  assert.equal(replay.status, 200);
  assert.equal(replay.data.replayed, true);
  const conflict = await request(base, 'chat', { ...session, body: { ...chatBody, text:'另一条消息' } });
  assert.equal(conflict.status, 409);
  const displayedChat = await until(async () => {
    const { data } = await request(base, 'state', session);
    const latest = data.chat?.messages.at(-1);
    return latest?.status === 'done' && data.chat;
  }, 'fixture DSH controller did not reply');
  assert.ok(promptText === message, 'DSH controller did not receive the original message');
  assert.equal(events.length, 2, 'replay reached the DSH controller again');
  assert.ok(!JSON.stringify(displayedChat).includes(phoneToken), 'chat display exposed the host credential');

  const ledger = JSON.parse(await fs.readFile(wb.ledgerFile, 'utf8'));
  const stored = ledger.teams.find(t => t.id === id);
  assert.ok(stored.title === title && stored.branches[0].task === task, 'task text changed before storage');
  assert.ok(stored.branches[0].notes.some(n => n.text === note), 'append text changed before storage');
  assert.ok(ledger.phone.messages.length === 2 && ledger.phone.messages.every(m => m.text === message), 'chat text changed before storage');
  const reopened = createWorkbench({ stateDir: lab, workspace: lab, env });
  assert.equal(reopened.chat.send(chatBody).replayed, true);
  assert.equal(reopened.chat.state().messages.length, 2);

  const launch = new URL(plugin.pageUrl);
  const browserKey = new URLSearchParams(launch.hash.slice(1)).get('access');
  const browser = await fetch(`${launch.origin}/api/session`, {
    method: 'POST', headers: { Origin: launch.origin, Authorization: `Bearer ${browserKey}` },
  });
  assert.equal(browser.status, 200);
  const { page } = await browser.json();
  const browserState = await fetch(`${launch.origin}${page}api/state`, {
    headers: { Cookie: browser.headers.get('Set-Cookie').split(';', 1)[0] },
  });
  assert.equal(browserState.status, 200);
  assert.ok(!(await browserState.text()).includes(phoneToken), 'browser view exposed the host credential');
  console.log('✓ 转发旅程：真实回声分支派活、交付、追加、验收，DSH 会话接口收发消息，原文入账与展示脱敏');

  for (let i = 0; i < 4; ++i) assert.equal((await request(base, 'state', { token: 'invalid' })).status, 401);
  const limited = await request(base, 'state', { token: 'invalid' });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('Retry-After')) > 0);
  assert.equal((await request(base, 'state', { token: phoneToken })).status, 429);
  console.log('✓ 认证限速：连续失败后返回 429 和 Retry-After，窗口内暂停验证');
  console.log('HOST SMOKE OK');
} finally {
  if (host?.exitCode === null && host.signalCode === null) {
    const stopped = once(host, 'exit');
    host.kill();
    await stopped;
  }
  await plugin?.close();
  if (previousHostDir === undefined) delete process.env.PARTNERDECK_HOME;
  else process.env.PARTNERDECK_HOME = previousHostDir;
  await fs.rm(lab, { recursive: true, force: true });
}
