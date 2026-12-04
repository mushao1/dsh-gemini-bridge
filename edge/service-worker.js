const API = 'http://127.0.0.1:43180/v1';
const KEY = 'dshGeminiPair';
// The popup cannot import this worker, so it records a candidate pairing in local storage; this
// key is what the popup may reuse to reconnect silently.
const PAIR_MEMORY = 'dshGeminiLastPair';
const ALARM = 'dsh-gemini-poll';
// Only local storage holds entries: it survives browser and extension restarts and never syncs.
const AREA = 'local';
let polling = false;
const FIXED_ORIGIN = 'chrome-extension://laeifjceckiaddmbicgacfgfdjbkeoob';
const PAUSED = 'dshGeminiAutoPaused';
let recovering;
let lifecycleEpoch = 0;
let stopRequested = false;
let storageQueue = Promise.resolve();
let connectionIssue;
const adapterRepairs = new Map();
// Repair only the page adapter. This never submits or replays a Gemini task.
async function pageAdapter(tabId, budgetMs = PAGE_IPC_TIMEOUT_MS) {
  const deadline = Date.now() + budgetMs;
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error('Gemini page adapter installation timed out.');
    return ms;
  };
  const within = async (send, ms, label) => {
    const result = await messageWithin(() => { remaining(); return send(); }, Math.min(ms, remaining()), label);
    remaining(); // A throttled timer must not accept a response after the total deadline.
    return result;
  };
  const shared = adapterRepairs.get(tabId);
  if (shared) return await within(() => shared, remaining(), 'Adapter installation');
  const repair = (async () => {
    const ping = ms => within(() => chrome.tabs.sendMessage(tabId, { type: 'PING' }), ms, 'PING');
    let firstError;
    try {
      const page = await ping(chrome.scripting?.executeScript ? Math.min(1000, remaining()) : remaining());
      if (page?.ready === true) return page;
    } catch (error) { firstError = error; }
    if (!chrome.scripting?.executeScript || Date.now() >= deadline) throw new Error('Gemini page adapter unavailable. Refresh the Gemini tab after reloading the extension, then reconnect.' + (firstError ? ' ' + firstError.message : ''));
    // Recheck the exact tab before injecting. Never open, navigate, activate or clear it.
    const tab = await within(() => chrome.tabs.get(tabId), remaining(), 'tabs.get');
    if (!isGemini(tab)) throw new Error('Paired tab navigated away from Gemini.');
    let installationError;
    try {
      const available = remaining();
      // Loading pages may never reach document_idle. Inject now, and reserve part of the
      // SAME budget for a final PING: a missing installation acknowledgement is not proof
      // that the receiver is missing. Never resend RUN_JOB to test page availability.
      await within(() => chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'], injectImmediately: true }), available - Math.min(1000, available / 2), 'Adapter installation');
    } catch (error) { installationError = error; }
    let page;
    try { page = await ping(remaining()); }
    catch (error) { throw installationError || error; }
    if (page?.ready !== true) throw installationError || new Error('Gemini page adapter did not respond after installation. Check extension site access for gemini.google.com.');
    return page;
  })();
  adapterRepairs.set(tabId, repair);
  try { return await repair; } finally { if (adapterRepairs.get(tabId) === repair) adapterRepairs.delete(tabId); }
}
const PAGE_IPC_TIMEOUT_MS = 5000;
// run() has a 300-second deadline, followed by at most 3 * 12-second result uploads
// and 1.5 seconds of retry backoff. Leave 7.5 seconds of acknowledgement headroom.
const RUN_JOB_TIMEOUT_MS = 345000;

