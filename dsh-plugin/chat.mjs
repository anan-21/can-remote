import { createHash, randomUUID } from 'node:crypto';

const now = () => new Date().toISOString();
const routeOf = (item) => item.machineId || '';
const progress = { draft:'待派活', running:'进行中', done:'待验收', failed:'失败', stopped:'已停止' };

class Notice extends Error {}

// DSH Web owns the conversation, tool permissions and provider configuration.
// Only final text blocks from this turn cross the phone boundary.
async function askDsh(sc, phone, cwd, text, save) {
  if (!sc) throw new Notice('未连接 DSH 会话，请启动支持 sessionController 的 DSH Web。');
  const {sessionId} = await sc.create({cwd, ...(phone.sessionId ? {sessionId: phone.sessionId} : {})});
  if (!phone.sessionId) { phone.sessionId = sessionId; save(); }
  const {agent, error} = await sc.resolveAgent(sessionId);
  if (error || !agent) throw new Notice('DSH 会话不可用，请在电脑上检查会话。');
  await agent.whenIdle();
  const start = agent.session.seq;
  await sc.prompt({
    sessionId, requestId: randomUUID(), mode: 'queue',
    content: [{type: 'text', text}],
  }, new AbortController().signal);
  await agent.whenIdle();
  let reply = '', reason;
  for (let i = start; i < agent.session.seq; i++) {
    const event = agent.session.eventAt(i);
    if (event?.type === 'assistant/message') {
      const visible = event.data.message.content.filter(b => b.type === 'text').map(b => b.text).join('');
      if (visible.trim()) reply = visible;
    }
    if (event?.type === 'turn/end') reason = event.data.reason;
  }
  if (reason?.kind !== 'completed') {
    const code = reason?.error?.code;
    if (/credential|authoriz|api.key/i.test(code || '')) throw new Notice('DSH 缺少模型凭据，请在电脑端配置。');
    throw new Notice('DSH 本轮未完成，请在电脑端检查模型或授权。');
  }
  if (!reply) throw new Notice('本轮没有文字回复，请查看 DSH 会话或伙伴墙。');
  return reply;
}

function parseTeam(text, people) {
  const exact = text.match(/^\/组队\s+(\S+)\s+([\s\S]+)/);
  const natural = text.match(/^(?:请)?让\s*(.+?)\s*(?:一起|组队|分头|并行)(?:做|完成)?\s*[:：，,]?\s*(.+)$/s);
  if (!exact && !natural) {
    if (text.startsWith('/组队')) throw new Notice('用法：/组队 伙伴ID,伙伴ID 任务');
    return;
  }
  const [, names, title] = exact || natural;
  const picks = names.split(/[,，、和与+]/).map(x => {
    const name = x.trim().toLowerCase();
    return people.find(a => a.id.toLowerCase() === name) ||
      people.find(a => [a.label, a.id.split('/').pop(), a.bin].some(n => n?.toLowerCase() === name));
  });
  // Conversational phrases like “让我们一起想想” belong to the model.
  if (!exact && !picks.some(Boolean)) return;
  const members = picks.map(target => {
    if (!target) throw new Notice('有伙伴不在当前执行机上，请在伙伴墙选人。');
    if (!target.can_accept) throw new Notice(target.label+' 暂不能接活 · '+target.reason);
    return target.id;
  });
  return {title, members: [...new Set(members)]};
}

