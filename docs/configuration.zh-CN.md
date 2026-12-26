# 配置与参考

dsh-feishu 的技术参考：全部配置键、环境变量、命令、配置页、屏蔽语义、故障排查与已知边界。事实以远端 `main` 分支为准（核对日期 2026-12-21）。

## 配置（`config:` 块）

patch 文件的 `config:` 块由 `src/config.ts` 的 schema 校验。标为 **热生效** 的键是 volatile：改完无需重启 dsh，并显示在配置页「运行参数」标签页。

| 键 | 默认值 | 热生效 | 说明 |
| --- | --- | --- | --- |
| `mode` | `"on"` | 否 | `"off"` 完全停用插件 |
| `domain` | `"feishu"` | 否 | `"feishu"`（国内）或 `"lark"`（国际版） |
| `operators` | `[]` | 否 | open_id 白名单。生效名单 = 本项 ∪ dsh 主目录 `dsh-feishu-state.json` 的 `pairedOperators` ∪ `DSH_FEISHU_OPERATORS`（逗号分隔）。为空时 bot 以配对模式启动 |
| `appId` | `""` | 否 | 明文 app id——仅本地测试 / 配置参考；优先用 `appIdRef` 或 `DSH_FEISHU_APP_ID` |
| `appSecret` | `""` | 否 | 明文 app secret——仅本地测试逃生口；优先用 `appSecretRef` 或 `DSH_FEISHU_APP_SECRET` |
| `appIdRef` | `"DSH_FEISHU_APP_ID"` | 否 | app id 的凭据服务 ref 名 |
| `appSecretRef` | `"DSH_FEISHU_APP_SECRET"` | 否 | app secret 的凭据服务 ref 名 |
| `baseUrl` | 未设置（官方域名） | 否 | OpenAPI base URL 覆盖，离线/端到端注入缝（issue #19），如 `http://127.0.0.1:8787`。同时重定向 WS 端点发现（`<baseUrl>/callback/ws/endpoint`）；纯 HTTP stub 须注入 `wsFactory` 或接受永久重连，代理须转发该路径。生产不设置时行为不变。Env fallback（config 优先）：`DSH_FEISHU_BASE_URL` |
| `statusIntervalMs` | `5000` | 是 | 过程卡刷新节拍（伪流式），范围 [5000, 600000] |
| `bodySegmentChars` | `3500` | 是 | 降级分段阈值：仅当卡片发送失败、回复需以正文卡重发时使用；超出 [500, 30000] 报错停用 |
| `resumeListStyle` | `"auto"` | 是 | `/resume` 列表渲染：`auto` 先发表格卡、失败回落 markdown 列表；`table` / `list` 强制一种 |
| `btwContextMessages` | `6` | 是 | `/btw` 旁路调用携带的最近对话快照条数，范围 [0, 50]；`0` = 不带快照 |
| `backgroundPush` | `"off"` | 是 | 手机未绑定会话的完成推送（发到最后活跃的聊天）：`off` / `cron`（带 cron 投递或子代理结算通知的回合）/ `all`（所有回合结束）。Env：`DSH_FEISHU_BACKGROUND_PUSH` |
| `roundButtons` | `"off"` | 是 | `on` 在运行中的过程卡加 ⛔ 停止按钮；冻结的结束卡永不渲染按钮；`off` 过程卡也无按钮——停止走 `/stop`（自带确认卡）。Env：`DSH_FEISHU_ROUND_BUTTONS` |
| `toolDetail` | `"off"` | 是 | 活动行的工具参数摘要：`off` 只显示名称；`brief` 把原始参数 JSON 折叠成一行（80 字符）；`full` 保留多行形态、截断到 600 字符。Env：`DSH_FEISHU_TOOL_DETAIL` |
| `askRace` | `true` | 是 | 绑定会话的 ask/审批卡与下游 （GUI）界面竞速：先答者胜，败者卡片撤回；`false` 恢复旧的尾部注册、认领后消费行为。Env：`DSH_FEISHU_ASK_RACE` |
| `askRouterTakeover` | `false` | 是 | 未打补丁的 `dsh-ask-router` 逃生口：存在 `askSurfaces` 服务且 `askRace` 开时，`true` 跳过 `router.register` 改为在独立瀑布上竞速，避免叠出第二张卡。Env：`DSH_FEISHU_ASK_ROUTER_TAKEOVER` |
| `foreignAskAnswer` | `"off"` | 是 | `on` 允许手机回答非绑定会话的提问——卡片标「未绑定 · …」，答案经瀑布回传给提问会话。Env：`DSH_FEISHU_FOREIGN_ASK_ANSWER` |
| `askTimeoutMs` | `0` | 是 | 提问卡超过此毫秒数未答时发**一张**提醒卡，范围 [0, 3600000]；作答或关闭即取消计时；`0` 关闭看门狗。Env：`DSH_FEISHU_ASK_TIMEOUT_MS` |
| `navbarEntry` | `"show"` | 是 | 侧栏配置入口显隐：`show` 总是显示、`hide` 总是隐藏、`auto` 等同 `show` |
| `stateScope` | `"shared"` | 否 | 状态文件作用域：`shared` 用单一 `~/.dsh/dsh-feishu-state.json`；`isolated` 每个 dsh profile 一份；启动时决定 |

