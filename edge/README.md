# DSH Gemini Chrome / Edge extension

Version **0.1.18** supports desktop **Google Chrome 120+** and **Microsoft Edge 120+** using the same Manifest V3 extension. The `edge/` directory name is retained for existing installations; it is the shared source, not an Edge-only build.

When a paired Gemini tab belongs to a minimized browser window, the worker temporarily restores that window with `focused: false` before delivery so the renderer can continue generating while DSH stays in front. After the task, it minimizes the window again unless the user focused it manually. This uses the `windows` permission only for the paired window; it does not open, activate, navigate, or read browser credentials.

## 安装 / Installation

| 浏览器 / Browser | 扩展管理页 / Extensions page | 操作 / Action |
|---|---|---|
| Google Chrome | `chrome://extensions` | 开启「开发者模式」→「加载已解压的扩展程序」→ 选择此目录 / Developer mode → Load unpacked → choose this directory |
| Microsoft Edge | `edge://extensions` | 开启「开发人员模式」→「加载解压缩的扩展」→ 选择此目录 / Developer mode → Load unpacked → choose this directory |

Keep DSH running. Open and manually sign in to `https://gemini.google.com/` in the selected browser, then leave an empty composer ready. Reload the extension after an update and refresh Gemini; confirm extension version **0.1.18**. The extension automatically binds to this computer without pairing codes or a connect button. In DSH, use “开启自动咨询” / “Enable auto use” to check a fresh random-marker round trip; a saved switch is not proof of successful delivery.

The public manifest key keeps the fixed ID `laeifjceckiaddmbicgacfgfdjbkeoob` in both browsers. Do not remove or replace the key. If a legacy installation retains a different ID, remove it once and load this directory again. This is a developer-mode installation, not a browser-store release.

## 切换浏览器 / Switching browsers

**同一台机器只在一个浏览器或浏览器配置文件启用本扩展。**等待当前请求结束，在原浏览器扩展管理页禁用本扩展，再在目标浏览器启用并登录 Gemini。两端同时启用会竞争同一个本机队列，问题可能进入另一浏览器的 Google 账号；本版本不能指定接收浏览器。

**Enable the bridge in only one browser/profile on this machine.** Wait for any in-flight request to finish, disable the extension in the original browser/profile, then enable it in the target browser and sign in to Gemini. Simultaneous receivers compete for the same queue; the receiving browser/account is not selectable. The Host delivers each task only once in the normal path and never automatically resubmits an uncertain send.

Chrome and Edge keep separate `chrome.storage.local` data. Nothing is synchronized between their storage areas, login sessions or chat history. A new browser obtains the same machine-local DSH binding automatically; saved off/revoked preferences still take priority. No profile, cookie or password is copied or read.

## Automatic recovery

The pinned extension origin calls `POST http://127.0.0.1:43180/v1/bind` with an empty JSON object. DSH atomically creates/reuses a random machine token through its credential store. Repeated `/bind` does not rotate the credential or revive saved off/revoked authority. The token is kept only in browser-local storage, never synchronized.

A retained Gemini tab is preferred, including in the background. If it closes or navigates away from Gemini, recovery can choose another ready, non-generating Gemini tab with an empty composer, preferring an active candidate and then tab ID. Already delivered work cannot be moved to another tab. The extension never opens a browser, navigates a page, activates a tab, or clears a user's draft.

The requested single-user mode initially enables consultation. `/gemini-off` remains off after restarts; `/gemini-unpair` leaves a durable revocation tombstone. Restore explicitly with `/gemini-on` or the DSH enable control. Fixed mode has no separate connect/disconnect switch; the receiver resumes automatically when DSH allows it. Legacy manual pairing is retained only for old extension IDs.

## API

- `/bind` `{}` → `{ok:true, token, enabled}`; only the pinned extension origin may bootstrap.
- `/state` `{}` → `{enabled, busy, fixed:true, delivered}` for fixed tokens.
- `/next` `{wait:true}` → `{job:null}` or `{job:{id,prompt}}`; 20-second long poll.
- `/check` `{id}` → `{active}`.
- `/result` `{id,answer}` or `{id,error}`.
- `/disconnect` `{}` → `{ok:true}`; revokes the binding (legacy control; fixed mode uses DSH).
- `/status` code exchange is retained only for old extension IDs; fixed mode rejects `PAIR` messages.

All task endpoints require the saved bearer token; fixed tokens also require the pinned origin. HTTP stays on loopback, omits cookies and rejects redirects. The manifest key is public identity, not a password: this single-user convenience mode does not isolate malicious local programs or a copied-key side-loaded extension.

## Adapter and verification

The extension uses Chromium `chrome.*` APIs in both browsers, with no Edge-only API. Its 30-second MV3 alarm requires Chromium 120+, declared as `minimum_chrome_version: "120"`; see [Chrome 120 service-worker changes](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle#chrome-120). Background page polling is the primary receiver wake-up, and the alarm is a fallback, not a precise schedule. Sleeping/discarded tabs may need waking.

PING reports adapter readiness, composer availability/emptiness and known generation activity. Task execution independently checks the draft, generation state and Host authority before sending. A missing adapter may be repaired only in an exact Gemini HTTPS tab; check extension site access if this is blocked. The page waits up to five minutes, with a six-minute Host deadline. Only fresh response nodes are returned; failed result uploads retry the same payload, never the question. An unknown page layout fails closed.

Adapter repair injects immediately rather than waiting for `document_idle`, and reserves a final PING inside the same five-second repair budget. A lost installation acknowledgement can succeed only if that PING confirms a ready receiver. A real timeout releases repair/poll guards; it never replays the claimed job. After a failure, refresh the signed-in Gemini page and explicitly choose **重新检测 / Check again** in the existing DSH session. If needed, reload the extension at the browser's extensions page first, then refresh Gemini. DSH Status and Turn off do not touch its main draft or attachments. No new conversation is needed.

Run the parent project's regression suite (see the root README). Offline checks cover fixed key/ID across Host, worker and popup, MV3 minimum version/permissions, recovery, draft protection and competing receivers delivering once. They do not launch browsers or read profiles. **A real signed-in Chrome/Edge check is still required** to verify current Google layout, extension site/local-network permissions, worker suspension and generation. Supported Stop-button detection is English/Chinese.
