// A saved credential is authority, not evidence of a running browser.
// MV3 polls every 30 seconds, with a 20-second long poll. Allow scheduling slack.
export const RECEIVER_FRESH_MS = 75000;
export const DELIVERY_TIMEOUT_MS = 45000;

export function receiverStatus(now = Date.now) {
  let lastPoll;
  return {
    mark() { lastPoll = now(); },
    reset() { lastPoll = undefined; },
    recent() { return lastPoll !== undefined && now() - lastPoll < RECEIVER_FRESH_MS; },
  };
}

/** Only undelivered jobs fail fast. Once delivered, the main generation deadline owns them. */
export function deliveryGuard(expire, schedule = setTimeout, cancel = clearTimeout) {
  let timer = schedule(() => { timer = undefined; expire(); }, DELIVERY_TIMEOUT_MS);
  return () => { if (timer !== undefined) cancel(timer); timer = undefined; };
}
