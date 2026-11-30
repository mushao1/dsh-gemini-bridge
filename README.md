# DSH Gemini bridge

This project provides a local DSH bundle and an unpacked Microsoft Edge extension. Its DSH Web composer now has buttons to pair the current Gemini tab, enable/disable automatic consultation, and ask a focused question. Once enabled, the DSH model can proactively consult the paired Gemini website when an independent check or second opinion materially helps.

## 中文快速开始

1. 在 DSH 的「插件 → 添加插件」选择项目根目录；在 Edge 打开 `edge://extensions`，启用「开发人员模式」，选择「加载解压缩的扩展」，再选项目中的 `edge` 文件夹。
2. 在 Edge 切到已登录的 Gemini 标签页。在 DSH 输入区上方的 Gemini 按钮栏点击「配对标签页」。一次性配对码会由现有 DSH 命令显示在对话中；把它填入 Edge 扩展弹窗并点击「验证并配对」。
3. 在 DSH 按钮栏点击「开启自动咨询」明确授权。之后模型会自行判断是否值得做独立核实，无需每次提醒。若要直问，点「提问」，填入要发送给 Gemini 的问题，再点「发送问题」。该问题会发送给 Google；只填必要的非敏感内容。
4. 随时点「关闭桥接」。已经发送到 Gemini 的问题无法撤回。按钮不会覆盖正在编辑的草稿或附件：先发送或清空草稿，再使用桥接按钮。

## Requirements

- DeepSeek Harness with plugin installation support and Web Client plugins enabled.
- Microsoft Edge desktop; sign in to Gemini yourself at `https://gemini.google.com/`.
- A stable plugin host which can bind `127.0.0.1:43180`.

## Install

1. In DSH choose **Plugins → Add plugin**, select this project folder, and install/enable **DSH Gemini 网页桥接**.
2. In Edge open `edge://extensions`, enable **Developer mode**, select **Load unpacked**, and choose this project's `edge` folder.
3. On the Gemini tab, use the DSH composer's **Pair tab** button. Paste the one-time code from the resulting DSH command message into the Edge extension popup and choose **Validate & pair this tab**.
4. Click **Enable auto use** in the DSH composer to explicitly allow proactive Gemini consultation. The model can then call `ask_gemini` when a second opinion or independent, time-sensitive fact check materially helps; you do not need to ask for Gemini each time.
5. To send a direct question, use **Ask Gemini**, enter only the specific non-sensitive question, then choose **Send question**. Use **Turn off** to revoke the enable switch. Disconnect in the Edge popup to revoke the browser session; pair again after disconnect or a DSH plugin restart.

## Safety and privacy

- This project does not access browser profiles, cookies, passwords, or Gemini chat history. Only the focused question is sent; attachments and unrelated DSH conversation are not automatically forwarded. The model should minimize the prompt and not send secrets or personal data.
- **Enable auto use** is explicit authorization. It makes the `ask_gemini` tool available and tells the model when proactive use is appropriate; it cannot force a model that chooses not to use tools. **Turn off** disables it.
- The composer controls refuse to replace a nonempty draft or attachments. Direct Ask requires a separate explicit click to send its entered question.
- Turning off stops DSH from waiting and rejects new requests, but cannot undo a prompt already submitted to Gemini.
- The Host server only binds loopback, accepts requests from an explicitly paired extension origin, uses one-use expiring pairing codes and separate session tokens, and limits each request/answer size and request time.
- This uses UI automation, not Google's API. Google can change the page at any time. Prompt submission and answer extraction must be verified against your signed-in tab; independently check important claims.

## Run the focused checks

```sh
node --test host.test.js client.test.js
```
