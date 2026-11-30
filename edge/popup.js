const $ = id => document.getElementById(id);
function show(text) { $('status').textContent = text; }
async function request(message) { const r = await chrome.runtime.sendMessage(message); if (r?.error) throw new Error(r.error); return r; }
$('pair').addEventListener('click', async () => {
  $('pair').disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active tab.');
    await request({ type: 'PAIR', tabId: tab.id, token: $('token').value });
    $('token').value = '';
    const s = await request({ type: 'STATE', tabId: tab.id });
    show(`Pairing: ${s.paired ? 'paired' : 'not paired'} · Host: ${s.hostOnline ? 'online' : 'offline'} · Tasks: ${s.enabled ? 'enabled' : 'paused'} · Tab: this Gemini tab`);
  } catch (e) { show(e.message); }
  finally { $('pair').disabled = false; }
});
$('disconnect').addEventListener('click', async () => {
  try { await request({ type: 'DISCONNECT' }); show('Disconnected.'); }
  catch (e) { show(e.message); }
});
(async () => {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const s = await request({ type: 'STATE', tabId: activeTab?.id });
    const tab = s.paired ? await chrome.tabs.get(s.tabId) : activeTab;
    const tabIsGemini = !!tab.url && /^https:\/\/gemini\.google\.com\//.test(tab.url);
    const status = [`Pairing: ${s.paired ? 'paired' : 'not paired'}`, `Host: ${s.hostOnline ? 'online' : (s.paired ? 'offline' : 'unknown')}`, `Tasks: ${s.enabled ? 'enabled' : (s.hostOnline ? 'paused' : 'unknown')}`];
    status.push(`Tab: ${s.paired && s.tabId === tab?.id && tabIsGemini ? 'this Gemini tab' : (s.paired ? 'another tab' : 'not paired')}`);
    show(status.join(' · '));
  } catch { show('Not paired'); }
})();
chrome.runtime.onMessage.addListener(msg => { if (msg?.type === 'PAIR_ERROR') show(`Disconnected: ${msg.error}`); });
