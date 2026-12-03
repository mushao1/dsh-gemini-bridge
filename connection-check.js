import { randomBytes } from 'node:crypto';

export const CONNECTION_CHECK_TIMEOUT_MS = 60000;

// A new nonce on every explicit check: a cached reply or an echoed prompt cannot pass.
export function connectionChallenge() {
  const marker = `DSH_GEMINI_CHECK_${randomBytes(12).toString('hex')}`;
  return { marker, prompt: `这是一次连接检测，不是咨询任务。请只回复下面这一行随机测试标记，不要解释，不要复述问题：\n${marker}` };
}

export function matchesConnectionReply(answer, marker) {
  if (typeof answer !== 'string' || typeof marker !== 'string') return false;
  // Old adapters may include the model label, and the page can render code fences.
  // Never accept just the label, partial text, another check's nonce or a prompt echo.
  const text = answer.trim().replace(/^Gemini said\s*\n+/i, '').trim()
    .replace(/^```(?:text|plaintext)?\s*\n([\s\S]*?)\n```$/i, '$1').trim();
  return text === marker;
}

export function hasAnswerContent(answer) {
  if (typeof answer !== 'string') return false;
  const text = answer.trim().replace(/^Gemini said\s*(?:\n|$)/i, '').trim();
  return text.length > 0;
}
