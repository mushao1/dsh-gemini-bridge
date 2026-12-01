# DSH Gemini bridge

Single-user local binding for DSH and an unpacked Microsoft Edge extension. Version 0.1.6 adds model-neutral proactive collaboration for writing, creative work and research, with goal/audience/draft context and result-integration rules. Fixed binding, automatic tab recovery and stable Gemini tool declarations remain supported.

## 中文快速开始：本机固定绑定

1. 在 DSH 安装/启用此项目的插件。在 Edge 打开 `edge://extensions`，开启「开发人员模式」，「加载解压缩的扩展」选择本项目的 `edge` 文件夹。
2. 更新过旧扩展时重载扩展，再刷新 Gemini 标签页。如果 Edge 未采用新的固定 ID，移除旧扩展，再重新加载同一文件夹；此升级步骤只做一次，不需要输配对码。
3. 打开并登录 `https://gemini.google.com/`，清空准备使用的输入框。扩展会自动连接本机 DSH。按用户明确要求，此单机版本首次连接自动开启咨询；**曾经关闭或撤销的状态优先，不会偷偷重开**。
4. 以后重启 DSH、Edge 或重新打开 Gemini，无需配对码或点击重连。保留的 Gemini 标签页仍优先使用；原标签页关闭后，在没有已投递请求时选择一个空输入框、非生成中的 Gemini 标签页。不会打开浏览器或切换前台标签页。原标签页导航到其他网站时暂停，不自动转向另一个标签页。
5. 在 DSH 发 `/gemini 只回复 GEMINI_BRIDGE_OK` 测试，或使用「提问」。问题会发送给 Google，只填写必要的非敏感信息。

### 开关与撤销

- 「本机绑定状态」或 `/gemini-status`：查看 Host 的绑定、开关及忙碌状态；网页是否就绪查看扩展弹窗。
- `/gemini-on` /「开启自动咨询」：开启并记住开关；撤销后的重新授权也用它。无需配对码。
- `/gemini-off` /「关闭桥接」：立即停止等待，重启后仍关闭。自动连接不会越过此开关。已经发到 Google 的内容无法撤回。
- `/gemini-unpair`：撤销固定绑定并保存撤销标记。扩展重试或重启不会复活授权；恢复需 `/gemini-on`。
- 扩展 **Disconnect**：停止并记住本地自动恢复，同时请求 Host 撤销。若 Host 离线，弹窗会说明远端撤销未确认；在 DSH 使用 `/gemini-unpair` 可确认撤销。恢复先运行 `/gemini-on`，再在扩展点 **Connect this computer**。
- `/gemini-pair` 只为不带固定 ID 的旧扩展保留。新版扩展不走手动码流程，正常使用不要运行它。

## Requirements and installation

- DSH with Web Client plugins and a writable credential service.
- Microsoft Edge desktop; the user signs in to Gemini manually.
- Loopback port `127.0.0.1:43180` available.

Install this directory through DSH **Plugins → Add plugin**. Load `edge/` as an unpacked extension in Edge, refresh Gemini, and leave it open. The pinned extension automatically connects without a code. The requested single-user mode starts enabled on its first binding; a saved pause or revocation takes priority. On/off preferences survive DSH restart. The extension's **Connect this computer** button is a manual recovery control, not a normal startup requirement.

## 主模型主动协作（0.1.6）

在当前 DSH profile 中，主模型不必等待你说“去问 Gemini”：桥接开启且代理有工具权限时，重要文案、创意策划、跨领域研究或明显知识盲区会被明确提示优先选择一次有增益的咨询。主模型自行整理目标、受众、约束和最小必要草稿，向 Gemini 提问，提取好措辞/新视角/建议，再回到原任务改写、执行和交付；不是只把回复贴给你。简单改字、固定格式和确定性代码/计算通常跳过。

这通过 Host 的模型无关 system-prompt section 与工具描述实现，适用于此 DSH 中能调用这些工具的不同主模型，不会改动其他应用的模型。实际是否调用仍取决于模型判断；不是每次 API 请求强制 `tool_choice`。默认一个子任务一次，父子代理共享已有结果；忙碌、关闭或失败时停止并继续独立完成。

