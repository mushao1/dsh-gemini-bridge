# DSH Gemini Edge extension

Load this directory through Edge `edge://extensions` → Developer mode → Load unpacked. Refresh the signed-in Gemini tab after an extension update. Version 0.1.5 uses a stable public manifest key and **fixed local binding without pairing codes**. If an old installation retains its old ID, remove it once and load this directory again.

## Automatic recovery

The extension's pinned origin calls `POST http://127.0.0.1:43180/v1/bind` with an empty JSON object. DSH atomically creates/reuses a random machine token using its credential store. Repeated `/bind` does not rotate the credential or revive saved off/revoked authority. The token is kept in `chrome.storage.local`, never synchronized.

A retained Gemini tab is kept, even in the background. After the old tab disappears, alarms/content polling choose an idle Gemini tab with an empty composer, preferring an already active candidate and then tab ID. A delivered job cannot be retargeted. Navigating the old tab away from Gemini pauses automatic recovery rather than choosing another live tab. The extension never opens a browser, navigates a page, reads profiles/cookies, or activates a tab.

The requested single-user mode initially enables consultation. `/gemini-off` remains off after restarts. `/gemini-unpair` leaves a durable revocation tombstone. Restore with `/gemini-on`; no code is required. **Disconnect** also pauses automatic recovery locally and reports whether Host revocation was confirmed. If Host was offline, use `/gemini-unpair` there. To resume after Disconnect, use `/gemini-on` and then **Connect this computer**. Ordinary restarts need neither action. The popup recognizes the fixed extension ID locally, so a temporarily offline DSH cannot switch it into legacy code pairing. New-install and offline fixed-mode popups never ask for a pairing code.

## API

- `/bind` `{}` → `{ok:true, token, enabled}`; only the pinned extension origin may use this bootstrap.
- `/state` `{}` → `{enabled, busy, fixed:true, delivered}` for fixed tokens.
- `/next` `{wait:true}` → `{job:null}` or `{job:{id,prompt}}`; 20-second long poll.
- `/check` `{id}` → `{active}`.
- `/result` `{id,answer}` or `{id,error}`.
- `/disconnect` `{}` → `{ok:true}`; revokes auto binding.
- `/status` code exchange remains only for old extension IDs; the new fixed extension rejects PAIR messages.

All task endpoints require the saved bearer token; fixed tokens require the pinned origin too. HTTP stays on loopback, omits cookies and rejects redirects. No secret is written into the manifest. The public key is identity, not a password: this single-user convenience mode does not resist malicious local programs or a copied-key side-loaded extension.

## Adapter and checks

Page polling works in the background; a 30-second MV3 alarm is fallback. Keep Edge and Gemini open; suspended tabs may need waking. PING reports adapter readiness, composer emptiness and known generation activity; task execution independently rechecks draft, generation and Host authority before sending. Supported generation-button detection is English/Chinese and still needs real-page verification.

The page waits up to five minutes, with a six-minute Host deadline including delivery overhead. Only fresh response nodes are returned. Failed result uploads retry the same payload, never resubmit the question. A new layout fails closed.

Regression checks are in the parent project's `edge.test.js` and `host.test.js`. They do not launch a browser or access browser profiles. Validate the intended signed-in Gemini tab manually after installation.
