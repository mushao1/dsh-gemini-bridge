// DOM adapter for Gemini. Deliberately conservative: only send into a visibly empty
// composer, then accept a newly-created model response after the send action.
const wait = ms => new Promise(r => setTimeout(r, ms));
const composerSelectors = ['rich-textarea [contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'textarea'];
let pollInFlight = false;
async function checkJob(id) {
  const result = await chrome.runtime.sendMessage({ type: 'CHECK_JOB', id });
  return result?.active === true;
}
function pollVisibleTab() {
  if (document.visibilityState !== 'visible' || pollInFlight) return;
  pollInFlight = true;
  chrome.runtime.sendMessage({ type: 'POLL' }).catch(() => {}).finally(() => { pollInFlight = false; });
}
// MV3 alarms have coarse timing; a visible Gemini tab gives near-real-time polling.
document.addEventListener('visibilitychange', pollVisibleTab);
setInterval(pollVisibleTab, 4000);
setTimeout(pollVisibleTab, 1500);
function firstVisible(selectors) {
  for (const selector of selectors) {
    const el = [...document.querySelectorAll(selector)].find(x => x.isConnected && x.getClientRects().length && !x.closest('[aria-hidden="true"]'));
    if (el) return el;
  }
  return null;
}
function textOf(el) { return (el?.innerText || el?.textContent || '').trim(); }
function composerText(el) { return el?.tagName === 'TEXTAREA' ? el.value : textOf(el); }
function composerRoot(box) {
  return box.closest('form, input-area-v2, .input-area-container') || box.closest('rich-textarea')?.parentElement || box.parentElement;
}
function findSendButton(box) {
  const root = composerRoot(box);
  if (!root) return null;
  // Restrict to this composer and known localized send labels; avoid unrelated page buttons.
  const words = /(?:\b(?:send|submit|enviar|senden|envoyer|invia|отправить)\b|发送|傳送|送出|送信|보내기)/i;
  const candidates = [...root.querySelectorAll('button')].filter(b => b.isConnected && b.getClientRects().length && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  return candidates.find(b => {
    const label = [b.getAttribute('aria-label'), b.getAttribute('data-tooltip'), b.getAttribute('title'), b.innerText].filter(Boolean).join(' ');
    return words.test(label);
  }) || null;
}
let activeRun = false;
async function run(job) {
  if (activeRun) throw new Error('Another Gemini task is already running.');
  activeRun = true;
  try {
    if (!/^https:\/\/gemini\.google\.com\//.test(location.href)) throw new Error('Page is not Gemini.');
    const prompt = typeof job?.prompt === 'string' ? job.prompt.trim() : '';
    if (!prompt || prompt.length > 20000) throw new Error('Prompt is empty or exceeds 20,000 characters.');
    if (!(await checkJob(job.id))) throw new Error('Task is no longer active; refusing submission.');
    const box = firstVisible(composerSelectors);
    if (!box || composerText(box)) throw new Error('Composer unavailable or not empty; refusing to overwrite existing draft.');
    // Only a newly-created model-response is eligible; ignore other message-content nodes.
    const before = new Set(document.querySelectorAll('model-response'));
    box.focus();
    if (box.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (!setter) throw new Error('Textarea adapter unavailable.');
      setter.call(box, prompt);
      box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
    } else {
      // Position insertion within the empty composer only; never select/delete page text.
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(box);
      range.collapse(false);
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.execCommand('insertText', false, prompt);
      box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
    }
    await wait(300);
    if (composerText(box) !== prompt) throw new Error('Could not verify the inserted prompt; draft left untouched and task not sent.');
    const button = findSendButton(box);
    if (!button) throw new Error('Localized send button not found within this composer; task not sent and draft left untouched.');
    if (!(await checkJob(job.id))) throw new Error('Task is no longer active; prompt not sent and draft left untouched.');
    // Revalidate immediately before clicking in case UI state changed during authorization.
    if (!button.isConnected || button.disabled || button.getAttribute('aria-disabled') === 'true' || !box.isConnected || composerText(box) !== prompt) throw new Error('Composer changed before submission; task not sent and draft left untouched.');
    button.click();
    const deadline = Date.now() + 100000;
    let lastCheck = Date.now();
    let responseNode = null;
    let previousText = '';
    let stableSince = 0;
    while (Date.now() < deadline) {
      await wait(650);
      if (Date.now() - lastCheck >= 2000) {
        lastCheck = Date.now();
        if (!(await checkJob(job.id))) throw new Error('Task was stopped by the host while Gemini was responding.');
      }
      const fresh = [...document.querySelectorAll('model-response')].find(node => !before.has(node) && node.isConnected && node.getClientRects().length && !node.closest('[aria-hidden="true"]'));
      if (!fresh) continue;
      const answer = textOf(fresh);
      if (!answer) continue;
      if (fresh !== responseNode || answer !== previousText) {
        responseNode = fresh;
        previousText = answer;
        stableSince = Date.now();
        continue;
      }
      const stop = document.querySelector('button[aria-label*="Stop" i],button[data-tooltip*="Stop" i],button[aria-label*="停止"],button[aria-label*="停止生成"]');
      const boxNow = firstVisible(composerSelectors);
      if (Date.now() - stableSince >= 1800 && !stop && boxNow && !composerText(boxNow)) return { id: job.id, answer: answer.slice(-50000) };
    }
    throw new Error(responseNode ? 'Response did not settle within 100 seconds.' : 'No new model response observed within 100 seconds.');
  } finally { activeRun = false; }
}
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== 'RUN_JOB') return;
  if (activeRun) { reply({ error: 'Another Gemini task is already running.' }); return; }
  run(msg.job).then(payload => chrome.runtime.sendMessage({ type: 'CONTENT_JOB', payload })).catch(error => chrome.runtime.sendMessage({ type: 'CONTENT_JOB', payload: { id: msg.job?.id, error: error.message } })).then(reply).catch(() => reply({ error: 'Could not report task result.' }));
  return true;
});