热生效的 12 个键：`statusIntervalMs`、`bodySegmentChars`、`resumeListStyle`、`btwContextMessages`、`backgroundPush`、`roundButtons`、`toolDetail`、`askRace`、`askRouterTakeover`、`foreignAskAnswer`、`askTimeoutMs`、`navbarEntry`。

凭证解析优先级：patch 明文 > 环境变量 `DSH_FEISHU_APP_ID` / `DSH_FEISHU_APP_SECRET` > 凭据服务。

环境变量覆盖（config 优先）：`DSH_FEISHU_APP_ID`、`DSH_FEISHU_APP_SECRET`、`DSH_FEISHU_OPERATORS`、`DSH_FEISHU_BASE_URL`、`DSH_FEISHU_BACKGROUND_PUSH`、`DSH_FEISHU_ROUND_BUTTONS`、`DSH_FEISHU_TOOL_DETAIL`、`DSH_FEISHU_ASK_RACE`、`DSH_FEISHU_ASK_ROUTER_TAKEOVER`、`DSH_FEISHU_FOREIGN_ASK_ANSWER`、`DSH_FEISHU_ASK_TIMEOUT_MS`。

## 配置页（desktop 与 web）

插件在左侧导航栏注册独立页面「飞书机器人」；Plugins 页里的配置行入口保留并渲染同一页面。四个标签页：

- **状态**：顶部四张指标卡（长连接、`armed`、`configured`、绑定会话），下方是连接、运行、版本、动作、管理员名单与应用凭据卡片。只有一个「上次更新 + 刷新」，不轮询。版本卡显示当前版本与最新版本，带「检查更新」与二次确认的「升级」——在 profile 目录内 pin 到新版本，完成后提示重启 dsh。
- **运行参数**：12 个热生效键，每个带一句解释。
- **身份与接入**：`mode`、`domain`、`stateScope`、`operators`、`appIdRef`、`appSecretRef`，写入 profile 配置并重连机器人（标「会重连机器人」）。`baseUrl` 只能通过 patch config 或环境变量 `DSH_FEISHU_BASE_URL` 设置，设置页不提供。
- **应用凭据**：写入凭据服务，不落配置文件。明文 `appId` / `appSecret` 仅保留给本地测试与配置参考。

页面跟随宿主明暗模式（`body[data-ds-dark-theme]`），使用自带配色。只有 `navbarEntry: hide` 才隐藏侧栏入口。

## 命令

