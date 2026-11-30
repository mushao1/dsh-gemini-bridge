import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const HOST = '127.0.0.1';
const PORT = Number(process.env.DSH_GEMINI_PORT || 43180);
const MAX_PROMPT = 20000;
const MAX_ANSWER = 50000;
const TASK_TIMEOUT = 125000;

export const inject = ['commands', 'tools'];

export function apply(ctx) {
  let enabled = false;
  let tokenRecord = null;
  let pending = null;
  const queue = [];
  const cancelled = new Set();
  let server;
  let stopping = false;
  const cleanups = [];
  const log = ctx.logger('dsh-gemini-bridge');

  const rememberCancelled = id => {
    cancelled.add(id);
    if (cancelled.size > 32) cancelled.delete(cancelled.values().next().value);
  };

  const disable = (reason, revokeToken = false) => {
    enabled = false;
    if (revokeToken) tokenRecord = null;
    if (pending) {
      clearTimeout(pending.timer);
      rememberCancelled(pending.id);
      pending.resolve({ error: reason || 'Gemini bridge disabled.' });
      pending = null;
    }
    while (queue.length) queue.shift().resolve({ error: reason || 'Gemini bridge disabled.' });
  };

  const enqueue = prompt => new Promise(resolve => {
    if (!enabled) return resolve({ error: 'Gemini is off. Run /gemini-on first.' });
    if (!tokenRecord) return resolve({ error: 'Pair Edge first: run /gemini-pair, then paste its token into the Edge extension popup.' });
    if (queue.length >= 4 || pending) return resolve({ error: 'Gemini is busy. Wait for its current answer and try again.' });
    const job = { id: randomBytes(16).toString('hex'), prompt, resolve, timer: undefined };
    job.timer = setTimeout(() => {
      rememberCancelled(job.id);
      if (pending === job) pending = null;
      const qi = queue.indexOf(job);
      if (qi >= 0) queue.splice(qi, 1);
      resolve({ error: 'Timed out waiting for Gemini. Confirm the paired Edge tab is open and Gemini responded.' });
      dispatch();
    }, TASK_TIMEOUT);
    queue.push(job);
    dispatch();
  });

  function dispatch() {
    if (pending || !queue.length || stopping) return;
    pending = queue.shift();
  }

  const bearer = req => {
    const match = /^Bearer ([0-9a-f]{64})$/i.exec(req.headers.authorization || '');
    if (!match || !tokenRecord) return false;
    if (tokenRecord.expiresOnFirstUse && Date.now() - tokenRecord.createdAt > 10 * 60 * 1000) return false;
    const incoming = Buffer.from(match[1], 'hex');
    const expected = Buffer.from(tokenRecord.value, 'hex');
    return incoming.length === expected.length && timingSafeEqual(incoming, expected);
  };

  const send = (res, status, value, origin) => {
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type'
    };
    if (origin && /^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Vary'] = 'Origin';
      headers['Access-Control-Allow-Private-Network'] = 'true';
    }
    res.writeHead(status, headers);
    res.end(JSON.stringify(value));
  };

  const serverDisposer = new Promise(resolve => {
    server = createServer(async (req, res) => {
      const origin = req.headers.origin;
      if (req.method === 'OPTIONS') return send(res, 204, {}, origin);
      if (req.method !== 'POST' || !['/v1/status', '/v1/next', '/v1/result'].includes(req.url)) return send(res, 404, { error: 'Not found.' }, origin);
      if (!bearer(req)) return send(res, 401, { error: 'Not paired or authorization expired.' }, origin);
      let raw = '';
      try {
        for await (const chunk of req) {
          raw += chunk.toString('utf8');
          if (raw.length > 56000) return send(res, 413, { error: 'Request too large.' }, origin);
        }
        const body = raw ? JSON.parse(raw) : {};
        if (req.url === '/v1/status') {
          if (tokenRecord.paired) return send(res, 409, { error: 'Pairing token has already been used; run /gemini-pair for a new one.' }, origin);
          tokenRecord.paired = true;
          tokenRecord.expiresOnFirstUse = false;
          return send(res, 200, { ok: true }, origin);
        }
        if (req.url === '/v1/next') {
          if (!enabled) return send(res, 200, { job: null }, origin);
          if (!pending) dispatch();
          if (!pending || pending.delivered) return send(res, 200, { job: null }, origin);
          pending.delivered = true;
          return send(res, 200, { job: { id: pending.id, prompt: pending.prompt } }, origin);
        }
        if (!body || typeof body.id !== 'string' || typeof body.answer !== 'string' && typeof body.error !== 'string') return send(res, 400, { error: 'Invalid task result.' }, origin);
        if (cancelled.has(body.id)) {
          cancelled.delete(body.id);
          return send(res, 200, { ok: true, stale: true }, origin);
        }
        if (!pending || pending.id !== body.id) return send(res, 409, { error: 'No matching Gemini task is pending.' }, origin);
        const job = pending;
        pending = null;
        clearTimeout(job.timer);
        if (typeof body.error === 'string') job.resolve({ error: body.error.slice(0, 1000) });
        else job.resolve({ answer: body.answer.slice(0, MAX_ANSWER) });
        dispatch();
        return send(res, 200, { ok: true }, origin);
      } catch (error) {
        return send(res, 400, { error: error instanceof SyntaxError ? 'Invalid JSON.' : 'Request failed.' }, origin);
      }
    });
    server.on('error', error => {
      log.error('Gemini bridge listener failed: %s', error.message);
      disable('Gemini local listener failed.', true);
    });
    server.listen(PORT, HOST, () => resolve(() => new Promise(done => server.close(() => done()))));
  });

  const pair = () => {
    const value = randomBytes(32).toString('hex');
    tokenRecord = { value, createdAt: Date.now(), expiresOnFirstUse: true, paired: false };
    enabled = true;
    return `Paste this one-time pairing token into the Edge Gemini extension popup:\n${value}\nToken expires if not used for 10 minutes. Keep it private; /gemini-off disables the bridge.`;
  };

  const registerCommand = (name, description, handler) => cleanups.push(ctx.commands.register({ name, description, handler: async ({ rawInput }) => {
    try { return { kind: 'success', text: await handler(rawInput || '') }; }
    catch (error) { return { kind: 'error', text: error?.message || String(error) }; }
  } }));

  registerCommand('gemini-pair', 'Enable Gemini and issue a temporary token to pair one Edge Gemini tab.', () => pair());
  registerCommand('gemini-on', 'Enable the DSH Gemini reference tool.', () => {
    enabled = true;
    return tokenRecord ? 'Gemini bridge is on. The paired Edge tab is ready.' : 'Gemini is on, but Edge is not paired. Run /gemini-pair and enter its token in the Edge extension.';
  });
  registerCommand('gemini-off', 'Disable the Gemini bridge and cancel pending requests.', () => { disable('Gemini bridge turned off.'); return 'Gemini bridge is off; pending requests were cancelled.'; });
  registerCommand('gemini', 'Ask the paired Gemini tab a question explicitly; use /gemini-on first.', async prompt => {
    const question = prompt.trim();
    if (!question) return 'Usage: /gemini your question';
    if (question.length > MAX_PROMPT) return `Question too long (max ${MAX_PROMPT} characters).`;
    const result = await enqueue(question);
    return result.error ? `Gemini bridge: ${result.error}` : `Gemini reference (verify important claims):\n\n${result.answer}`;
  });

  cleanups.push(ctx.tools.register({
    name: 'ask_gemini',
    description: 'Ask Gemini in the explicitly paired Edge tab for an additional reference. Only call when the user asks for Gemini input, or after you have clearly decided a second opinion is needed. The user can enable/disable this bridge with /gemini-on and /gemini-off. Do not send secrets, personal data, or unrelated conversation context; pass only the specific question.',
    parameters: { type: 'object', properties: { question: { type: 'string', description: 'One specific question to send to Gemini; do not include unrelated chat history or secrets.' } }, required: ['question'], additionalProperties: false },
    output: {
      schema: { type: 'object', properties: { answer: { type: 'string', description: 'Gemini’s response for DSH to use as an unverified reference.' } }, required: ['answer'], additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: String(value?.answer || '') }]
    },
    timeoutMs: TASK_TIMEOUT + 5000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const question = typeof args?.question === 'string' ? args.question.trim() : '';
      if (!question || question.length > MAX_PROMPT) throw new Error(`Question must contain 1–${MAX_PROMPT} characters.`);
      if (exec.signal.aborted) throw new Error('Request cancelled.');
      const result = await enqueue(question);
      if (result.error) throw new Error(result.error);
      return { answer: result.answer };
    }
  }, { when: () => enabled }));

  ctx.effect(() => {
    stopping = false;
    serverDisposer.then(dispose => { if (stopping) dispose(); });
    return () => {
      stopping = true;
      disable('DSH Gemini plugin unloaded.', true);
      for (const cleanup of cleanups.splice(0)) cleanup();
      void serverDisposer.then(dispose => dispose());
    };
  });

  return () => {
    stopping = true;
    disable('DSH Gemini plugin unloaded.', true);
  };
}
