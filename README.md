# DSH Gemini bridge

This project provides a local DSH bundle and an unpacked Microsoft Edge extension. Once enabled, the DSH model can proactively consult the Gemini website in one explicitly paired Edge tab when an independent check or second opinion materially helps; you do not need to ask it to use Gemini each time.

## 中文快速开始

1. 在 DSH 的「插件 → 添加插件」选择项目根目录；在 Edge 打开 `edge://extensions`，启用「开发人员模式」，选择「加载解压缩的扩展」，再选项目中的 `edge` 文件夹。
2. 在 Edge 切到已登录的 Gemini 标签页。在 DSH 输入 `/gemini-pair`，把一次性配对码填入 Edge 扩展弹窗并点击「验证并配对」。配对、状态、断开均可通过扩展弹窗按钮操作。
3. 在 DSH 输入 `/gemini-on` 明确授权开启。此后模型会自行判断是否值得向 Gemini 做独立核实，无需每次提醒；也可用 `/gemini 问题` 直接问。只发送回答该问题必需的非敏感信息。
4. 用 `/gemini-off` 关闭。关闭后 DSH 不再接收新请求；已经发给 Gemini 的问题不会被撤回。

## Requirements

- DeepSeek Harness with plugin installation support.
- Microsoft Edge desktop; sign in to Gemini yourself at `https://gemini.google.com/`.
- A stable plugin host which can bind `127.0.0.1:43180`.

## Install

1. In DSH choose **Plugins → Add plugin**, select this project folder, and install/enable **DSH Gemini 网页桥接**.
2. In Edge open `edge://extensions`, enable **Developer mode**, select **Load unpacked**, and choose this project's `edge` folder.
3. In DSH run `/gemini-pair`. On the Gemini tab, open the extension popup, paste the one-time code from command history, and choose **Validate & pair this tab**. Pairing binds the extension origin to a separate random browser-session token.
4. In DSH run `/gemini-on` to explicitly allow Gemini use. The model can then proactively call `ask_gemini` when a second opinion or independent, time-sensitive fact check materially helps; you do not need to ask for Gemini each time. `/gemini <question>` remains available for direct requests.
5. Run `/gemini-off` to stop accepting questions and cancel the DSH wait. Disconnect in the popup to revoke the browser session. Run `/gemini-pair` again after disconnect or a DSH plugin restart.

## Safety and privacy

- This project does not access browser profiles, cookies, passwords, or Gemini chat history. Only the focused question is sent; attachments and unrelated DSH conversation are not automatically forwarded. The model should minimize the prompt and not send secrets or personal data.
- `/gemini-on` is an explicit authorization switch. It makes the `ask_gemini` tool available and describes when the model should proactively use it; it cannot force a model that chooses not to use tools. `/gemini-off` disables it.
- `/gemini-off` stops DSH from waiting and rejects new requests, but cannot undo a prompt already submitted to Gemini.
- The Host server only binds loopback, accepts requests from an explicitly paired extension origin, uses one-use expiring pairing codes and separate session tokens, and limits each request/answer size and request time.
- This uses UI automation, not Google's API. Google can change the page at any time. Prompt submission and answer extraction must be verified against your signed-in tab; independently check important claims.

## Run the focused checks

```sh
node --test host.test.js
```