export function createPhoneChat({ledger, cwd, getController, remote, createTeam}) {
  const phone = ledger.data.phone ||= {messages: []};
  phone.receipts ||= {};
  const threads = new Map();
  for (const m of phone.messages) {
    if (m.status === 'running') {
      m.status = 'failed';
      m.text = '电脑服务已重启，未重发。请在电脑端查看原会话。';
    }
  }
  const people = id => ledger.data.agents.filter(a => routeOf(a) === id);
  const machine = id => ledger.data.machines.find(m => m.id === id);
  function select(id) {
    if (!id) {
      const available = Boolean(getController());
      return {backend:'DSH', available, reason:available ? '' : '未连接 DSH 会话'};
    }
    const target = machine(id);
    if (target?.status !== 'online') return {backend:'SSH',available:false,reason:'这台电脑未连通'};
    const agents = people(id);
    for (const bin of ['codex','claude','gemini','opencode']) {
      const a = agents.find(x => x.source === 'discovered' && x.bin === bin && x.can_accept);
      if (a) return {backend:a.label, available:true, agentId:a.id};
    }
    return {backend:'SSH',available:false,reason:'这台电脑暂无可用的 CLI'};
  }
  function state() {
    return {...select(''), messages:phone.messages.filter(m => !m.machine_id || machine(m.machine_id)),
      backends:Object.fromEntries(ledger.data.machines.map(m => [m.id, select(m.id)]))};
  }
  async function shortcut(text, id) {
    const command = text.trim();
    const agents = people(id);
    if (/^(?:谁有空|谁能接活|\/伙伴)[?？。！!]*$/.test(command)) {
      const ready = agents.filter(a => a.can_accept).map(a => a.label);
      return ready.length ? ready.join('、')+' 可以接活。' : '暂无可接活伙伴，点伙伴墙查看原因。';
    }
    if (/^(?:查进度|查看进度|进度|\/进度|任务到哪了)[?？。！!]*$/.test(command)) {
      const list = ledger.data.teams.filter(t => t.branches.some(b => routeOf(b) === id)).slice(0,5);
      return list.map(t => {
        const done = t.branches.filter(b => b.status === 'done').length;
        return `${t.title} · ${done}/${t.branches.length} · ${t.substate === 'accepted' ? '已通过' : progress[t.status] || '未知'}`;
      }).join('\n') || '这台电脑暂无任务。';
    }
    const spec = parseTeam(text.trimStart(), agents);
    if (spec) {
      await createTeam(spec);
      return `已派给 ${spec.members.map(x => agents.find(a => a.id === x).label).join('、')} · ${spec.title}`;
    }
  }
  function send({text, machine_id: id = '', client_request_id: requestId}) {
    if (typeof text !== 'string' || !text.trim() || text.includes('\0') || text.length > 4000) throw new Error('请发送 1 到 4000 字');
    if (typeof id !== 'string') throw new Error('找不到这台电脑');
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9]{32}$/.test(requestId))) {
      throw new Error('聊天请求编号无效');
    }
    const fingerprint = requestId && createHash('sha256').update(JSON.stringify([id,text])).digest('hex');
    if (requestId && phone.receipts[requestId]) {
      if (phone.receipts[requestId] !== fingerprint) {
        throw Object.assign(new Error('请求编号已用于另一条消息'), {statusCode:409});
      }
      return {ok:true, replayed:true, chat:state()};
    }
    if (id && !machine(id)) throw new Error('找不到这台电脑');
    const route = select(id);
    const ask = {id:randomUUID(), role:'user', machine_id:id, text, status:'done', at:now()};
    const reply = {id:randomUUID(), role:'assistant', machine_id:id, text:'', status:'running', backend:'伙伴台', at:now()};
    const previousMessages = phone.messages.slice();
    phone.messages.push(ask, reply);
    if (phone.messages.length > 200) {
      const remove = phone.messages.findIndex((m,i) => i%2 === 0 && phone.messages[i+1]?.status !== 'running');
      if (remove >= 0) phone.messages.splice(remove,2);
    }
    if (requestId) phone.receipts[requestId] = fingerprint;
    try { ledger.save(); }
    catch (error) {
      phone.messages = previousMessages;
      if (requestId) delete phone.receipts[requestId];
      throw error;
    }
    // Status and explicit dispatch bypass the model queue, even mid-turn.
    const run = async () => {
      const answer = await shortcut(text, id);
      if (answer !== undefined) return answer;
      reply.backend = route.backend;
      if (!route.available) throw new Notice(route.reason);
      const task = async () => {
        if (!id) return askDsh(getController(), phone, cwd, text, () => ledger.save());
        const prior = [];
        for (let i = 0; i < phone.messages.indexOf(ask); i += 2) {
          const answer = phone.messages[i+1];
          if (answer.machine_id === id && answer.status === 'done' && answer.backend === route.backend) {
            prior.push(phone.messages[i], answer);
          }
        }
        const result = await remote(route.agentId, text, prior.slice(-12));
        if (!result) throw new Notice('远端未返回回答，请检查该机的 CLI 和登录状态。');
        return result;
      };
      const running = (threads.get(id) || Promise.resolve()).then(task,task);
      threads.set(id,running);
      try { return await running; }
      finally { if (threads.get(id) === running) threads.delete(id); }
    };
    setImmediate(async () => {
      const hint = setTimeout(() => {
        if (reply.status === 'running') reply.text = '还在处理，请留意电脑端的授权提示。';
      }, 45000);
      try {
        reply.text = await run();
        reply.status = 'done';
      } catch (error) {
        reply.text = error instanceof Notice ? error.message : '未能完成，请检查电脑上的会话、模型配置或伙伴状态。';
        reply.status = 'failed';
      } finally {
        clearTimeout(hint); reply.at = now(); ledger.save();
      }
    });
    return {ok:true, chat:state()};
  }
  return {send, state};
}
