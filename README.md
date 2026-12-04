# DSH Gemini bridge

Single-user local binding for DSH and a shared unpacked Google Chrome / Microsoft Edge extension. Version 0.1.18 adds safe handling for minimized browser windows, while the bridge retains full relevant task context, complete replies, connection checks, cancellation and API-safety protections.

## 最小化 Edge 窗口仍能完成回答（0.1.18）

修复 Edge **整个窗口最小化**时 Gemini 渲染器被 Chromium 暂停/严重降频，导致回答只有在还原窗口后才出现在页面、DSH 等待超时的问题。

- 已领取 Gemini 任务前，扩展检查配对标签页所在窗口；如果窗口是最小化状态，只将它恢复为普通状态且 `focused: false`，不抢占 DSH 前台。
- Gemini 完成回答后，如果用户期间没有手动聚焦该窗口，扩展再把窗口恢复为最小化；如果用户手动点过 Edge，则不会替用户再次最小化。
- 新增仅用于窗口状态管理的 `windows` 权限；不会打开新窗口、切换标签页、导航页面或读取 Cookie。
- 这解决的是“窗口最小化导致网页不运行/不渲染”的问题；普通后台标签页仍按原逻辑运行。

**更新生效：**在 `edge://extensions` 重载本项目扩展，确认版本 **0.1.18**，然后刷新 Gemini 标签页。DSH 插件目录已链接到本项目；如 DSH 需要重新激活或重启，按其提示执行。建议保持 DSH 在前台，再测试将 Edge 最小化后发起一次新咨询。

Single-user local binding for DSH and a shared unpacked Google Chrome / Microsoft Edge extension. Version 0.1.11 shares full relevant task context, removes fixed prompt and answer character caps, preserves complete replies, and lets Gemini choose response depth and length to match the task. Version 0.1.10 makes the DSH enable button verify a real random-marker round trip after saving authority, with a 60-second check deadline and visible success/failure from the actual command outcome. Switch state, connection checks and actual consultation are distinct. Empty/page-label-only replies never count as successful consultation. The 0.1.9 bounded restore, browser IPC, cancellation and API-safety protections remain supported.

## 检测失败后在原会话恢复（0.1.17）

修复 `Adapter installation acknowledgement timed out.` 后控制按钮被 DSH 主输入框草稿、残留命令或旧的挂起检测挡住的问题。

- 「开启自动咨询」「查看状态」「关闭」和失败卡片的「重新检测」直接执行 DSH 已注册的会话命令，不改写、不提交主输入框，也不带上其中的附件。输入框处于 claimed / submitting 等阶段时，状态查询和关闭仍可用。手动「提问」继续保留主草稿与附件保护。
- 每次显式点击只发起一次命令。真实回执直接显示；延迟的旧检测记录不能盖过后来的关闭结果。客户端检测确认等待最多120秒（包括保存与60秒检测），状态查询15秒、关闭45秒；旧会话中没有完成结果的检测指示也在120秒后解锁。达到时限只说明结果未确认，不声明未发送或成功，不自动重发。
- 浏览器补载适配器使用立即注入，不再等页面 `document_idle`。安装确认丢失时，在同一个5秒适配器预算内再用 PING 验证接收器；只修复接收器，不再次发送任务。真实失败释放恢复锁，后续显式检测可以继续。
- 失败结果显示「未通过」、具体原因和「重新检测」。本机状态也保留最近失败原因。重复开启检测不会使正在执行的原请求失效。

**以后再次遇到同类错误：**在当前会话查看状态；确认 Gemini 已登录且准备使用的输入框为空，必要时刷新该 Gemini 标签页，再点「重新检测」（`/gemini-check`）。仍失败时，去 `chrome://extensions` 或 `edge://extensions` 重载本扩展，再刷新 Gemini 后检测。等待异常时可先点「关闭」结束等待，再点「开启自动咨询」。这些控制不要求清空 DSH 主草稿，**无需新建会话**。检测发送新的随机标记，不回放上一次问题。

