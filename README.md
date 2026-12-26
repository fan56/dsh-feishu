<div align="center">
  <img src="icon.svg" width="72" height="72" alt="dsh-feishu icon">

  # dsh-feishu

  **Drive an existing [dsh](https://github.com/deepseek-ai/deepseek-harness) session from Feishu/Lark on your phone — dispatch work, watch progress, answer questions, get the results.**

  [![npm version](https://img.shields.io/npm/v/@aiwayds/dsh-feishu.svg?label=npm)](https://www.npmjs.com/package/@aiwayds/dsh-feishu)
  [![requires dsh](https://img.shields.io/badge/dsh-%3E%3D0.2.0--rc.2-2A7BFF.svg)](https://github.com/deepseek-ai/deepseek-harness)

  [English](README.md) | [简体中文](README.zh.md)
</div>

<div align="center">
  <h3>Found it useful? <a href="https://github.com/fan56/dsh-feishu/stargazers">Give it a Star on GitHub</a><br>Follow the author on <a href="https://xhslink.cn/o/Qf1iWPJZiM">Xiaohongshu</a></h3>
</div>

## Highlights

- **Outbound-only WebSocket.** No open ports, no tunnels, no public callback URL.
- **One-command onboarding.** `/feishu-onboard` on the desktop walks you through creating the Feishu app by scanning a QR code, writes the credentials and operators for you, and hot-activates the bot — no dsh restart.
- **Live process cards.** A card opens when a turn starts and refreshes in place every 5 seconds: a status line, one folded panel per settled reply, the newest reply expanded so the conclusion reads without a tap, and live thinking/tool activity pinned at the bottom. A separate final-answer card carries the reply verbatim when the turn ends.
- **Answer from your phone.** `ask_user_question` and sandbox-approval prompts arrive as interactive cards — dropdown, multi-select, text input, ✅ allow once / ❌ reject. Pair with [ask-router](https://www.npmjs.com/package/@aiwayds/dsh-ask-router) and desktop and phone prompt at once; first answer wins.
- **Steer, don't wait.** Messages sent mid-turn join the running turn (steer). `/stop` aborts anytime; with `roundButtons: on` the live card carries a one-tap ⛔ Stop button.
- **Interactive pickers.** `/resume` (pick a session), `/model`, `/think`, `/permission`, `/select-skill` and `/profile-switch` render as one-tap cards; `/new` starts a fresh session inheriting the working directory, model and reasoning effort.
- **Group chats.** Pull the bot into a Feishu group and @-mention it to dispatch work or run commands — allowlisted members only; everyone else is invisible.
- **Images and files both ways.** Send a picture or a file in DM and it is injected into the session as an image/file block. Ask the agent for a file and `feishu_send_file` delivers it back (images ≤10 MB inline, everything ≤30 MB; needs the `im:resource` scope).
- **Background push** (`backgroundPush: cron` / `all`). Completion cards for sessions the phone is not bound to; off by default.
- **Quiet when you want.** Per-session `/mute`, a 🔕 button on every ask card, and `/feishu-plugin ask off` for global silence — the plugin steps aside, other surfaces keep handling the prompt, nothing is swallowed.
- **dsh-orchestrator aware.** Role badges (🧠 Planner / 🔧 Executor / 🔁 Review N/10) on the process card, plan steps in the todo panel, a role line in `/status`.
- **Self-serve pairing.** With credentials but an empty allowlist, the first person to DM the bot gets an admin-pairing card and claims admin with one tap.
- **By-the-way questions.** `/btw <question>` fires a side question alongside the running task and streams the answer into its own card.

## Demo

**`/new` starts a fresh session; dispatch work right from the phone:**

https://github.com/user-attachments/assets/177e8839-523b-487e-b3d1-6d725cd8aba5

**`/resume` interactive session picker + answering an ask-user card:**

https://github.com/user-attachments/assets/c0d7092f-deda-4443-b75a-2bc93bd30d86

## Install

Requires **dsh >= 0.2.0-rc.2** — this plugin targets the dsh RC/stable line only (CI and releases resolve the newest of the `latest`/`next` dist-tags at runtime). **The alpha line is no longer supported.** Pick your build and copy one command.

**Web**

```bash
dsh plugin --profile web add @aiwayds/dsh-feishu
```

**Desktop**

```bash
dsh plugin --profile desktop add @aiwayds/dsh-feishu
```

Restart dsh after installing, then start it with `dsh --profile <your-profile>`. The log line `dsh-feishu: armed (1 operator(s), feishu)` means success.

## Turn it on

| Where | What to do |
|---|---|
| New app (recommended) | Run `/feishu-onboard` in the desktop TUI or web UI, pick **scan to create** — credentials and operators are written for you and the bot hot-activates |
| Existing app | Run `/feishu-onboard` and pick **existing app**, or write `DSH_FEISHU_APP_ID` / `DSH_FEISHU_APP_SECRET` into `~/.dsh/.credentials.yaml` and your open_id into `operators` in `~/.dsh/cordis.patch.yml` |
| Empty allowlist | The bot stays online in pairing mode: the first person to DM it gets an admin-pairing card and claims admin with one tap |
| Phone | DM the bot `/help` for the command list, `/resume` to pick a session, then send text to dispatch work |

## More details

- **Configuration, env vars, full command table, settings page, troubleshooting and boundaries** — [English](docs/configuration.md) · [简体中文](docs/configuration.zh-CN.md)
- **Settings page** — the plugin adds a standalone 「飞书机器人」 / "Feishu Bot" page to the left navigation bar with four tabs: Status, Tunables, Identity and access, App credentials.
- **Bundled skill** — `dsh-feishu-config` loads automatically when you ask the agent to set up or configure the bot.

<div align="center">
  <h3>Found it useful? <a href="https://github.com/fan56/dsh-feishu/stargazers">Give it a Star on GitHub</a><br>Follow the author on <a href="https://xhslink.cn/o/Qf1iWPJZiM">Xiaohongshu</a></h3>
</div>

---

Licensed under the [Apache 2.0-NC License](./LICENSE) (identifier: LicenseRef-Apache-2.0-NC; NC = No Claude, not Non-Commercial). Source-available, not OSI-approved open source. The license text comes from [try-works/apachenc](https://github.com/try-works/apachenc) with its optional automated-agent notice removed. Copyright 2026 fan56.
