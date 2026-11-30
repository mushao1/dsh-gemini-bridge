const $ = id => document.getElementById(id);
function show(text) { $('status').textContent = text; }
async function request(message) { const r = await chrome.runtime.sendMessage(message); if (r?.error) throw new Error(r.error); return r; }
$('pair').addEventListener('click', async () => {
  $('pair').disabled = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active tab.');
    await request({ type: 'PAIR', tabId: tab.id, token: $('token').value });
    show('Paired and validated. Listening for DSH tasks.'); $('token').value = '';
  } catch (e) { show(e.message); }
  finally { $('pair').disabled = false; }
});
$('disconnect').addEventListener('click', async () => {
  try { await request({ type: 'DISCONNECT' }); show('Disconnected.'); }
  catch (e) { show(e.message); }
});
(async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const s = await request({ type: 'STATE', tabId: tab?.id });
    show(s.paired ? (s.tabId === tab?.id ? 'This tab is paired.' : 'Another Gemini tab is paired.') : 'Not paired');
  } catch { show('Not paired'); }
})();
chrome.runtime.onMessage.addListener(msg => { if (msg?.type === 'PAIR_ERROR') show(`Disconnected: ${msg.error}`); });
