# DSH Gemini Edge extension

Load `edge/` as an unpacked extension in Edge (`edge://extensions` → Developer mode → Load unpacked). It does not open a browser or inspect browser profiles/settings. The operator must first open Gemini and explicitly pair the active `https://gemini.google.com/` tab using the extension popup.

## Pairing and security

Paste the one-time pairing code printed by DSH `/gemini-pair` from command history. Pairing POSTs `http://127.0.0.1:43180/v1/status` with `Authorization: Bearer <pairing-code>` and `{}`; the response must contain `{ "ok": true, "token": "<64 hex chars>" }`. Only that returned session bearer is stored in `chrome.storage.session`; the one-time code is never persisted. All later requests use the session bearer. HTTP remains fixed to loopback, omits credentials, and rejects redirects. No cookies are read or exported. The session token is removed on explicit disconnect, paired-tab close, or API/auth failure.

## API

- `POST /v1/status` `{}` → `{ "ok": true, "token": "<64 hex chars>" }` (issues a fresh session token; code is one-use)
- `POST /v1/state` `{}` → `{ "enabled": true|false, "busy": true|false }`
- `POST /v1/next` `{ "wait": true }` → `{ "job": null }` or `{ "job": { "id": "…", "prompt": "…" } }`; the host may long-poll for up to 20 seconds
- `POST /v1/check` `{ "id": "…" }` → `{ "active": true|false }`
- `POST /v1/result` `{ "id": "…", "answer": "…" }` or `{ "id": "…", "error": "…" }`
- API errors use JSON `{ "error": "…" }`.

The visible Gemini tab polls frequently and `/next` permits a 20-second host wait (26-second client timeout); a coarse MV3 alarm is retained as fallback. Tasks are not enabled by pairing: use `/gemini-on` on the DSH side. The extension checks `/state` before polling, `/check` before submitting, throughout response generation, and again before reporting a result, so host cancellation/disable discards stale output.

The adapter refuses non-Gemini URLs, oversized/empty prompts, and any non-empty composer, and only reports fresh response content. It times out after 100 seconds. Gemini DOM structure is not a stable public API; unsupported layouts fail closed and require selector maintenance.

## Files

`manifest.json` MV3 permissions and fixed host allowlist; `popup.*` explicit pairing UX; `service-worker.js` authenticated API and one-tab lifecycle; `content.js` conservative DOM adapter. No automated browser tests are included because tests must not launch a separate browser or access profiles; manually verify against the intended Gemini tab after loading unpacked.