// Chromium may suspend or heavily throttle a renderer whose entire browser window is
// minimized. Restore only the paired Gemini window for the task, without focusing it,
// so DSH remains in front. The lease is restored only when the user did not manually
// focus or otherwise change that window while the task was running.
async function wakeMinimizedGeminiWindow(tab) {
  if (!Number.isInteger(tab?.windowId) || !chrome.windows?.get || !chrome.windows?.update) return null;
  const window = await messageWithin(() => chrome.windows.get(tab.windowId), PAGE_IPC_TIMEOUT_MS, 'windows.get');
  if (window?.state !== 'minimized') return null;
  const lease = { windowId: tab.windowId, userFocused: false, focusListener: undefined };
  const focusChanged = focusedWindowId => {
    if (focusedWindowId === lease.windowId) lease.userFocused = true;
  };
  if (chrome.windows.onFocusChanged?.addListener) {
    lease.focusListener = focusChanged;
    chrome.windows.onFocusChanged.addListener(focusChanged);
  }
  try {
    await messageWithin(() => chrome.windows.update(tab.windowId, { state: 'normal', focused: false }), PAGE_IPC_TIMEOUT_MS, 'windows.update');
  } catch (error) {
    if (lease.focusListener && chrome.windows.onFocusChanged?.removeListener) chrome.windows.onFocusChanged.removeListener(lease.focusListener);
    throw new Error(`Gemini 窗口处于最小化状态，无法在不抢占前台的情况下恢复网页渲染：${error.message}`);
  }
  return lease;
}

