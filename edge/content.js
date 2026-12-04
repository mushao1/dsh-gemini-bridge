(() => {
if (globalThis.__dshGeminiPageAdapter?.runtime === chrome.runtime) return;
// DOM adapter for Gemini. Deliberately conservative: only send into a visibly empty
// composer, then accept a newly-created model response after the send action.
const wait = ms => new Promise(r => setTimeout(r, ms));
const composerSelectors = ['rich-textarea [contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'textarea'];
let pollInFlight = false;
const CHECK_TIMEOUT_MS = 7000;
const RESULT_TIMEOUT_MS = 12000; // /check + /result each have a 5-second HTTP budget.
function assertDeadline(deadline) {
  if (Date.now() >= deadline) throw new Error('Task exceeded its 5-minute deadline; the question will not be resubmitted automatically.');
}
// A stalled extension message is not cancellable. Race only its acknowledgement, observe late
// rejection, and never resume the timed-out caller (especially the authorization before click).
async function sendMessageWithin(message, timeoutMs, deadline = Infinity) {
  assertDeadline(deadline);
  let timer;
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => chrome.runtime.sendMessage(message)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${message.type} acknowledgement timed out.`)), Math.min(timeoutMs, deadline - Date.now())); }),
    ]);
    assertDeadline(deadline);
    return result;
  } finally { clearTimeout(timer); }
}
async function checkJob(id, deadline) {
  const result = await sendMessageWithin({ type: 'CHECK_JOB', id }, CHECK_TIMEOUT_MS, deadline);
  return result?.active === true;
}
function pollTab() {
  if (pollInFlight) return;
  pollInFlight = true;
  try {
    sendMessageWithin({ type: 'POLL' }, 30000).catch(() => {}).finally(() => { pollInFlight = false; });
  } catch { pollInFlight = false; /* old content script after an extension reload; refresh the page */ }
}
// Poll in the background too. MV3 alarms remain the fallback if Chrome/Edge throttles page timers.
document.addEventListener('visibilitychange', pollTab);
setInterval(pollTab, 4000);
setTimeout(pollTab, 1500);
function firstVisible(selectors) {
  for (const selector of selectors) {
    const el = [...document.querySelectorAll(selector)].find(x => x.isConnected && x.getClientRects().length && !x.closest('[aria-hidden="true"]'));
    if (el) return el;
  }
  return null;
}
function textOf(el) { return (el?.innerText || el?.textContent || '').trim(); }
const stopSelectors = ['button[aria-label*="Stop" i]', 'button[data-tooltip*="Stop" i]', 'button[aria-label*="停止"]'];
function pageGenerating() { return !!firstVisible(stopSelectors); }
function composerText(el) { return el?.tagName === 'TEXTAREA' ? el.value : textOf(el); }
// Gemini's rich-text editor may serialize inserted line breaks as separate block nodes,
// yielding different whitespace from the source prompt even when the visible text matches.
function comparableText(value) { return String(value).replace(/[\u200b\u200c\u200d\ufeff]/gu, '').replace(/\u00a0/gu, ' ').replace(/\s+/gu, ' ').trim(); }
function composerRoot(box) {
  return box.closest('form, input-area-v2, .input-area-container') || box.closest('rich-textarea')?.parentElement || box.parentElement;
}
function findSendButton(box) {
  const root = composerRoot(box);
  if (!root) return null;
  // Restrict to this composer and known localized send labels; avoid unrelated page buttons.
  const words = /(?:\b(?:send|submit|enviar|senden|envoyer|invia|отправить)\b|发送|傳送|送出|送信|보내기)/i;
  const usable = b => b.isConnected && b.getClientRects().length && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  const label = b => [b.getAttribute('aria-label'), b.getAttribute('data-tooltip'), b.getAttribute('title'), b.getAttribute('mattooltip'), b.innerText].filter(Boolean).join(' ');
  // Scope = the composer's own container: the input area, or its immediate parent (where the icon
  // buttons live in current builds). A broader containing card is the last resort only.
  const scopes = [root];
  const card = root.closest('input-area-v2, .input-area-container, form')?.parentElement;
  if (card && card !== root) scopes.push(card);
  for (const scope of scopes) {
    const buttons = [...scope.querySelectorAll('button')].filter(usable);
    const named = buttons.find(b => words.test(label(b)));
    if (named) return named;
  }
  // Only a positively identified send icon is safe. Never click an arbitrary last button
  // (it may be the microphone or attachment action, especially in a background tab).
  for (const scope of scopes) {
    const candidate = [...scope.querySelectorAll('button')].filter(usable).find(button => {
      const icon = button.querySelector('mat-icon, .material-icons, .google-symbols');
      return /^(send|send_message|arrow_upward)$/i.test(textOf(icon));
    });
    if (candidate) return candidate;
  }
  return null;
}
/**
 * Text this adapter itself left behind in the composer (an earlier attempt inserted the prompt but
 * never clicked send). Anything a person typed returns undefined and is never touched.
 */
let rememberedDraft;
function ownDraftText(box) {
  const text = composerText(box);
  // A marker alone is not ownership evidence. After a page refresh, leave any leftover
  // draft for the user to clear; only reclaim text this instance actually inserted.
  return text && rememberedDraft !== undefined && comparableText(text) === comparableText(rememberedDraft) ? text : undefined;
}
function clearComposer(box) {
  box.focus();
  if (box.tagName === 'TEXTAREA') {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (!setter) throw new Error('Textarea adapter unavailable.');
    setter.call(box, '');
  } else {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(box);
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.execCommand('delete');
  }
  box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  rememberedDraft = undefined;
}
let activeRun = false;
async function run(job) {
  if (activeRun) throw new Error('Another Gemini task is already running.');
  activeRun = true;
  // Include both initial authorizations and every subsequent await in the same task budget.
  const deadline = Date.now() + 300000;
  try {
    if (!/^https:\/\/gemini\.google\.com\//.test(location.href)) throw new Error('Page is not Gemini.');
    const prompt = typeof job?.prompt === 'string' ? job.prompt.trim() : '';
    if (!prompt) throw new Error('Prompt is empty.');
    if (!(await checkJob(job.id, deadline))) throw new Error('Task is no longer active; refusing submission.');
    let box = firstVisible(composerSelectors);
    if (box && composerText(box) && ownDraftText(box) !== undefined) {
      // A previous attempt left this adapter's own text behind (failed click); clear just that.
      clearComposer(box);
      await wait(200);
      box = firstVisible(composerSelectors) || box;
    }
    if (!box || composerText(box)) throw new Error('Composer unavailable or not empty; refusing to overwrite existing draft.');
    if (pageGenerating()) throw new Error('Gemini is already generating a response; wait before sending another question.');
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
    if (comparableText(composerText(box)) !== comparableText(prompt)) throw new Error('Could not verify the inserted prompt; draft left untouched and task not sent.');
    rememberedDraft = prompt;
    const button = findSendButton(box);
    if (!button) throw new Error('Localized send button not found within this composer; task not sent and draft left untouched.');
    if (!(await checkJob(job.id, deadline))) throw new Error('Task is no longer active; prompt not sent and draft left untouched.');
    // Revalidate immediately before clicking in case UI state changed during authorization.
    assertDeadline(deadline);
    if (!button.isConnected || button.disabled || button.getAttribute('aria-disabled') === 'true' || !box.isConnected || comparableText(composerText(box)) !== comparableText(prompt)) throw new Error('Composer changed before submission; task not sent and draft left untouched.');
    if (pageGenerating()) throw new Error('Gemini started generating before submission; task not sent.');
    button.click();
    // Gemini may queue or think for longer than 100 seconds before rendering its reply.
    let lastCheck = Date.now();
    let responseNode = null;
    let previousText = '';
    let stableSince = 0;
    while (Date.now() < deadline) {
      await wait(Math.min(650, deadline - Date.now()));
      assertDeadline(deadline);
      if (Date.now() - lastCheck >= 2000) {
        lastCheck = Date.now();
        if (!(await checkJob(job.id, deadline))) throw new Error('Task was stopped by the host while Gemini was responding.');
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
      const stop = pageGenerating();
      const boxNow = firstVisible(composerSelectors);
      if (Date.now() - stableSince >= 1800 && !stop && boxNow && !composerText(boxNow)) return { id: job.id, answer };
    }
    throw new Error(responseNode ? 'Response did not settle within 5 minutes. Check the Gemini tab; the question will not be resubmitted automatically.' : 'No new model response observed within 5 minutes. Check whether Gemini is still waiting or showing an error; the question will not be resubmitted automatically.');
  } finally { activeRun = false; }
}
async function reportResult(payload) {
  let failure;
  // Retry uploading only the same result, never rerun Gemini or convert an answer into an
  // error payload after a lost acknowledgement. /result treats a duplicate as stale/409.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await sendMessageWithin({ type: 'CONTENT_JOB', payload }, RESULT_TIMEOUT_MS);
      if (result?.error) throw new Error(result.error);
      if (result?.ok !== true) throw new Error('No acknowledgement for task result.');
      return result;
    } catch (error) {
      failure = error;
      if (/no longer active|not paired|No matching delivered task/i.test(error.message)) break;
      if (attempt < 2) await wait(500 * (attempt + 1));
    }
  }
  throw failure;
}
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'PING') {
    const box = firstVisible(composerSelectors);
    reply({ ready: true, version: '0.1.18', busy: activeRun || pageGenerating(), composerAvailable: !!box, composerEmpty: !!box && !composerText(box) });
    return;
  }
  if (msg?.type === 'ARE_YOU_VISIBLE') { reply({ visible: document.visibilityState === 'visible' }); return; }
  if (msg?.type !== 'RUN_JOB') return;
  if (activeRun) { reply({ error: 'Another Gemini task is already running.' }); return; }
  // Separate page execution from delivery: a result-upload failure must not submit twice.
  run(msg.job).catch(error => ({ id: msg.job?.id, error: error.message }))
    .then(reportResult).then(reply).catch(error => reply({ error: `Could not report task result: ${error.message}` }));
  return true;
});

globalThis.__dshGeminiPageAdapter = { runtime: chrome.runtime, version: '0.1.18' };
})();
