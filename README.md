# DSH Gemini bridge

This project provides a local DSH bundle and an unpacked Microsoft Edge extension. It can ask the Gemini website in one explicitly paired Edge tab for an additional, unverified reference.

## 中文快速开始

1. 在 DSH 的「插件 → 添加插件」选择项目根目录；在 Edge 打开 `edge://extensions`，启用「开发人员模式」，选择「加载解压缩的扩展」，再选项目中的 `edge` 文件夹。
2. 在 Edge 切到已登录的 Gemini 标签页。在 DSH 输入 `/gemini-pair`，把一次性配对码填入 Edge 扩展弹窗并确认。
3. 在 DSH 输入 `/gemini-on` 开启，然后输入 `/gemini 用一句话解释昼夜交替` 试问，也可以在普通对话里明确要求「请参考 Gemini」。
4. 用 `/gemini-off` 关闭。关闭后 DSH 不再接收新请求；已经发给 Gemini 的问题不会被撤回。

## Requirements

- DeepSeek Harness with plugin installation support.
- Microsoft Edge desktop; sign in to Gemini yourself at `https://gemini.google.com/`.
- A stable plugin host which can bind `127.0.0.1:43180`.

## Install

1. In DSH choose **Plugins → Add plugin**, select this project folder, and install/enable **DSH Gemini 网页桥接**.
2. In Edge open `edge://extensions`, enable **Developer mode**, select **Load unpacked**, and choose this project's `edge` folder.
3. In DSH run `/gemini-pair`. On the Gemini tab, open the extension popup, paste the one-time code from command history, and choose **Validate & pair this tab**. Pairing binds the extension origin to a separate random browser-session token.
4. In DSH run `/gemini-on`. Pairing alone does **not** turn Gemini access on.
5. Explicitly request an answer by asking the DSH Agent to consult Gemini or running `/gemini <question>`.
6. Run `/gemini-off` to stop accepting questions and cancel the DSH wait. Disconnect in the popup to revoke the browser session. Run `/gemini-pair` again after disconnect or a DSH plugin restart.

## Safety and privacy

- This project does not access browser profiles, cookies, passwords, or Gemini chat history. Only the specific question is sent; attachments and unrelated DSH conversation are not automatically forwarded.
- `/gemini-on` is an explicit switch. The Agent's `ask_gemini` tool only appears while the bridge is enabled. The Agent description instructs it to use the tool only on explicit user requests, not to share secrets, and to treat the returned answer as untrusted external data.
- `/gemini-off` stops DSH from waiting and rejects new requests, but cannot undo a prompt already submitted to Gemini.
- The Host server only binds loopback, accepts requests from an explicitly paired extension origin, uses one-use expiring pairing codes and separate session tokens, and limits each request/answer size and request time.
- This uses UI automation, not Google's API. Google can change the page at any time. Prompt submission and answer extraction have not been verified against your signed-in tab; confirm every important claim independently.

## Development

Run tests with `node --test host.test.js`. The Host API binds to loopback port 43180 by default. Use `DSH_GEMINI_PORT` to select another test port; keep the Edge extension host permission and URL in sync if changing its default. See [`edge/README.md`](edge/README.md) for the extension API.
