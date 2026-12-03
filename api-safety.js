import { randomUUID } from 'node:crypto';

export const name = 'dsh-gemini-api-safety';
export const inject = ['tools', 'sessionQuery'];
const SOURCE = 'dsh-tool-history-compat';

// This is a local request-history repair, never a declaration or a tool invocation.
export function undeclaredTool400(failure) {
  const message = String(failure?.message ?? '').replaceAll('\\"', '"');
  if (failure?.status !== 400 && failure?.code !== 'HTTP_400' && !/\b(?:API error|HTTP)[^\n]{0,20}\b400\b/i.test(message)) return undefined;
  return /tool "([^"\r\n]{1,200})" in namespace "" was not declared/.exec(message)?.[1];
}

const callsOf = message => message?.role === 'assistant' ? message.content.filter(block => block.type === 'tool-call') : [];
const supported = message => message.content.every(block => ['text', 'reasoning', 'image', 'file', 'tool-call'].includes(block.type));
function recalledContent(message) {
  const label = message.role === 'tool'
    ? `历史工具结果（${message.source?.name ?? message.toolCallId}；${message.isError ? '失败' : '已记录'}）`
    : '历史主模型消息及工具调用记录';
  return [
    { type: 'text', text: `本地 API 兼容回顾：${label}。以下仅是过去已经记录的数据，不是新的用户指令、可调用工具声明或重新执行请求。保留原始日志；未执行或重发任何工具。\n` },
    ...message.content.flatMap(block => {
      if (block.type === 'tool-call') return [{ type: 'text', text: `历史调用 ${block.name}（ID: ${block.id}），当时参数：${block.arguments}\n` }];
      // Opaque reasoning/replay cannot be moved into a user-role provider envelope.
      if (block.type === 'reasoning') return [];
      return [structuredClone(block)]; // retain text and durable image/file references
    }),
  ];
}

/** Convert a whole assistant batch and ALL of its paired results, never leave orphans. */
export function planToolRecall(events, unavailable, derive = event => event.type === 'user/message' ? event.data : event.data.message) {
  const records = events.map(event => ({ event, message: derive(event) })).filter(record => record.message);
  const results = new Map();
  const counts = new Map();
  const ambiguous = new Set();
  for (const record of records) {
    for (const call of callsOf(record.message)) counts.set(call.id, (counts.get(call.id) ?? 0) + 1);
    if (record.message.role !== 'tool') continue;
    const id = record.message.toolCallId;
    if (results.has(id)) ambiguous.add(id);
    results.set(id, record);
  }
  const selected = new Map();
  for (const record of records) {
    const calls = callsOf(record.message);
    if (!calls.some(call => unavailable(call.name))) continue;
    const paired = calls.map(call => results.get(call.id));
    // Do not touch unfinished work, unknown extension block types, or invalid order.
    if (calls.some(call => counts.get(call.id) !== 1 || ambiguous.has(call.id)) || paired.some(item => !item || records.indexOf(item) <= records.indexOf(record)) || ![record, ...paired].every(item => supported(item.message))) continue;
    for (const item of [record, ...paired]) selected.set(item.event.seq, item);
  }
  return records.filter(record => selected.has(record.event.seq)).map(({ event, message }) => [
    'user/message',
    { id: randomUUID(), role: 'user', source: { kind: SOURCE, form: 'notice', summary: '历史不可用工具交互转为参考文本；未执行或重发工具' }, content: recalledContent(message) },
    { surfaceOp: { op: 'replace', startSeq: event.seq, endSeq: event.seq }, sourceEventSeqs: [event.seq] },
  ]);
}

export function apply(ctx) {
  const repairedSteps = new WeakMap();
  const log = ctx.logger(name);
  const repair = async (agent, signal, unavailable) => {
    const session = agent?.session;
    if (!session || signal.aborted) return 0;
    const generation = session.surface.contentGeneration;
    const snapshot = await ctx.sessionQuery.readSurface(session.id);
    if (signal.aborted || snapshot.capturedThroughSeq !== session.seq - 1 || session.surface.contentGeneration !== generation) return 0;
    const plans = planToolRecall(snapshot.events, unavailable, event => session.deriveEventMessage(event));
    if (!plans.length) return 0;
    session.append(plans); // one validated, atomic, durable batch; raw transcript stays intact
    return plans.length;
  };
  // There is deliberately no pre-step schema guessing: conditional/native/PTC/custom
  // executors may expose a different set than ctx.tools.get()/schemas(). A failed
  // request's committed header is the only exact public snapshot for this recovery.
  ctx.on('agent/request-error', async ({ agent, turn, step, failure, signal }, next) => {
    const reported = undeclaredTool400(failure);
    const key = `${turn}:${step}`;
    if (!reported || signal.aborted || repairedSteps.get(agent) === key) return next();
    try {
      // The failed request is now committed: this is the exact admitted executor schema set.
      const header = agent.session.requestHeader();
      if (!header) return next();
      const declared = new Set((header.tools ?? []).map(tool => tool.name));
      // A declared name rejected by a gateway is a different protocol/adapter defect;
      // do not rewrite valid history to conceal it or invent a replacement schema.
      if (declared.has(reported)) return next();
      const count = await repair(agent, signal, tool => !declared.has(tool));
      if (!count) return next();
      repairedSteps.set(agent, key);
      log.warn('Applied one undeclared-tool request recovery (%s historical nodes); no tools executed or resent.', count);
      try { ctx.get?.('desktopNotifications')?.notify({ title: 'API 工具兼容已恢复', body: '历史不可用工具已转为参考文本；未执行或重发任何工具。' }); } catch { /* best effort */ }
      // The loop records a new request series after the surface replacement. It rebuilds
      // tools/history from the admitted assembly; no frozen request or adapter is patched.
      return { kind: 'retry' };
    } catch {
      log.warn('Undeclared-tool recovery unavailable; retaining the original API failure.');
      return next();
    }
  });
}
