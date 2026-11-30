# DSH Gemini Edge extension

Load `edge/` as an unpacked extension in Edge (`edge://extensions` → Developer mode → Load unpacked). It does not open a browser or inspect browser profiles/settings. The operator must first open Gemini and explicitly pair the active `https://gemini.google.com/` tab using the extension popup.

## Pairing and security

Paste the temporary bearer printed by DSH `/gemini-pair`. Pairing POSTs `http://127.0.0.1:43180/v1/status` with `Authorization: Bearer …` and `{}` and requires `{ "ok": true }` before polling starts. All HTTP happens in the extension service worker, only to the fixed loopback API origin; requests omit credentials and reject redirects. No cookies are read or exported. The token is kept in `chrome.storage.session`, not persisted across browser sessions, and removed on explicit disconnect, paired-tab close, or API/auth failure. The host owns token expiry: 10 minutes to first successful authenticated request, then valid until plugin unload or another `/gemini-pair` command. Pairing validation is that first authenticated request.

## API

- `POST /v1/status` `{}` → `{ "ok": true }`
- `POST /v1/next` `{}` → `{ "job": null }` or `{ "job": { "id": "…", "prompt": "…" } }`
- `POST /v1/result` `{ "id": "…", "answer": "…" }` or `{ "id": "…", "error": "…" }`
- API errors use JSON `{ "error": "…" }`.

The adapter refuses non-Gemini URLs, oversized/empty prompts, and any non-empty composer, and only reports fresh response content. It times out after 100 seconds. Gemini DOM structure is not a stable public API; unsupported layouts fail closed and require selector maintenance.

## Files

`manifest.json` MV3 permissions and fixed host allowlist; `popup.*` explicit pairing UX; `service-worker.js` authenticated API and one-tab lifecycle; `content.js` conservative DOM adapter. No automated browser tests are included because tests must not launch a separate browser or access profiles; manually verify against the intended Gemini tab after loading unpacked.