async function restoreMinimizedGeminiWindow(lease) {
  if (!lease || !chrome.windows?.get || !chrome.windows?.update) return;
  try {
    const window = await messageWithin(() => chrome.windows.get(lease.windowId), PAGE_IPC_TIMEOUT_MS, 'windows.get');
    // A focused window, or one the user focused during the task, is no longer ours
    // to minimize. This preserves an intentional manual restore.
    if (!lease.userFocused && window?.state === 'normal' && window.focused !== true) {
      await messageWithin(() => chrome.windows.update(lease.windowId, { state: 'minimized', focused: false }), PAGE_IPC_TIMEOUT_MS, 'windows.update');
    }
  } catch {
    // The task result is already decided. A closed window or a late browser API failure
    // must not replace it with a cleanup error.
  } finally {
    if (lease.focusListener && chrome.windows.onFocusChanged?.removeListener) chrome.windows.onFocusChanged.removeListener(lease.focusListener);
  }
}
async function messageWithin(send, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(send),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} acknowledgement timed out.`)), timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}
function mutateStorage(change) {
  const operation = storageQueue.then(change);
  storageQueue = operation.catch(() => {});
  return operation;
}
function assertCurrent(epoch) {
  if (epoch !== lifecycleEpoch) throw new Error('Connection operation was cancelled by a newer action.');
}
const isGemini = tab => !!tab?.url && /^https:\/\/gemini\.google\.com\//.test(tab.url);
const fixedExtension = () => pairingOrigin() === FIXED_ORIGIN;
// Fixed single-machine mode has one switch: the Host. Legacy pause must not
// require a second browser-side connect click after DSH is enabled again.
const locallyPaused = async () => !fixedExtension() && !!(await chrome.storage[AREA].get(PAUSED))[PAUSED];

/** Resolve once for all popup/alarm callers; never switch an existing live tab. */
async function automaticState(pollOwner = false) {
  // A status view must not change the tab identity while its receiver owns /next.
  // Only the next poll may select a replacement after the previous poll settles.
  if (polling && !pollOwner) return await state();
  if (stopRequested) return null;
  if (!fixedExtension()) return await state();
  if ((await locallyPaused())) return null;
  if (recovering) return await recovering;
  const epoch = lifecycleEpoch;
  recovering = (async () => {
    const saved = await state() || (await chrome.storage[AREA].get(PAIR_MEMORY))[PAIR_MEMORY];
    // The pinned extension origin may recover the SAME machine token, not rotate it.
    // The Host remembers off/revoked preferences; /bind never re-enables a saved off.
    const binding = await post('bind', undefined, {}, 5000);
    if (!binding?.ok || !/^[0-9a-f]{64}$/.test(binding.token || '')) throw new Error('Invalid fixed binding response.');
    const host = await post('state', binding.token, {}, 5000);
    if ((await locallyPaused())) return null;
    if (Number.isInteger(saved?.tabId)) {
      // A timeout is not evidence that the old tab vanished: do not switch tabs on it.
      const tab = await messageWithin(() => chrome.tabs.get(saved.tabId), PAGE_IPC_TIMEOUT_MS, 'tabs.get').catch(error => {
        if (/timed out/i.test(error?.message || '')) throw error;
        return null;
      });
      if (isGemini(tab)) {
        const active = { ...saved, token: binding.token, fixed: true };
        await setState(active, epoch);
        return active;
      }
      // In single-machine mode an old non-Gemini tab must not strand the connection.
      // The delivered-task guard below still prevents moving any in-flight work.
    }
    // A delivered request belongs to the old tab even if it vanished. An undelivered
    // request can safely wait for a replacement; it has not touched Gemini yet.
    if (host.busy && host.delivered !== false) throw new Error('A task still belongs to the previous Gemini tab. Wait for cancellation/timeout before reconnecting.');
    const tabs = await messageWithin(() => chrome.tabs.query({ url: 'https://gemini.google.com/*' }), PAGE_IPC_TIMEOUT_MS, 'tabs.query');
    // Prefer the foreground candidate, then deterministic tab ID; do not activate tabs.
    tabs.sort((a, b) => Number(b.active) - Number(a.active) || a.id - b.id);
    const scanDeadline = Date.now() + PAGE_IPC_TIMEOUT_MS;
    let issue = tabs.length ? 'Gemini 页面尚未就绪：请登录并保留一个空输入框、非生成中的 Gemini 页面。' : '没有找到 Gemini 标签页，请打开 https://gemini.google.com/ 并登录。';
    for (const tab of tabs) {
      if (Date.now() >= scanDeadline) break; // One scan budget, not 5 seconds per stalled tab.
      assertCurrent(epoch);
      if (!isGemini(tab)) continue;
      const page = await pageAdapter(tab.id, scanDeadline - Date.now()).catch(error => { issue = error.message; return null; });
      if (page?.ready !== true || page.busy || page.composerEmpty !== true) continue;
      const active = { token: binding.token, tabId: tab.id, pairedAt: saved?.pairedAt ?? Date.now(), fixed: true };
      if ((await locallyPaused())) return null;
      await setState(active, epoch);
      connectionIssue = undefined;
      return active;
    }
    connectionIssue = issue;
    // Keep the credential but not a dead tab id. A later content poll/alarm retries.
    await mutateStorage(async () => {
      assertCurrent(epoch);
      await chrome.storage[AREA].set({ [PAIR_MEMORY]: { token: binding.token, pairedAt: saved?.pairedAt, fixed: true } });
      await chrome.storage[AREA].remove(KEY);
    });
    return null;
  })();
  try { return await recovering; } finally { recovering = undefined; }
}
/** Run one worker-lifetime task once, however many times the worker script is evaluated. */
function single(task) {
  globalThis.__dshGeminiStarted ??= task();
}

async function post(path, token, body = {}, timeoutMs = 26000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${API}/${path}`, {
      method: 'POST',
      headers: { ...(token ? { 'Authorization': `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify(body), cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal
    });
    let data;
    try { data = await response.json(); } catch { throw new Error(`Invalid JSON from /${path} (${response.status})`); }
    if (!response.ok) throw new Error(data?.error || `/${path} failed (${response.status})`);
    return data;
  } finally { clearTimeout(timeout); }
}
/** Retain the session credential locally; the original pairing code was consumed by /status. */
async function remember(s) { await chrome.storage[AREA].set({ [PAIR_MEMORY]: { origin: pairingOrigin(), tabId: s.tabId, token: s.token, pairedAt: s.pairedAt } }); }
/** This extension's own origin; the Host binds a saved pairing to it. */
function pairingOrigin() {
  try { return chrome.runtime.getURL('').replace(/\/$/, ''); } catch { return ''; }
}
async function state() { return (await chrome.storage[AREA].get(KEY))[KEY] || null; }
async function setState(s, epoch = lifecycleEpoch, resume = false) {
  await mutateStorage(async () => {
    assertCurrent(epoch);
    if (resume) await chrome.storage[AREA].remove(PAUSED);
    await chrome.storage[AREA].set({ [KEY]: s, [PAIR_MEMORY]: { origin: pairingOrigin(), tabId: s.tabId, token: s.token, pairedAt: s.pairedAt, fixed: s.fixed === true } });
  });
  assertCurrent(epoch);
  if (resume) stopRequested = false;
}
// A failed old poll must not remove a newly reconnected identity, even when storage
// work overlaps. All connection mutations share this queue; recheck after the read.
async function clearStateIfCurrent(s, epoch) {
  return await mutateStorage(async () => {
    if (epoch !== lifecycleEpoch) return false;
    const current = await state();
    if (epoch !== lifecycleEpoch || current?.token !== s.token || current?.tabId !== s.tabId || current?.pairedAt !== s.pairedAt) return false;
    await chrome.storage[AREA].remove(KEY);
    if (!fixedExtension()) await chrome.alarms.clear(ALARM);
    return true;
  });
}
async function checkTab(tabId) {
  if (!Number.isInteger(tabId)) throw new Error('Select your Gemini tab first.');
  const tab = await messageWithin(() => chrome.tabs.get(tabId), PAGE_IPC_TIMEOUT_MS, 'tabs.get');
  if (!tab.url || !/^https:\/\/gemini\.google\.com\//.test(tab.url)) throw new Error('Select a gemini.google.com tab first.');
  return await pageAdapter(tabId);
}
async function status(tabId) {
  let s;
  try { s = await automaticState(); }
  catch (error) { return { paired: false, fixed: fixedExtension(), hostOnline: false, error: error.message }; }
  if (fixedExtension() && !s) return { paired: false, fixed: true, hostOnline: polling ? undefined : true, error: connectionIssue || '打开并登录 Gemini 后自动连接；咨询开关由 DSH 统一控制，无需点击连接。' };
  if (!s) {
    // Paired before, but the credential is gone (new extension origin after a reload, cleared storage).
    const previous = (await chrome.storage[AREA].get(PAIR_MEMORY))[PAIR_MEMORY];
    return { paired: false, reconnectable: /^[0-9a-f]{64}$/i.test(previous?.token || '') };
  }
  try {
    const host = await post('state', s.token, {}, 5000);
    const page = await checkTab(s.tabId).then(page => ({ contentOnline: true, adapterVersion: page.version, pageBusy: page.busy === true, composerAvailable: page.composerAvailable, composerEmpty: page.composerEmpty === true }), error => ({ contentOnline: false, error: error.message }));
    return { paired: true, fixed: s.fixed === true, tabId: s.tabId, hostOnline: true, enabled: host.enabled === true, ...page };
  } catch (error) {
    return { paired: true, fixed: s.fixed === true || fixedExtension(), tabId: s.tabId, hostOnline: false, error: error.message };
  }
}
async function isAuthFailure(error) { return /(?:401|403|Not paired|authorization expired|Pairing has changed|browser is not paired)/i.test(error?.message || ''); }
async function reportTaskError(s, job, error, epoch) {
  try {
    if (epoch !== lifecycleEpoch || stopRequested) return;
    if (await isActive(s, job.id) && epoch === lifecycleEpoch && !stopRequested) await post('result', s.token, { id: job.id, error: String(error?.message || error || 'Gemini tab could not receive the task.').slice(0, 1000) }, 5000);
  } catch { /* Host timeout remains the final fallback if its connection is unavailable. */ }
}
async function pollOnce() {
  if (polling) return;
  polling = true;
  const epoch = lifecycleEpoch;
  let s;
  try {
    s = await automaticState(true);
    assertCurrent(epoch);
    if (!s) return;
    const tab = await messageWithin(() => chrome.tabs.get(s.tabId), PAGE_IPC_TIMEOUT_MS, 'tabs.get');
    assertCurrent(epoch);
    if (!tab.url || !/^https:\/\/gemini\.google\.com\//.test(tab.url)) throw new Error('Paired tab navigated away from Gemini.');
    const host = await post('state', s.token, {}, 5000);
    assertCurrent(epoch);
    if (host?.enabled !== true) return;
    // The explicitly paired tab may be in the background while the user works in DSH.
    // Do not gate delivery on document.visibilityState: MV3 alarms also poll hidden tabs.
    // If its content script is missing, /next + RUN_JOB reports that error to DSH instead
    // of silently leaving the question queued until the Host timeout.
    if (stopRequested || (await locallyPaused())) return;
    assertCurrent(epoch);
    const data = await post('next', s.token, { wait: true });
    assertCurrent(epoch);
    if (stopRequested || (await locallyPaused())) return;
    assertCurrent(epoch);
    if (data?.job) {
      if (typeof data.job.id !== 'string' || !data.job.id || typeof data.job.prompt !== 'string' || !data.job.prompt.trim()) throw new Error('Malformed task from host.');
      try {
        let windowLease;
        try {
          // A minimized browser window can suspend Gemini's renderer even though the
          // tab itself still exists. Restore it without focusing it before PING/RUN_JOB.
          windowLease = await wakeMinimizedGeminiWindow(tab);
          // A saved tab can outlive an extension reload. Repair its missing receiver before
          // the first RUN_JOB, never retry RUN_JOB after an uncertain send.
          if (chrome.scripting?.executeScript) await pageAdapter(s.tabId);
          assertCurrent(epoch);
          if (stopRequested || (await locallyPaused())) throw new Error('Automatic connection stopped before task delivery.');
          assertCurrent(epoch);
          const result = await messageWithin(() => chrome.tabs.sendMessage(s.tabId, { type: 'RUN_JOB', job: data.job }), RUN_JOB_TIMEOUT_MS, 'RUN_JOB');
          if (result?.error) throw new Error(result.error);
        } catch (error) {
          await reportTaskError(s, data.job, error, epoch);
        } finally {
          await restoreMinimizedGeminiWindow(windowLease);
        }
      } catch (error) {
        await reportTaskError(s, data.job, error, epoch);
      }
    } else if (data?.job !== null) throw new Error('Malformed /next response.');
  } catch (error) {
    // Only revoke credentials for explicit auth failures or a closed/navigated paired tab.
    // Transient loopback/network failures should be retried by the next visible-tab poll/alarm.
    const message = error?.message || String(error);
    const tabUnavailable = /(?:No tab with id|invalid tab|navigated away from Gemini)/i.test(message);
    if (s && (tabUnavailable || await isAuthFailure(error)) && await clearStateIfCurrent(s, epoch)) {
      if (epoch === lifecycleEpoch) {
        try { await messageWithin(() => chrome.runtime.sendMessage({ type: 'PAIR_ERROR', error: message }), PAGE_IPC_TIMEOUT_MS, 'PAIR_ERROR'); } catch { /* popup may be closed */ }
      }
    }
  } finally {
    polling = false;
  }
}
async function isActive(s, id) {
  if (!s || typeof id !== 'string' || !id) return false;
  const result = await post('check', s.token, { id }, 5000);
  return result?.active === true;
}
async function startPolling() {
  await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  void pollOnce();
}
/** A fresh worker has no alarm; a saved pairing should bring the loop back without any click. */
single(async () => {
  if (fixedExtension()) await mutateStorage(() => chrome.storage[AREA].remove(PAUSED));
  const saved = await state();
  if (saved) await remember(saved);
  if (saved || fixedExtension()) await startPolling();
});

chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === ALARM) void pollOnce(); });
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    if (msg?.type === 'POLL') { await pollOnce(); return { ok: true }; }
    if (msg?.type === 'CHECK_JOB') {
      const epoch = lifecycleEpoch;
      if (stopRequested || (await locallyPaused())) return { active: false };
      const s = await state();
      if (!s || sender.tab?.id !== s.tabId) return { active: false };
      const active = await isActive(s, msg.id);
      const paused = (await locallyPaused());
      return { active: active && epoch === lifecycleEpoch && !stopRequested && !paused };
    }
    if (msg?.type === 'RECONNECT' && !sender.tab) {
      const epoch = ++lifecycleEpoch;
      await checkTab(msg.tabId);
      if (fixedExtension()) {
        const page = await checkTab(msg.tabId);
        const binding = await post('bind', undefined, {}, 5000);
        const host = await post('state', binding.token, {}, 5000);
        const previous = await state();
        if (host.busy && host.delivered !== false && previous?.tabId !== msg.tabId) throw new Error('A Gemini task is running; do not change its tab.');
        if (page.busy || (previous?.tabId !== msg.tabId && page.composerEmpty !== true)) throw new Error('Choose an idle Gemini tab with an empty composer.');
        await setState({ token: binding.token, tabId: msg.tabId, fixed: true, pairedAt: previous?.pairedAt ?? Date.now() }, epoch, true);
        await startPolling();
        return { ok: true };
      }
      const saved = await state() || (await chrome.storage[AREA].get(PAIR_MEMORY))[PAIR_MEMORY];
      if (!/^[0-9a-f]{64}$/i.test(saved?.token || '')) throw new Error('No saved session credential. Generate a new pairing code in DSH and paste it below.');
      // /status rotates the credential. Reconnect validates the saved session with /state,
      // never exchanges the consumed original code or silently rotates an active task's token.
      const host = await post('state', saved.token, {});
      if (host.busy && saved.tabId !== msg.tabId) throw new Error('A Gemini task is running in the paired tab. Wait for it to finish before reconnecting another tab.');
      await setState({ token: saved.token, tabId: msg.tabId, pairedAt: saved.pairedAt }, epoch, true);
      await startPolling(); return { ok: true };
    }
    if (msg?.type === 'PAIR' && !sender.tab) {
      if (fixedExtension()) throw new Error('This version uses fixed local binding. Run /gemini-on in DSH; no pairing code is needed.');
      const epoch = ++lifecycleEpoch;
      const pairingCode = String(msg.token || '').trim();
      const tabId = msg.tabId;
      if (!/^[0-9a-f]{64}$/i.test(pairingCode)) throw new Error('A 64-character pairing code is required.');
      await checkTab(tabId);
      const result = await post('status', pairingCode, {});
      if (result?.ok !== true || typeof result.token !== 'string' || !/^[0-9a-f]{64}$/i.test(result.token)) throw new Error('Pair validation did not return a valid session token.');
      await setState({ token: result.token, tabId, pairedAt: Date.now() }, epoch, true);
      await startPolling(); return { ok: true };
    }
    if (msg?.type === 'DISCONNECT' && !sender.tab) {
      if (fixedExtension()) throw new Error('本机自动连接由 DSH 统一控制；暂停请使用 DSH 的“关闭桥接”，开启后会自动恢复，无需连接按钮。');
      ++lifecycleEpoch;
      stopRequested = true;
      let s;
      await mutateStorage(async () => {
        s = await state() || (await chrome.storage[AREA].get(PAIR_MEMORY))[PAIR_MEMORY];
        await chrome.storage[AREA].set({ [PAUSED]: true });
        await chrome.storage[AREA].remove(KEY);
        await chrome.storage[AREA].remove(PAIR_MEMORY);
      });
      await chrome.alarms.clear(ALARM);
      let hostRevoked = false;
      if (s) {
        try { await post('disconnect', s.token, {}, 3000); hostRevoked = true; }
        catch { /* local pause is durable; the popup must disclose remote uncertainty */ }
      }
      return { ok: true, hostRevoked };
    }
    if (msg?.type === 'STATE') return await status(msg.tabId);
    if (msg?.type === 'CONTENT_JOB') {
      const epoch = lifecycleEpoch;
      if (stopRequested || (await locallyPaused())) throw new Error('Automatic connection is stopped; result discarded.');
      const s = await state();
      if (!s || sender.tab?.id !== s.tabId) throw new Error('This tab is not paired.');
      if (!(await isActive(s, msg.payload?.id))) throw new Error('Task is no longer active; result discarded.');
      assertCurrent(epoch);
      if (stopRequested || (await locallyPaused())) throw new Error('Automatic connection is stopped; result discarded.');
      assertCurrent(epoch);
      return await post('result', s.token, msg.payload, 5000);
    }
    throw new Error('Unsupported request.');
  })().then(reply).catch(e => reply({ error: e.message }));
  return true;
});
chrome.runtime.onStartup.addListener(() => { void startPolling(); });
// Installation, reload and newly-ready Gemini pages all wake the automatic receiver.
// No popup or foreground activation is required.
chrome.runtime.onInstalled.addListener(details => {
  if (details.reason === 'update' || details.reason === 'install') void startPolling();
});
chrome.tabs.onCreated?.addListener(tab => { if (fixedExtension() && isGemini(tab)) void startPolling(); });
chrome.tabs.onUpdated?.addListener((id, change, tab) => {
  if (fixedExtension() && isGemini(tab) && (change.status === 'complete' || typeof change.url === 'string')) void startPolling();
});
chrome.tabs.onRemoved.addListener(async id => {
  const epoch = lifecycleEpoch;
  const s = await state();
  if (s?.tabId === id) {
    await clearStateIfCurrent(s, epoch);
    // Fixed mode keeps its alarm and credential; the next open Gemini tab reconnects.
  }
});
