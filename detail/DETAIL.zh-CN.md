### 觉得有用？[去 GitHub 点个 Star](https://github.com/fan56/dsh-feishu/stargazers) · 关注作者[小红书主页](https://xhslink.cn/o/Qf1iWPJZiM)

![功能预览](preview.zh.svg)

用飞书/Lark 在手机上驾驶既有的 dsh 会话——派活、看进度、答问询、收结果。

## 亮点

- **纯出站 WebSocket**：不开端口、不要内网穿透、不需要公网回调地址。
- **一条命令完成接入**：`/feishu-onboard` 扫码创建飞书应用，自动写入凭证与管理员，插件热激活、免重启 dsh。
- **累积过程卡**：每 5 秒原地刷新：状态行、每条落定回复一个折叠面板（最新一条展开）、thinking 与工具活动固定在底部；turn 结束另发一张 final answer 卡。
- **手机上答题**：问询与沙箱审批提示变成交互卡（下拉、多选、文本、允许一次 / 拒绝）。配 ask-router 可与桌面双端同弹、先答先得。
- **转向不等待**：turn 进行中发的消息并入当前 turn；`/stop` 随时中止；`roundButtons: on` 给过程卡加一键停止按钮。
- **交互式选择卡**：`/resume`、`/model`、`/think`、`/permission`、`/select-skill`、`/profile-switch` 都是一键点选卡；`/new` 开新会话并继承工作目录、模型和推理档位。
- **群聊、图片、文件**：群里 @它 派活；私聊发图或发文件进会话；向 agent 要文件时 `feishu_send_file` 发回（图片 ≤10 MB 走图片消息，总上限 30 MB；需开通 `im:resource` 权限）。
- **后台推送与安静开关**：`backgroundPush: cron` / `all` 给未绑定会话发完成卡（默认关闭）；`/mute`、ask 卡上的屏蔽按钮、`/feishu-plugin ask off` 全局静默——插件放弃处理，绝不吞消息。

## 演示

两段演示视频在 GitHub 上：

- [`/new` 开新会话，手机直接派活](https://github.com/user-attachments/assets/177e8839-523b-487e-b3d1-6d725cd8aba5)
- [`/resume` 交互式选会话 + 问询卡答题](https://github.com/user-attachments/assets/c0d7092f-deda-4443-b75a-2bc93bd30d86)

## 安装

要求 dsh >= 0.2.0-rc.2。按你的版本复制一条命令。

Web：

```bash
dsh plugin --profile web add @aiwayds/dsh-feishu
```

Desktop：

```bash
dsh plugin --profile desktop add @aiwayds/dsh-feishu
```

装完重启 dsh。日志出现 `dsh-feishu: armed (1 operator(s), feishu)` 即成功。

## 开启

| 场景 | 做什么 |
|---|---|
| 新建应用（推荐） | 在桌面 TUI 或 Web UI 运行 `/feishu-onboard`，选扫码创建；凭证与管理员自动写好，插件热激活 |
| 已有应用 | 运行 `/feishu-onboard` 选已有应用；或把 `DSH_FEISHU_APP_ID` / `DSH_FEISHU_APP_SECRET` 写进 `~/.dsh/.credentials.yaml`，open_id 写进 `~/.dsh/cordis.patch.yml` 的 `operators` |
| 白名单为空 | 机器人进入配对模式：第一个私聊者收到管理员配对卡，点一下即成为管理员 |
| 手机使用 | 私聊机器人 `/help` 看命令，`/resume` 选会话，发文本即派活 |

配置页（左侧导航栏「飞书机器人」）有四个标签页：状态、运行参数、身份与接入、应用凭据。