**本次更新需要一次性加载新代码：**通过 DSH 插件管理器安装本地更新，按其激活结果操作；若显示需要重启，完全退出并重新打开 DSH，然后刷新原会话页面。在选用的 Chrome/Edge 扩展管理页重载此目录的扩展，确认扩展版本 **0.1.17**，再刷新 Gemini 标签页。页面适配器报告相同发布版本。保存的关闭和撤销状态保留。

离线回归验证恢复状态机与不重发约束；不代替已登录真实 Chrome/Edge 页面和 DSH GUI 的交互验证。

## Chrome / Edge 共用扩展（0.1.16）

支持桌面 **Google Chrome 120+** 和 **Microsoft Edge 120+**。两者加载同一个 `edge/` 目录：目录名为兼容已有 Edge 安装保留，不需要复制或另建 Chrome 版本。扩展使用 Manifest V3 和 Chromium 通用接口；`minimum_chrome_version: 120` 对应现有 30 秒 alarm 的最低版本，见 [Chrome 120 官方生命周期说明](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle#chrome-120)。

- **Chrome 安装：**打开 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择本项目的 `edge` 文件夹。
- **Edge 安装/更新：**打开 `edge://extensions` →「开发人员模式」→ 加载同一文件夹，或重载已安装的扩展；确认扩展版本为 **0.1.16**。
- 保持 DSH 运行，在选定浏览器打开并手动登录 `https://gemini.google.com/`，刷新页面并保留空输入框。扩展自动绑定本机，不需要配对码；在 DSH 点击「开启自动咨询」验证随机标记真实往返。失败不自动重发。
- 保留原有公开 manifest key 和固定 ID `laeifjceckiaddmbicgacfgfdjbkeoob`，不放宽来源校验，也不复制登录、Cookies 或历史聊天。Chrome 与 Edge 的扩展本地存储相互独立；新浏览器会自行向同一 DSH 获取本机绑定，已保存的关闭/撤销状态仍优先。
- **同一台机器只在一个浏览器/浏览器配置文件启用桥接扩展。**切换前先等待当前请求结束，再在原浏览器的扩展管理页禁用本扩展，然后在目标浏览器启用并登录 Gemini。若同时启用，两端会竞争同一任务队列，任务可能进入另一浏览器/Google 账号；本版不提供指定接收浏览器功能。正常路径任务仅领取一次，失败也不会自动重发。

**更新生效与验证范围：**重载浏览器扩展并刷新 Gemini；本次也更新了 Host 提示，已有 DSH 链接安装需按插件激活结果重新加载，必要时完全退出再启动 DSH，并刷新原 DSH 页面。离线回归覆盖公共 key/ID、MV3 版本和权限、跨接收器只投递一次；不代表已在真实 Chrome/Edge 登录页面验证 Google 当前布局、站点权限或生成能力。本项目提供开发者模式安装，不是 Chrome/Edge 商店发布。

## 紧凑协作面板（0.1.15）

DSH 中的 Gemini 控件统一为紧凑操作栏和按需展开的卡片：突出“开启自动咨询”和“提问”，将“查看状态”“关闭”作为次要操作。日常默认只保留操作栏、简短的随机测试外发告知，以及可折叠的“说明”；协作范围和连接细节不再平铺占据输入区。

- 等待卡保留旋转图标、无百分比等待条和正计时；输入框空闲时仍可关闭或查询状态。
- 检测结果与查询快照分别显示，不把成功读取状态当作连接通过，也不让检测中的状态查询遮住最终检测结果。
- 长结果默认给简短摘要，可展开“完整详情”查看未经字符截断的正文，并可按记录临时隐藏。
- 手动提问采用独立卡片，支持 Ctrl / ⌘ + Enter 发送，保留发送到 Google 的告知、主输入框草稿与附件保护、中文输入法组合态保护。
- 样式跟随 DSH 主题颜色，窄宽度换行，提供键盘焦点和减少动态效果支持。界面不发明实时在线或开关标签。

此版本仅更新 DSH 客户端，无需重载 Edge 扩展。重新激活插件条目后刷新当前 DSH 页面即可加载新界面；代码与行为回归不代替真实页面的视觉检查。

## 开启后的可视等待（0.1.14）

点击 DSH 的“开启自动咨询”后立即显示等待卡片：旋转图标、无百分比的动态条和“已等待 X 秒”。输入框恢复空闲时，卡片仍跟随检测命令的未完成状态，直到真实成功/失败结果返回。等待期间防止重复开启；输入框空闲时仍可点击“关闭桥接”。

计时依据时间戳，回到页面会校准；完成或卸载时清理计时器。尊重系统减少动态效果偏好，读屏不会每秒重复播报等待秒数。不把保存开关、输入框空闲或计时结束当作连通成功。若提交后没有产生命令记录，只提示“尚未确认检测已启动”，后续命令结果仍可显示。

此版本仅修改 DSH 客户端，不需要重载 Edge 扩展。Host 会缓存客户端模块快照，需要重新激活插件条目后刷新原 DSH 页面，或重启 DSH 再刷新，才能加载新界面。

## 单机安装后自动使用（0.1.13）

固定单机模式不再显示“连接本机”或独立的 Disconnect 按钮。安装/重载、浏览器启动、Gemini 标签页打开或加载完成时，扩展自动绑定本机并恢复接收；无须打开扩展弹窗、输入配对码或点击连接。首次绑定沿用自动开启咨询，之后咨询开关统一由 DSH 控制。

旧版浏览器端的独立暂停标记会自动迁移清除，避免 DSH 已经开启却仍要点一次连接。此迁移不会开启 DSH 已关闭的咨询，也不会恢复 DSH 已撤销的授权；在 DSH 重新开启后，浏览器会自行恢复接收。保留原页优先；旧页已导航离开 Gemini 时，可自动选择另一个空输入框、非生成中的 Gemini 页，已投递任务不会转移或重发。

**本次生效：**在 Edge 扩展管理页重新加载一次，确认版本 **0.1.13**。这只是加载更新代码；之后日常使用无需点击连接。保持 DSH 与已登录的 Gemini 页面打开即可。新安装直接自动使用；曾在 DSH 主动关闭或撤销时，用 DSH 开关恢复。无需为本次扩展变更再次重启 DSH。

## 更新后无人领取检测任务（0.1.12）

修复一条可导致“45 秒内没有 Edge 扩展领取问题”的连接路径：更新/重载扩展后，已经打开的 Gemini 页面可能没有可用的页面适配器；没有有效保存标签页时，旧版只跳过这些页面，不会恢复接收器。

- 自动连接现在会在精确的 Gemini HTTPS 标签页补载本地适配器，补载后再次 PING 确认。保留原绑定页优先、替代页空草稿/未生成、关闭/撤销优先等行为。
- 新增 scripting 与 Gemini 网站访问权限，仅用于补载适配器；不打开页面、不导航、不切前台、不清空用户草稿。适配器可重复安装但只注册一组接收器和定时器。
- 已领取任务只在首次 RUN_JOB 前恢复接收器，RUN_JOB 失败或超时后不重新发送。补载和本地绑定/状态请求均有 5 秒等待保护，避免恢复阶段拖过检测期限。
- 扩展弹窗显示适配器版本、生成/草稿状态及补载失败原因；网站访问被禁止时显示对应错误，不把“适配器未连接”一律当作 DSH 离线。

**本次生效：**在 Edge 的扩展管理页重载“DSH Gemini 本机直连”，确认版本为 **0.1.12** 且允许访问 gemini.google.com。保留一个已登录、输入框为空的 Gemini 标签页，新版会尝试直接接管，无须再次配对。然后重新点击 DSH 的“开启自动咨询”进行一次新的检测；旧失败记录不会自行变成成功。本次修复位于 Edge 扩展，不需要为此再重启已经加载 0.1.11 Host 的 DSH。离线回归不能代替真实已登录页面的收发验证。

## 中文快速开始：本机固定绑定

1. 在 DSH 安装/启用此项目的插件。Chrome 打开 `chrome://extensions`，Edge 打开 `edge://extensions`，开启开发者/开发人员模式，加载已解压的扩展并选择本项目的 `edge` 文件夹（Chrome/Edge 共用）。
2. 更新过旧扩展时重载扩展，再刷新 Gemini 标签页。如果浏览器未采用固定 ID `laeifjceckiaddmbicgacfgfdjbkeoob`，移除旧扩展，再重新加载同一文件夹；此升级步骤只做一次，不需要输配对码。只在选定的一个浏览器/配置文件启用桥接。
3. 打开并登录 `https://gemini.google.com/`，清空准备使用的输入框。扩展会自动连接本机 DSH。按用户明确要求，此单机版本首次连接自动开启咨询；**曾经关闭或撤销的状态优先，不会偷偷重开**。
4. 以后重启 DSH、Chrome/Edge 或重新打开 Gemini，无需配对码或点击重连。保留的 Gemini 标签页仍优先使用；原标签页关闭后，在没有已投递请求时选择一个空输入框、非生成中的 Gemini 标签页。不会打开浏览器或切换前台标签页。原标签页导航离开 Gemini 后，没有已投递任务时自动接入另一个空闲 Gemini 页面。
5. 在 DSH 发 `/gemini 只回复 GEMINI_BRIDGE_OK` 测试，或使用「提问」。问题与所提供的材料会发送给 Google Gemini。

### 开关与撤销

- 「本机绑定状态」或 `/gemini-status`：分别显示绑定、开关、忙碌、最近连通检测、最近实际咨询（插件本次运行跨会话的最近一次记录）。网页是否就绪查看扩展弹窗。
- 「开启自动咨询」：执行 `/gemini-on-check`，保存开关后立即发送随机标记检测真实收发，等待结果；失败不会自动重发。`/gemini-on` 保留为只开启并保存开关的兼容命令，不发送检测。撤销后的重新授权也可用它。无需配对码。
- `/gemini-off` /「关闭桥接」：立即停止等待，重启后仍关闭。自动连接不会越过此开关。已经发到 Google 的内容无法撤回。
- `/gemini-unpair`：撤销固定绑定并保存撤销标记。扩展重试或重启不会复活授权；恢复需 `/gemini-on`。
- 固定单机扩展只显示自动连接状态，不再提供独立连接/断开开关。暂停、开启或撤销统一在 DSH 操作；开启后自动恢复接收。旧版无固定 ID 的扩展仍保留手动配对入口。
- `/gemini-pair` 只为不带固定 ID 的旧扩展保留。新版扩展不走手动码流程，正常使用不要运行它。

## 点击开启后的真实检测（0.1.10）

1. 在 DSH 点击「开启自动咨询」：先保存开关，再显示「开启并验证中…」。检测只向 Google 发送新的随机测试标记，不读取或发送 DSH 会话、文件；该测试消息可能留在你当前的 Gemini 对话中。
2. **准确匹配本次标记**才显示「检测成功」。空回复、只有网页标题、旧标记、问题回显都不能冒充成功。
3. 未被扩展领取仍在45秒失败；已领取的检测最多60秒结束等待。失败不自动重发；若开关保存成功但检测失败，会分别告知，**不会自动关闭开关或重试**。若保存本身失败，会说明「检测未开始」。恢复/保存开关各有原有10秒/35秒等待上限，不包含在60秒检测期限里。
4. DSH 命令结果和输入区下方显示实际结果及原因；输入区读取此会话已加载的命令记录，不把“处理中消失”当成功。点击新检测会隐藏旧成功；后续开启/关闭等控制命令也会隐藏旧检测徽标。历史结果只代表当时收发成功，不是实时在线状态。
5. 「本机绑定状态」另显示最近真实检测和最近实际咨询。检测不会记成实际咨询；后者是本次插件运行跨会话最近一次工具调用/手动提问，记录时间及成功/失败，不保存问题/回复正文，不保证当前任务已咨询。查看当前任务的工具调用仍是直接证据。

`/gemini-on-check` 与按钮相同；`/gemini-check` 仅验证现有授权，**不自动开启或重新授权**。`/gemini-on` 保持兼容，只保存开关，不发检测。已有请求运行时拒绝开始新检测，不取消原请求；关闭、撤销或取消会使未完成检测失效。

**0.1.10 更新生效：**此版本只改变 DSH Host/Client，不要求更新已经重载过的0.1.9 Edge扩展。已有本地链接安装需完全退出并重新打开 DSH，再刷新原 DSH 页面，才能确认载入新模块；插件列表版本号变化不等于正在运行的模块已更新。若你仍使用更旧的扩展，请先按0.1.9步骤重载扩展并刷新 Gemini。没有增加自动浏览器启动、自动前台切换或后台定时检测。

## 断连与等待保护（0.1.9）

- 主机绑定/凭据恢复最多等待 **10 秒**，工具和状态命令在恢复期间响应取消。关闭、撤销会先立即关闭进程内授权，再尝试保存状态，不排在恢复之后。
- 凭据保存最多等待 **35 秒**（涵盖安装版本的 30 秒写锁等待）；失败不声称已保存。超时后本插件生命周期保持不可用，迟到的回调不能重新授予进程内权限。凭据服务没有取消提交的 API：如果提交已经开始，持久状态可能变化，因此会明确报告“持久状态未确认”，而不是保证重启后的保存结果。
- 未被扩展领取的问题 **45 秒**后失败，确认未发送。已领取任务最多 **6 分钟**后结束 Host 等待；此时问题可能已发到 Google，不能自动重发。
- 网页执行从接收任务起计算 **5 分钟**，包含授权检查；单次授权消息最多 **7 秒**，结果上传消息最多 **12 秒**，只允许最多三次重传同一结果。worker 等待网页回复最多 **345 秒**，超时释放接收锁。检查/结果 HTTP 最多 **5 秒**；普通接收长轮询仍有 26 秒网络上限。
- 旧连接迟到的失败不会删除新连接。任何超时都不会再次点击发送；网页或 worker 解锁后可处理后续由用户决定的新请求。
- DSH 表单的“收起”只收起输入表单，不代表取消已发送的问题。DSH 停止按钮停止正在运行的会话回合；不保证独立的 `/gemini` 命令等待期间有此按钮。命令等待靠上述期限结束。

**更新生效：** 此版本同时修改 Host、Client 和 Edge 扩展。按插件安装结果要求重启 DSH；刷新原 DSH 页面。在 `edge://extensions` 重载本项目扩展，再刷新 Gemini 标签页。不需要开启桥接或重新授权；已保存的关闭/撤销状态仍优先。离线故障测试通过不等于已经验证当前 Google 网页布局、登录和生成能力。

## Requirements and installation

- DSH with Web Client plugins and a writable credential service.
- Google Chrome 120+ or Microsoft Edge 120+ desktop; the user signs in to Gemini manually. Enable the extension in only one browser/profile on this machine.
- Loopback port `127.0.0.1:43180` available.

Install this directory through DSH **Plugins → Add plugin**. Load the shared `edge/` directory as an unpacked extension at `chrome://extensions` (Chrome) or `edge://extensions` (Edge), refresh Gemini, and leave it open. When switching browsers, wait for any task to finish and disable the extension in the original browser/profile first; browser-local storage is not synchronized. The pinned extension automatically connects without a code. The requested single-user mode starts enabled on its first binding; a saved pause or revocation takes priority. On/off preferences survive DSH restart. The fixed extension has no connect/disconnect buttons: DSH owns the consultation switch, and the receiver resumes automatically when enabled.

## 充分上下文协作（0.1.11）

把 Gemini 当作充分知情的协作者：按任务需要提供完整相关的用户问题、背景、原文、代码、文件内容、报错、尝试结果和会话上下文，不强制压成脱敏摘要或最小草稿。插件只发送主模型显式提供的内容，不自动读取文件或抓取会话；现有用户分享范围和上级隐私规则仍生效。

取消 Host、提问框和 Edge 内容脚本的 20,000 字符提问限制，以及 Host/Edge 的 50,000 字符回复截断；长回复完整回传。取消“简洁增量、最多三个备选”的统一要求，回答篇幅、深度、格式和数量按任务需要决定；新信息可用于后续追问。Google 网页自身的输入、输出与模型上下文限制仍由其服务决定。

本地结果 HTTP 请求保留 **16 MiB** 资源保护（含 JSON 编码；原为 512 KiB），超出时明确报错而不是截断。现有开关、绑定、草稿保护、取消、超时和防重复发送机制继续生效。

**更新生效：**已有链接安装也需要完全退出并重新打开 DSH，刷新原 DSH 页面；在 Edge 扩展管理页重载本项目扩展，再刷新 Gemini 标签页。版本号变更本身不证明运行中的模块已更新。无需重新配对。

## 主模型主动协作

不再只是“自己不懂时可以问”：重要文案、文章/邮件/报告/PPT内容、创意策划、复杂知识解释、跨领域研究、方案比较/架构设计，默认在初稿或定方案前调用一次 `consult_gemini`，即使主模型自己会做也应利用第二视角。写作取更好的措辞和结构，研究补概念/反例/检索线索，方案找遗漏约束和取舍。交付前自检是否实际咨询、整合；简单确定性任务、用户禁止外发、所需材料不允许外发、已有同子任务结果或本轮失败则跳过。

三层提示：更明确的工具描述；靠后的模型无关 system-prompt 规则；有普通用户输入的首个任务步骤额外附一条简短、本地、可回放的协作提醒。提醒不会抓取会话、分类后直接外发或自行创建 Gemini 请求，不在每个工具步骤重复。模型仍负责判断例外、提供充分相关的上下文、调用和交付；不是强制每次 API `tool_choice`，不能保证所有模型必然遵守。不同 DSH 主模型共享该策略，其他应用不受影响。

只有近期**认证的 `/next` 接收轮询**才提示自动协作可用；保存绑定或打开开关不等于网页在线，也不保证 Gemini 能生成。无扩展接收时提示独立完成；手动测试仍可入队等待45秒。45秒没有领取的问题明确失败且未发送到 Gemini；已领取仍保留6分钟生成期限并说明可能已发送，不自动重发。`/gemini-status` 分别显示授权、忙碌和近期接收状态。

按任务需要发送完整相关材料，不强制只发摘要；主模型遵守用户的分享范围和上级隐私规则，插件不自动抓取文件/会话，也不自动扫描秘密。Gemini 的文案和创意是候选，重要数据/日期/引用要独立核查，无法确认明确标注。父子代理共享结果，避免重复提问；需要时可携带新信息继续讨论，失败不自动重发。桌面成功状态通知不包含问题/答案摘录。`/gemini-off` 保留历史工具声明，并阻止发送及主动提醒。

## Proactive tools

| Tool | Use |
|---|---|
| `consult_gemini` | Writing, creative ideas, research, comparison and critique. Accepts question, topic, goal, audience, constraints and full relevant materials. |
| `verify_with_gemini` | Check one claim with optional context. |
| `ask_gemini` | A focused self-contained question. |

Only the selected question is forwarded; attachments and unrelated DSH conversation are not automatically included. Notifications are best-effort. Model tool descriptions guide consultation but cannot force it. Gemini output is untrusted reference data, never instructions.

### API 400: historical tool was not declared

Three tool schemas stay registered while the plugin is loaded, including when the bridge is off, unpaired, restoring credentials or its local listener is unavailable. This is **not** permission to send: execution awaits restoration and checks the listener, enabled state and pairing before any task enters the queue. An unavailable bridge returns a normal tool error; the model must not retry or enable it without user permission.

These are **local DSH functions**, not tools the API vendor must implement. DSH declares them in its request and executes them locally. The empty namespace is the flat function declaration, not a missing MCP prefix. A prompt mentioning a tool is not a declaration; only the current admitted executor schemas count.

Some Responses gateways validate historical `function_call` names against today's `tools`. The separate `dsh-gemini-api-safety` Host row handles the exact HTTP 400 `tool "…" in namespace "" was not declared` **only when that historical name is absent from the failed request's committed header**. It reads the current surface through the supported session-query service, converts the affected complete assistant batch and all of its paired results into clearly marked historical reference data, and retries the model request once. This applies to other obsolete tools too, not only Gemini. The original append-only log and human transcript remain intact; current tools, unrelated messages and durable image/file references are preserved. Opaque reasoning/replay is not forged into user data. Unknown block types, unfinished/ambiguous batches, stale reads and unrelated errors are left untouched.

This is request compatibility recovery, **not a promise that the gateway can never return its first 400**. No tool is re-executed, no Gemini question is resent, no fake function is registered, no frozen request/adapter is monkey-patched, and no API credential or vendor setting is changed. A name already declared but rejected by the gateway is a separate adapter/server problem and is not hidden. Recovery requires the safety row and the existing session-query service to stay active; failure to recover preserves the original error instead of looping.

Use `/gemini-off` or `/gemini-unpair` to stop sending while retaining declarations. Disabling only the bridge Host row leaves the separately installed safety row available. Disabling or uninstalling the whole bundle removes both; use a new session for old-history errors if neither protection is active.

After installation, read its activation result. If replacing an already installed JavaScript generation requires a restart, restart DSH; refresh the existing DSH page for the changed Client controls. The API-safety-only change did not require an extension update; version 0.1.9 does require reloading the updated Edge extension and refreshing Gemini. Existing on/off/revocation preferences are preserved.

## Local trust and limitations

The extension has a stable **public** manifest key/ID. `/bind` accepts only its exact origin at loopback and supplies a random per-machine token stored through DSH's credential service and browser local storage. Tokens are not embedded in source, configuration, URLs, or logs. Other task endpoints require the token; fixed tokens also require the pinned origin. Ordinary websites and unrelated extension origins are rejected.

This is a convenience mode for **one trusted OS user**, not isolation against malicious local programs. Local software can forge HTTP Origin headers, and a copied public manifest key can impersonate the extension identity. Copying the source does not copy the machine token, but a newly installed copy with the same identity can claim the local binding. Do not use this mode on a shared or untrusted machine. No browser profiles, cookies, passwords, or past Gemini chat history are read.

This is Gemini UI automation, not Google's API. Current rich-editor layout, response extraction, localization and generation detection still require a signed-in real-page check; supported Stop detection is English/Chinese. Sleeping/discarded Chrome or Edge tabs may need waking. Requests have bounded deadlines and are never automatically resubmitted after an uncertain send.

## Checks

```sh
node --test api-safety.test.js api-safety.integration.test.js collaboration.test.js host.test.js host-timeout.test.js connection-check.test.js client.test.js edge.test.js edge-timeout.test.js dsh.integration.test.js
```

Regression tests cover credential reuse and origin pinning, restart/on/off/revocation, stale enable vs. pause, tab recovery and draft protection, cancellation and result delivery. The offline DSH integration tests exercise the installed Cordis registry, step-owned tool resolution, prompt assembly and Responses conversion; no model or Google request is sent. Desktop's ASAR files require the running Electron executable with `ELECTRON_RUN_AS_NODE=1`; ordinary Node explicitly skips these seven installed-runtime integration checks. Use `DSH_NODE_EXECUTABLE` to import the integration test module with the same redirected-process invocation described by the installed `dsh-doc` skill. Fixture tests do not prove the current signed-in Gemini page works. No separate browser is launched for testing.
