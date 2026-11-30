const API = 'http://127.0.0.1:43180/v1';
const KEY = 'dshGeminiPair';
const PERIOD = 1600;
let polling = false;

async function post(path, token, body = {}) {
  const response = await fetch(`${API}/${path}`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', credentials: 'omit', redirect: 'error'
  });
  let data;
  try { data = await response.json(); } catch { throw new Error(`Invalid JSON from /${path} (${response.status})`); }
  if (!response.ok) throw new Error(data?.error || `/${path} failed (${response.status})`);
  return data;
}
async function state() { return (await chrome.storage.session.get(KEY))[KEY] || null; }
async function setState(s) { await chrome.storage.session.set({ [KEY]: s }); }
async function clearState() { await chrome.storage.session.remove(KEY); }
async function status(tabId) { return { paired: Boolean(await state()), tabId }; }

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg?.type === 'PAIR') {
      const token = String(msg.token || '').trim();
      const tabId = msg.tabId;
      if (!token || !Number.isInteger(tabId)) throw new Error('Token and active tab are required.');
      const tab = await chrome.tabs.get(tabId);
      if (!tab.url || !/^https:\/\/gemini\.google\.com\//.test(tab.url)) throw new Error('Select an active gemini.google.com tab first.');
      const result = await post('status', token, {});
      if (result?.ok !== true) throw new Error('Pair validation was not accepted.');
      await setState({ token, tabId, pairedAt: Date.now() });
      startPoll(); return { ok: true };
    }
    if (msg?.type === 'DISCONNECT') { await clearState(); polling = false; return { ok: true }; }
    if (msg?.type === 'STATE') return await status(msg.tabId);
    if (msg?.type === 'CONTENT_JOB') {
      const s = await state();
      if (!s || sender.tab?.id !== s.tabId) throw new Error('This tab is not paired.');
      return await post('result', s.token, msg.payload);
    }
    throw new Error('Unsupported request.');
  })().then(reply).catch(e => reply({ error: e.message }));
  return true;
});

async function startPoll() {
  if (polling) return;
  polling = true;
  while (polling) {
    const s = await state();
    if (!s) { polling = false; break; }
    try {
      const tab = await chrome.tabs.get(s.tabId);
      if (!tab.url || !/^https:\/\/gemini\.google\.com\//.test(tab.url)) throw new Error('Paired tab navigated away from Gemini.');
      const data = await post('next', s.token, {});
      if (data?.job) {
        if (typeof data.job.id !== 'string' || typeof data.job.prompt !== 'string' || !data.job.prompt.trim()) throw new Error('Malformed task from host.');
        await chrome.tabs.sendMessage(s.tabId, { type: 'RUN_JOB', job: data.job });
      } else if (data?.job !== null) throw new Error('Malformed /next response.');
    } catch (e) {
      // Auth/transport errors fail closed: do not keep polling or retain a stale token.
      await clearState(); polling = false;
      try { await chrome.runtime.sendMessage({ type: 'PAIR_ERROR', error: e.message }); } catch { /* popup may be closed */ }
      break;
    }
    await new Promise(resolve => setTimeout(resolve, PERIOD));
  }
}
chrome.runtime.onStartup.addListener(startPoll);
chrome.runtime.onInstalled.addListener(startPoll);
chrome.tabs.onRemoved.addListener(async id => { const s = await state(); if (s?.tabId === id) { await clearState(); polling = false; } });