| 命令 | 说明 |
| --- | --- |
| `/resume` | 交互式会话选择卡（下拉+进入；也可回复 `/resume N`），按最近更新排序；列表 5 分钟有效 |
| `/new` | 开全新会话并接入（继承工作目录、模型和推理档位） |
| `/stop` | 停止当前 turn（排队消息保留） |
| `/btw <问题>` | 主线运行中顺带一问：一次无工具的模型调用（带最近对话快照），答案流式打进独立卡片。不进会话记录；主线空闲时拒绝；`--model provider/model` 临时换模型；空参 `/btw` 重发上一条问答 |
| `/status` | 绑定与运行状态（含 ask 弹卡开关、已屏蔽会话、orchestrator 角色行） |
| `/mute` | 屏蔽当前绑定会话：其后续 ask/审批卡不再弹到手机（插件放弃处理，其他界面照常接管）；按会话持久保存，`/unmute` 解除 |
| `/unmute` | 解除当前会话的屏蔽 |
| `/sub N` | 查看第 N 个子代理近况 |
| `/model` | 交互式模型选择（provider → model）。bot 建的会话实时切换，否则存为手机默认（`/new` 生效） |
| `/think` | 交互式思考档位选择（当前模型支持的档位 + provider 默认）。bot 建的会话实时切换，否则存为手机默认 |
| `/permission` | 交互式权限 preset 选择；选中后以 `/permission <name>` 走 dsh 命令注册表执行 |
| `/select-skill` | 交互式技能选择（当前工作区用户可调用技能）；激活走 dsh 原生 `/name` 技能手势 |
| `/profile-switch` | 交互式模型 profile 切换（读 `$DSH_HOME/model-profiles.json`）；应用该 profile 的 provider/model/effort（agent frontmatter 更新仍在电脑端） |
| `/feishu-plugin think on\|off` | 开关活动区思考尾行（默认开） |
| `/feishu-plugin ask on\|off` | 开关提问/审批弹卡（默认开）：`off` 完全静默——所有会话的 ask 与审批卡都不再弹到手机；`on` 恢复 |
| `/feishu-onboard` | 桌面端命令：扫码创建或绑定飞书应用、写入凭证与管理员、热激活。手机端运行只返回去电脑端的指引 |
| `/help` | 显示命令清单 |
| `/settings` `/preset` `/theme` `/reload` `/hotkeys` `/model-sync` `/export` `/agents` `/subagents` `/profile-cfg` `/login` `/logout` `/skills` | 由桌面端 dsh-tui-pi 插件提供——手机端拒绝并引导去电脑端（有手机侧替代的附提示，如 `/skills` → `/select-skill`） |
| `/goal` `/dcp` | dsh 运行时存在但暂未适配——拒绝并引导去电脑端 |
| `/session` | 镜像为 `/status` |
| 任何图片消息 | 下载后以图像块注入当前会话（私聊直接生效；群聊仅在该群是当前活跃派活面时）。模型路由需支持图像输入 |
| 任何文件消息 | 下载（飞书上限 100 MB，超出失败并给出重试提示）后以文件块注入会话（agent 可读）；文件夹不可下载，会收到提示 |
| 向 agent 要文件/图片 | agent 用 `feishu_send_file` 发回：图片 ≤10 MB 走图片消息，>10 MB 走文件卡片，总上限 30 MB——需开通 `im:resource` 权限并发布版本 |
| 其它任何文本 | 作为 prompt 注入当前会话（运行中则 steer 进当前 turn） |

群聊用法：把机器人拉进飞书群后 @它，命令同样先 @ 再发。只有白名单成员能触发机器人。绑定仍是全局唯一的一个会话，卡片跟随最近派活的聊天。

## 屏蔽与静默

1. **单卡屏蔽**：每张 ask 卡尾部有「🔕 屏蔽此会话」按钮——该会话后续 ask/审批卡不再弹到手机，当前这张卡仍可正常作答（灰色提示态，表单原样保留）。审批卡受限没有按钮，改在描述里提示 `/mute`。
2. **会话屏蔽**：`/mute` 屏蔽当前绑定会话（按会话记住、重启后仍生效），`/unmute` 解除；`/status` 列出已屏蔽会话。
3. **全局静默**：`/feishu-plugin ask off` 静默所有会话的 ask/审批卡；`on` 恢复。

屏蔽与静默都不吞消息：插件放弃处理，其他插件/界面照常处理。

## dsh-orchestrator 循环适配

- **角色徽标**：过程卡状态行尾部 `· 🧠 Planner`、`· 🔧 Executor`、`· 🔁 Review N/10`。
- **plan todos 优先**：Executor 阶段折叠 Todo 面板优先渲染 planner 计划里的编号步骤（`## Steps` / `## 执行步骤`）；执行者的实时 todo/write 快照到达后以快照为准。
- **`/status` 角色行**：如 `🧠 orchestrator：Planner（handoff）`；复核阶段显示 `复核 Round N/10`。
- **中途接管回填**：`/resume` 进入循环进行中的会话、或重启后自动重新绑定，会从会话日志回填角色状态。

