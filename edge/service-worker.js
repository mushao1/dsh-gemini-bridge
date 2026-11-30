const API = 'http://127.0.0.1:43180/v1';
const KEY = 'dshGeminiPair';
const ALARM = 'dsh-gemini-poll';
let polling = false;

async function post(path, token, body = {}, timeoutMs = 26000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(`${API}/${path}`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal
    });
  } finally { clearTimeout(timeout); }
  let data;
  try { data = await response.json(); } catch { throw new Error(`Invalid JSON from /${path} (${response.status})`); }
  if (!response.ok) throw new Error(data?.error || `/${path} failed (${response.status})`);
  return data;
}
async function state() { return (await chrome.storage.session.get(KEY))[KEY] || null; }
async function setState(s) { await chrome.storage.session.set({ [KEY]: s }); }
async function clearState() { await chrome.storage.session.remove(KEY); }
async function status(tabId) {
  const s = await state();
  if (!s) return { paired: false };
  try {
    const host = await post('state', s.token, {});
    return { paired: true, tabId: s.tabId, hostOnline: true, enabled: host.enabled === true };
  } catch (error) {
    return { paired: true, tabId: s.tabId, hostOnline: false, error: error.message };
  }
}
async function isAuthFailure(error) { return /(?:401|403|Not paired|authorization expired|Pairing has changed|browser is not paired)/i.test(error?.message || ''); }
async function reportTaskError(s, job, error) {
  try {
    if (await isActive(s, job.id)) await post('result', s.token, { id: job.id, error: String(error?.message || error || 'Gemini tab could not receive the task.').slice(0, 1000) });
  } catch { /* Host timeout remains the final fallback if its connection is unavailable. */ }
}
async function pollOnce() {
  if (polling) return;
  polling = true;
  let s;
  try {
    s = await state();
    if (!s) return;
    const tab = await chrome.tabs.get(s.tabId);
    if (!tab.url || !/^https:\/\/gemini\.google\.com\//.test(tab.url)) throw new Error('Paired tab navigated away from Gemini.');
    const host = await post('state', s.token, {});
    if (host?.enabled !== true) return;
    const data = await post('next', s.token, { wait: true });
    if (data?.job) {
      if (typeof data.job.id !== 'string' || !data.job.id || typeof data.job.prompt !== 'string' || !data.job.prompt.trim()) throw new Error('Malformed task from host.');
      try {
        await chrome.tabs.sendMessage(s.tabId, { type: 'RUN_JOB', job: data.job });
      } catch (error) {
        await reportTaskError(s, data.job, error);
      }
    } else if (data?.job !== null) throw new Error('Malformed /next response.');
  } catch (error) {
    // Only revoke credentials for explicit auth failures or a closed/navigated paired tab.
    // Transient loopback/network failures should be retried by the next visible-tab poll/alarm.
    const message = error?.message || String(error);
    const tabUnavailable = /(?:No tab with id|invalid tab|navigated away from Gemini)/i.test(message);
    if (s && (tabUnavailable || await isAuthFailure(error))) {
      await clearState();
      await chrome.alarms.clear(ALARM);
      try { await chrome.runtime.sendMessage({ type: 'PAIR_ERROR', error: message }); } catch { /* popup may be closed */ }
    }
  } finally {
    polling = false;
  }
}
async function isActive(s, id) {
  if (!s || typeof id !== 'string' || !id) return false;
  const result = await post('check', s.token, { id });
  return result?.active === true;
}
async function startPolling() {
  await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  void pollOnce();
}

chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) void pollOnce(); });
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg?.type === 'POLL') { await pollOnce(); return { ok: true }; }
    if (msg?.type === 'CHECK_JOB') {
      const s = await state();
      if (!s || sender.tab?.id !== s.tabId) return { active: false };
      return { active: await isActive(s, msg.id) };
    }
    if (msg?.type === 'PAIR') {
      const pairingCode = String(msg.token || '').trim();
      const tabId = msg.tabId;
      if (!pairingCode || !Number.isInteger(tabId)) throw new Error('Pairing code and active tab are required.');
      const tab = await chrome.tabs.get(tabId);
      if (!tab.url || !/^https:\/\/gemini\.google\.com\//.test(tab.url)) throw new Error('Select an active gemini.google.com tab first.');
      const result = await post('status', pairingCode, {});
      if (result?.ok !== true || typeof result.token !== 'string' || !/^[0-9a-f]{64}$/i.test(result.token)) throw new Error('Pair validation did not return a valid session token.');
      await setState({ token: result.token, tabId, pairedAt: Date.now() });
      await startPolling(); return { ok: true };
    }
    if (msg?.type === 'DISCONNECT' && !sender.tab) {
      const s = await state();
      await clearState();
      await chrome.alarms.clear(ALARM);
      if (s) await post('disconnect', s.token, {}, 3000).catch(() => {});
      return { ok: true };
    }
    if (msg?.type === 'STATE') return await status(msg.tabId);
    if (msg?.type === 'CONTENT_JOB') {
      const s = await state();
      if (!s || sender.tab?.id !== s.tabId) throw new Error('This tab is not paired.');
      if (!(await isActive(s, msg.payload?.id))) throw new Error('Task is no longer active; result discarded.');
      return await post('result', s.token, msg.payload);
    }
    throw new Error('Unsupported request.');
  })().then(reply).catch(e => reply({ error: e.message }));
  return true;
});
chrome.runtime.onStartup.addListener(() => { void startPolling(); });
chrome.runtime.onInstalled.addListener(() => { void startPolling(); });
chrome.tabs.onRemoved.addListener(async id => { const s = await state(); if (s?.tabId === id) { await clearState(); await chrome.alarms.clear(ALARM); } });
