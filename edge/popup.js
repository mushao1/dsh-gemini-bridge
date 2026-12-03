const $ = id => document.getElementById(id);
function show(text) { $('status').textContent = text; }
async function request(message) { const r = await chrome.runtime.sendMessage(message); if (r?.error) throw new Error(r.error); return r; }
const isGemini = url => !!url && /^https:\/\/gemini\.google\.com\//.test(url);
async function activeTab() { const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); return tab; }
// Fixed identity is known even when the Host/status request is offline or incomplete.
// Never turn a transient connection failure into a request for a new pairing code.
const FIXED_ORIGIN = 'chrome-extension://laeifjceckiaddmbicgacfgfdjbkeoob';
let fixedMode = chrome.runtime.getURL?.('').replace(/\/$/, '') === FIXED_ORIGIN;
const updateMode = () => {
  $('manual').hidden = fixedMode;
  $('reconnect').hidden = fixedMode;
  $('disconnect').hidden = fixedMode;
};
updateMode();
const showManual = () => { $('manual').open = !fixedMode; };
function describe(s) {
  fixedMode = fixedMode || s.fixed === true;
  updateMode();
  const parts = fixedMode
    ? [`本机固定绑定：${s.paired ? '已保存' : '等待自动连接'}`, `DSH：${s.hostOnline === true ? '在线' : s.hostOnline === false ? '暂时离线，恢复后自动重连（无需配对码）' : '正在自动连接'}`]
    : [`Pairing: ${s.paired ? 'paired' : 'not paired'}`, `Host: ${s.hostOnline ? 'online' : (s.paired ? 'offline' : 'unknown')}`];
  if (s.paired && s.hostOnline) {
    parts.push(`Tasks: ${s.enabled ? 'enabled' : 'paused'}`);
    const composer = s.pageBusy ? '正在生成' : s.composerAvailable === false ? '未找到输入框，请登录或等待页面加载' : s.composerEmpty ? '输入框为空' : s.composerAvailable === true ? '输入框有草稿' : '输入框状态待确认';
    parts.push(s.contentOnline ? `页面适配器：已连接${s.adapterVersion ? ' v' + s.adapterVersion : ''}；${composer}（后台可用）` : '页面适配器：未连接，请检查扩展对 Gemini 网站的访问权限');
  }
  if (s.error) parts.push(s.error);
  return parts.join(' · ');
}

/** Pair with a newly supplied code, or rebind using the session token held only by the worker. */
async function connect(code) {
  const tab = await activeTab();
  if (!isGemini(tab?.url)) throw new Error('Open your Gemini tab first, then choose Reconnect.');
  const provided = code ?? $('token').value.trim();
  await request(provided
    ? { type: 'PAIR', tabId: tab.id, token: provided }
    : { type: 'RECONNECT', tabId: tab.id });
  $('token').value = '';
  const after = await request({ type: 'STATE', tabId: tab.id });
  show(describe(after));
  $('manual').open = false;
}

$('reconnect').addEventListener('click', async event => {
  event.target.disabled = true;
  try { await connect(''); }
  catch (e) { show(e.message); showManual(); }
  finally { event.target.disabled = false; }
});

$('pair').addEventListener('click', async event => {
  event.target.disabled = true;
  try { await connect(); }
  catch (e) { show(e.message); }
  finally { event.target.disabled = false; }
});

$('disconnect').addEventListener('click', async () => {
  try {
    const result = await request({ type: 'DISCONNECT' });
    show(fixedMode ? '本机自动连接由 DSH 统一控制；在 DSH 开启后自动恢复，无需点击连接。' : 'Disconnected. Generate a new pairing code in DSH, then use “Pair with code” below.');
    $('manual').open = !fixedMode;
  }
  catch (e) { show(e.message); }
});

chrome.runtime.onMessage.addListener(msg => { if (msg?.type === 'PAIR_ERROR') show(`Disconnected: ${msg.error}`); });

(async () => {
  try {
    const tab = await activeTab();
    const s = await request({ type: 'STATE', tabId: tab?.id });
    fixedMode = fixedMode || s.fixed === true;
    updateMode();
    if (fixedMode && !s.paired) {
      show(describe(s));
      $('manual').open = false;
      return;
    }
    if (!s.paired) {
      if (s.reconnectable && isGemini(tab?.url)) {
        await connect('');
        return;
      }
      show(s.reconnectable
        ? 'Open your Gemini tab and choose Reconnect to use the saved session.'
        : 'Not paired yet. In DSH choose “配对标签页”, then paste that code below.');
      showManual();
      return;
    }
    show(`${describe(s)} · Tab: ${tab && isGemini(tab.url) && tab.id === s.tabId ? 'this Gemini tab' : 'another Gemini tab'}`);
    $('manual').open = false;
  } catch (error) {
    show(error.message || 'Could not read bridge status.');
    showManual();
  }
})();