已知折中：turn 切换瞬间 todos 可能短暂全未勾选；`Review N/10` 分母按循环默认上限 10 渲染。

## 内置技能

插件随包内置 `dsh-feishu-config`：让 agent 配飞书机器人时自动加载该指南。它核查前置条件、用 `ask_user_question` 收集 operators 白名单与 `backgroundPush` 档位、代写 `config:` 段并引导手机端配对，还覆盖 config 全键表、`DSH_FEISHU_*` 环境变量与运行态/配置的区别。

## 推荐加装 ask-router

```bash
npm install -g @aiwayds/dsh-ask-router
```

bundles 里加 `@aiwayds/dsh-ask-router`，放在 dsh-base 之后、所有 UI 之前。装了它手机问询卡与桌面 TUI 面板双端同弹、先答先得。**web profile 请勿安装 ask-router**（上游 apiproxy 不容忍重复注册）。

## 卸载

```sh
dsh plugin --profile <name> remove @aiwayds/dsh-feishu
```

宿主会移除 `dsh.profile.bundles` 条目与 patch 层。以下内容有意保留：

- dsh 主目录 `dsh-feishu-state.json`（绑定会话 id、picker 样式、手机端偏好、`pairedOperators`）；删掉该文件即重置配对（含管理员）。首次 0.1.7 启动会自动吸收改名前的 `settings.yaml.imported`（或 `settings.yaml`）的 `dsh-feishu:` 段，读不出的遗留值会跳过并记日志。
- 会话目录里的修复产物：`*.corrupt-bak*`（修复前副本）与 `*.repaired.*`。
- `/tmp/dsh-feishu-bot.lock` 在 SIGKILL 后可能残留；下次启动的 stale-pid 检查自动接管。

插件卸载会结算手机端进行中的交互：未回答的卡片补丁到终态，宿主侧等待方快速失败。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 日志出现 `pairing mode` | 属预期：已配凭证但白名单为空——首个私聊者点确认卡即成为管理员。想跳过配对就预配 `operators` |
| 其他人用不了机器人 | 没有覆盖到他们的已发布版本：到「版本管理与发布」创建版本并发布，并把对方加进可用范围 |
| `no Lark credentials` | 凭证没配；改后需重启 |
| `startup failed` | App ID/Secret 错误、网络不通，或应用未发布版本 |
| 私聊不回 | open_id 不在白名单（非白名单静默忽略） |
| 问询卡点了没反应 | 未订阅 `card.action.trigger` |
| `/resume N` 报过期 | 列表 5 分钟有效，重发 `/resume` |

## 开发

```bash
npm run check        # tsc --noEmit
npm test             # 构建 + node --test（600+ 纯逻辑单测）
npm run check:panel  # 本地（非 CI）：用 Playwright 检查浅/深主题对比度与字体度量
```

## 边界

- dsh 0.1.6 兼容性（上游 B-21）：恢复 dsh 0.1.5-rc.2 时代保存、subagent 完成通知带 reasoning 内容的会话时，首个模型请求会序列化失败（宿主数据问题）。改用 `/new`。
- 单写者保证（dsh 0.1.5 起由宿主写租约保障）：另一进程正驱动的会话冷恢复被拒并降级为只读旁观（最终回复延迟同步；排队消息在对端释放后自动接管）。
- 群聊以 @提及为门控，且共享 bot 全局唯一绑定；群图片仅在该群是当前活跃派活面时接收。
- 审批卡走宿主 `approval/request` 瀑布，沿用选择器 10 分钟 TTL；过期或投递失败的审批 fail-closed 返回 `unavailable`。
- 附着后不回放历史；turn 进行中附着时计数从附着时刻起算。
- 群内仅白名单成员能触发 bot，其余成员完全隐身。

---

本项目基于 [Apache 2.0-NC 许可证](../LICENSE) 发布（标识：LicenseRef-Apache-2.0-NC；NC 指 No Claude，不是 Non-Commercial）。该许可证为 source-available 许可，不是 OSI 认可的开源许可证。许可证文本取自 [try-works/apachenc](https://github.com/try-works/apachenc)，仅删去了其中可选的自动化代理提示段。Copyright 2026 fan56。