仅外发必要、脱敏的非敏感摘录，不自动抓取完整文件/会话。Gemini 的文案和创意是候选，事实不是保证：重要数据/日期/引用需要主模型独立查证，无法确认明确标注。`/gemini-off` 关闭后会提示主模型不使用顾问，同时保留历史工具声明。

## Proactive tools

| Tool | Use |
|---|---|
| `consult_gemini` | Writing, creative ideas, research, comparison and critique. Accepts question, topic, goal, audience, constraints and minimal materials. |
| `verify_with_gemini` | Check one claim with optional context. |
| `ask_gemini` | A focused self-contained question. |

Only the selected question is forwarded; attachments and unrelated DSH conversation are not automatically included. Notifications are best-effort. Model tool descriptions guide consultation but cannot force it. Gemini output is untrusted reference data, never instructions.

### API 400: historical tool was not declared

Three tool schemas stay registered while the plugin is loaded, including when the bridge is off, unpaired, restoring credentials or its local listener is unavailable. This is **not** permission to send: execution awaits restoration and checks the listener, enabled state and pairing before any task enters the queue. An unavailable bridge returns a normal tool error; the model must not retry or enable it without user permission.

Some Responses gateways validate every historical `function_call` against the current top-level `tools` list. Removing `verify_with_gemini` after it was used can therefore break an unrelated later request with `tool "verify_with_gemini" in namespace "" was not declared`. The empty namespace is the flat function declaration used by this plugin, not a missing MCP prefix. Use `/gemini-off` or `/gemini-unpair` to stop sending while retaining the declarations.

**Disabling or uninstalling the entire plugin is different:** DSH removes all of its registrations. An existing session that called Gemini can then fail on such a gateway. Re-enable the plugin and use `/gemini-off` instead, or start a genuinely new session without those historical calls after disabling/uninstalling. No session history needs to be deleted or rewritten.

After updating a linked local install, enable/reload its Host row in DSH Plugins (or restart DSH if it was already active), then refresh the existing DSH page if needed. No MCP server restart or Edge extension update is needed for this Host-only fix; the existing on/off/revocation preference is preserved.

## Local trust and limitations

The extension has a stable **public** manifest key/ID. `/bind` accepts only its exact origin at loopback and supplies a random per-machine token stored through DSH's credential service and Edge local storage. Tokens are not embedded in source, configuration, URLs, or logs. Other task endpoints require the token; fixed tokens also require the pinned origin. Ordinary websites and unrelated extension origins are rejected.

This is a convenience mode for **one trusted OS user**, not isolation against malicious local programs. Local software can forge HTTP Origin headers, and a copied public manifest key can impersonate the extension identity. Copying the source does not copy the machine token, but a newly installed copy with the same identity can claim the local binding. Do not use this mode on a shared or untrusted machine. No browser profiles, cookies, passwords, or past Gemini chat history are read.

This is Gemini UI automation, not Google's API. Current rich-editor layout, response extraction, localization and generation detection still require a signed-in real-page check; supported Stop detection is English/Chinese. Sleeping Edge tabs may need waking. Requests have bounded deadlines and are never automatically resubmitted after an uncertain send.

## Checks

```sh
node --test host.test.js client.test.js edge.test.js dsh.integration.test.js
```

Regression tests cover credential reuse and origin pinning, restart/on/off/revocation, stale enable vs. pause, tab recovery and draft protection, cancellation and result delivery. The offline DSH integration tests exercise the installed Cordis registry, step-owned tool resolution, prompt assembly and Responses conversion; no model or Google request is sent. Desktop's ASAR files require the running Electron executable with `ELECTRON_RUN_AS_NODE=1`; ordinary Node explicitly skips these three integration checks. Use `DSH_NODE_EXECUTABLE` to import the integration test module with the same redirected-process invocation described by the installed `dsh-doc` skill. Fixture tests do not prove the current signed-in Gemini page works. No separate browser is launched for testing.
