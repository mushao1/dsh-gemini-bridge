// DOM adapter for Gemini. Deliberately conservative: only send into a visibly empty
// composer, then accept a newly-created model response after the send action.
const wait = ms => new Promise(r => setTimeout(r, ms));
const composerSelectors = ['rich-textarea [contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'textarea'];
const responseSelectors = ['model-response', 'message-content', '[data-test-id="conversation-turn-content"]'];
function firstVisible(selectors) {
  for (const selector of selectors) {
    const el = [...document.querySelectorAll(selector)].find(x => x.isConnected && x.getClientRects().length && !x.closest('[aria-hidden="true"]'));
    if (el) return el;
  }
  return null;
}
function textOf(el) { return (el?.innerText || el?.textContent || '').trim(); }
function composerText(el) { return el?.tagName === 'TEXTAREA' ? el.value : textOf(el); }
function findSendButton() {
  const candidates = [...document.querySelectorAll('button')].filter(b => b.getClientRects().length && !b.disabled);
  return candidates.find(b => /send|submit/i.test(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('data-tooltip') || ''}`)) || null;
}
async function run(job) {
  if (!/^https:\/\/gemini\.google\.com\//.test(location.href)) throw new Error('Page is not Gemini.');
  const prompt = job.prompt.trim();
  if (!prompt || prompt.length > 20000) throw new Error('Prompt is empty or exceeds 20,000 characters.');
  const box = firstVisible(composerSelectors);
  if (!box || composerText(box)) throw new Error('Composer unavailable or not empty; refusing to overwrite existing draft.');
  const before = [...document.querySelectorAll(responseSelectors.join(','))].map(textOf).filter(Boolean);
  box.focus();
  if (box.tagName === 'TEXTAREA') {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (!setter) throw new Error('Textarea adapter unavailable.');
    setter.call(box, prompt); box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
  } else {
    // clipboard/paste is intentionally avoided; use native editing command and verify.
    document.execCommand('insertText', false, prompt);
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
  }
  await wait(250);
  if (composerText(box) !== prompt) { box.focus(); document.execCommand('selectAll'); document.execCommand('delete'); throw new Error('Could not safely populate composer; cleared only the exact text inserted.'); }
  const button = findSendButton();
  if (!button) { document.execCommand('selectAll'); document.execCommand('delete'); throw new Error('Send button not found; task not sent.'); }
  button.click();
  const deadline = Date.now() + 100000;
  let sawResponse = false;
  while (Date.now() < deadline) {
    await wait(650);
    const boxNow = firstVisible(composerSelectors);
    const items = [...document.querySelectorAll(responseSelectors.join(','))].filter(x => textOf(x));
    const fresh = items.find(x => !before.includes(textOf(x)));
    if (fresh) {
      sawResponse = true;
      const answer = textOf(fresh);
      const stop = document.querySelector('button[aria-label*="Stop" i],button[data-tooltip*="Stop" i]');
      if (!stop && boxNow && !composerText(boxNow) && answer) return { id: job.id, answer: answer.slice(-50000) };
    }
  }
  if (!sawResponse) throw new Error('No new response observed within 100 seconds.');
  throw new Error('Response did not settle within 100 seconds.');
}
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== 'RUN_JOB') return;
  run(msg.job).then(payload => chrome.runtime.sendMessage({ type: 'CONTENT_JOB', payload })).catch(error => chrome.runtime.sendMessage({ type: 'CONTENT_JOB', payload: { id: msg.job?.id, error: error.message } })).then(reply).catch(() => reply({ error: 'Could not report task result.' }));
  return true;
});
