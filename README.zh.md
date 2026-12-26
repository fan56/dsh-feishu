<div align="center">
  <img src="icon.svg" width="72" height="72" alt="dsh-feishu 图标">

  # dsh-feishu

  **用飞书/Lark 在手机上驾驶既有的 [dsh](https://github.com/deepseek-ai/deepseek-harness) 会话——派活、看进度、答问询、收结果。**

  [![npm version](https://img.shields.io/npm/v/@aiwayds/dsh-feishu.svg?label=npm)](https://www.npmjs.com/package/@aiwayds/dsh-feishu)
  [![requires dsh](https://img.shields.io/badge/dsh-%3E%3D0.2.0--rc.2-2A7BFF.svg)](https://github.com/deepseek-ai/deepseek-harness)

  [English](README.md) | 简体中文
</div>

<div align="center">
  <h3>觉得有用？<a href="https://github.com/fan56/dsh-feishu/stargazers">去 GitHub 点个 Star</a><br>关注作者<a href="https://xhslink.cn/o/Qf1iWPJZiM">小红书主页</a></h3>
</div>

## 亮点

- **纯出站 WebSocket**：不开端口、不要内网穿透、不需要公网回调地址。
- **一条命令完成接入**：桌面端 `/feishu-onboard` 扫码创建飞书应用，自动写入凭证与管理员，插件在同一进程内热激活——免重启 dsh。
- **累积过程卡**：turn 开始时开一张卡，每 5 秒原地刷新——状态行在最上，每条落定回复一个面板（默认收起，**最新一条默认展开**，不点也能看结论），🤔 thinking / 🔧 工具活动固定在底部。turn 结束另发一张 final answer 卡承载末轮回复原文。
- **手机上答题**：`ask_user_question` 与沙箱审批提示变成交互卡——下拉、多选、文本输入、✅ 允许一次 / ❌ 拒绝。配 [ask-router](https://www.npmjs.com/package/@aiwayds/dsh-ask-router) 可与桌面端双端同弹、先答先得。
- **转向不等待**：turn 进行中发的消息默认 steer 进当前 turn；`/stop` 随时中止；`roundButtons: on` 时过程卡带一键 ⛔ 停止按钮。
- **交互式选择卡**：`/resume`（选会话）、`/model`、`/think`、`/permission`、`/select-skill`、`/profile-switch` 在手机上都是一键点选卡；`/new` 开新会话并继承工作目录、模型和推理档位。
- **群聊派活**：把机器人拉进飞书群，@它 即可派活或执行命令——仅白名单成员可触发，其余人完全隐身。
- **图片与文件双向通行**：私聊发图或发文件会注入会话；向 agent 要文件时 `feishu_send_file` 把文件发回聊天（图片 ≤10 MB 走图片消息，总上限 30 MB；需开通 `im:resource` 权限）。
- **后台完成推送**（`backgroundPush: cron` / `all`）：给手机未绑定的会话发完成卡，默认关闭。
- **不想答题时**：`/mute` 按会话屏蔽、每张 ask 卡带 🔕 按钮、`/feishu-plugin ask off` 全局静默——插件只是放弃处理，其他界面照常接管，不吞消息。
- **适配 dsh-orchestrator 循环**：过程卡状态行带角色徽标（🧠 Planner / 🔧 Executor / 🔁 Review N/10），todo 面板优先渲染 plan 步骤，`/status` 显示角色行。
- **自助配对**：有凭证但白名单为空时，第一个私聊者点一下确认卡即成为管理员。
- **顺带一问**：`/btw <问题>` 在主线运行中旁路提问，答案流式打进独立卡片。

## 演示

**`/new` 开新会话，手机直接派活：**

https://github.com/user-attachments/assets/177e8839-523b-487e-b3d1-6d725cd8aba5

**`/resume` 交互式选会话 + 问询卡答题：**

https://github.com/user-attachments/assets/c0d7092f-deda-4443-b75a-2bc93bd30d86

## 安装

要求 **dsh >= 0.2.0-rc.2** — 本插件只跟随 dsh RC/stable 线（CI 与发版在运行时解析 latest/next 中更新的 dist-tag）。**不再支持 alpha 线。** 按你的版本复制一条命令。

**Web**

```bash
dsh plugin --profile web add @aiwayds/dsh-feishu
```

**Desktop**

```bash
dsh plugin --profile desktop add @aiwayds/dsh-feishu
```

装完重启 dsh，用 `dsh --profile <你的 profile>` 启动。日志出现 `dsh-feishu: armed (1 operator(s), feishu)` 即成功。

## 开启

| 场景 | 做什么 |
|---|---|
| 新建应用（推荐） | 在桌面 TUI 或 Web UI 运行 `/feishu-onboard`，选**扫码创建**——凭证与管理员自动写好，插件热激活 |
| 已有应用 | 运行 `/feishu-onboard` 选**已有应用**；或手动把 `DSH_FEISHU_APP_ID` / `DSH_FEISHU_APP_SECRET` 写进 `~/.dsh/.credentials.yaml`，把 open_id 写进 `~/.dsh/cordis.patch.yml` 的 `operators` |
| 白名单为空 | 机器人保持在线进入配对模式：第一个私聊者收到管理员配对卡，点一下即成为管理员 |
| 手机使用 | 私聊机器人发 `/help` 看命令清单，`/resume` 选会话，发文本即派活 |

## 更多细节

- **配置参考、环境变量、命令全表、配置页、故障排查与边界**——[简体中文](docs/configuration.zh-CN.md) · [English](docs/configuration.md)
- **配置页**——插件在左侧导航栏注册独立页面「飞书机器人」，四个标签页：状态、运行参数、身份与接入、应用凭据。
- **内置技能**——让 agent 配置飞书机器人时，`dsh-feishu-config` 指南自动加载。

<div align="center">
  <h3>觉得有用？<a href="https://github.com/fan56/dsh-feishu/stargazers">去 GitHub 点个 Star</a><br>关注作者<a href="https://xhslink.cn/o/Qf1iWPJZiM">小红书主页</a></h3>
</div>

---

本项目基于 [Apache 2.0-NC 许可证](./LICENSE) 发布（标识：LicenseRef-Apache-2.0-NC；NC 指 No Claude，不是 Non-Commercial）。该许可证为 source-available 许可，不是 OSI 认可的开源许可证。许可证文本取自 [try-works/apachenc](https://github.com/try-works/apachenc)，仅删去了其中可选的自动化代理提示段。Copyright 2026 fan56。
