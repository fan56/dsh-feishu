### Found it useful? [Give it a Star on GitHub](https://github.com/fan56/dsh-feishu/stargazers) · Follow the author on [Xiaohongshu](https://xhslink.cn/o/Qf1iWPJZiM)

![Example feature preview](preview.svg)

Drive an existing dsh session from Feishu/Lark on your phone — dispatch work, watch progress, answer questions, get the results.

## Highlights

- **Outbound-only WebSocket.** No open ports, no tunnels, no public callback URL.
- **One-command onboarding.** `/feishu-onboard` creates the Feishu app by scanning a QR code, writes credentials and operators, and hot-activates the bot without restarting dsh.
- **Live process cards.** Refreshed in place every 5 seconds: status line, one folded panel per settled reply (newest expanded), live thinking and tool activity at the bottom; a separate final-answer card carries the reply when the turn ends.
- **Answer from your phone.** Ask-user and sandbox-approval prompts arrive as interactive cards (dropdown, multi-select, text, allow once / reject). With ask-router, desktop and phone prompt at once — first answer wins.
- **Steer, don't wait.** Mid-turn messages join the running turn; `/stop` aborts anytime; `roundButtons: on` adds a one-tap Stop button to the live card.
- **Interactive pickers.** `/resume`, `/model`, `/think`, `/permission`, `/select-skill` and `/profile-switch` render as one-tap cards; `/new` starts a fresh session inheriting cwd, model and effort.
- **Group chats, images, files.** @-mention in a group to dispatch; send images or files in DM; ask the agent for a file and `feishu_send_file` sends it back (images ≤10 MB inline, ≤30 MB total; needs the `im:resource` scope).
- **Background push and quiet controls.** `backgroundPush: cron` / `all` for unbound sessions (off by default); per-session `/mute`, a mute button on ask cards, and `/feishu-plugin ask off` for global silence — the plugin steps aside and never swallows a prompt.

## Demo

The two demo recordings live on GitHub:

- [`/new` starts a fresh session and dispatches work from the phone](https://github.com/user-attachments/assets/177e8839-523b-487e-b3d1-6d725cd8aba5)
- [`/resume` interactive session picker and answering an ask-user card](https://github.com/user-attachments/assets/c0d7092f-deda-4443-b75a-2bc93bd30d86)

## Install

Requires dsh >= 0.2.0-rc.2. Pick your build and copy one command.

Web:

```bash
dsh plugin --profile web add @aiwayds/dsh-feishu
```

Desktop:

```bash
dsh plugin --profile desktop add @aiwayds/dsh-feishu
```

Restart dsh after installing. The log line `dsh-feishu: armed (1 operator(s), feishu)` means success.

## Turn it on

| Where | What to do |
|---|---|
| New app (recommended) | Run `/feishu-onboard` in the desktop TUI or web UI and pick scan-to-create; credentials and operators are written for you and the bot hot-activates |
| Existing app | Run `/feishu-onboard` and pick existing app, or set `DSH_FEISHU_APP_ID` / `DSH_FEISHU_APP_SECRET` in `~/.dsh/.credentials.yaml` and add your open_id to `operators` in `~/.dsh/cordis.patch.yml` |
| Empty allowlist | The bot runs in pairing mode: the first person to DM it gets an admin-pairing card and claims admin with one tap |
| Phone | DM the bot `/help` for commands, `/resume` to pick a session, then send text to dispatch work |

The settings page (left navigation bar, 「飞书机器人」 / "Feishu Bot") has four tabs: Status, Tunables, Identity and access, App credentials.
