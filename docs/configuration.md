# Configuration and reference

Technical reference for dsh-feishu: every config key, environment variable, command, the settings page, mute semantics, troubleshooting and known boundaries. Facts match the remote `main` branch (verified 2026-12-21).

## Configuration (`config:` block)

The patch-file `config:` block is validated against the schema in `src/config.ts`. Keys marked **hot** are volatile: changes apply without restarting dsh and appear on the settings page Tunables tab.

| Key | Default | Hot | Description |
| --- | --- | --- | --- |
| `mode` | `"on"` | no | `"off"` disables the plugin entirely |
| `domain` | `"feishu"` | no | `"feishu"` (CN) or `"lark"` (international) |
| `operators` | `[]` | no | open_id allowlist. Effective list = this ∪ `pairedOperators` in the dsh-home `dsh-feishu-state.json` ∪ `DSH_FEISHU_OPERATORS` (comma-separated). An empty list boots the bot in pairing mode |
| `appId` | `""` | no | Plaintext app id — local tests / config reference only; prefer `appIdRef` or `DSH_FEISHU_APP_ID` |
| `appSecret` | `""` | no | Plaintext app secret — escape hatch for local tests only; prefer `appSecretRef` or `DSH_FEISHU_APP_SECRET` |
| `appIdRef` | `"DSH_FEISHU_APP_ID"` | no | Credentials-service ref name for the app id |
| `appSecretRef` | `"DSH_FEISHU_APP_SECRET"` | no | Credentials-service ref name for the app secret |
| `baseUrl` | unset (official domain) | no | OpenAPI base URL override for offline/e2e injection (issue #19), e.g. `http://127.0.0.1:8787`. Also redirects WS endpoint discovery (`<baseUrl>/callback/ws/endpoint`); a pure-HTTP stub needs `wsFactory` or will reconnect forever, and proxies must forward that path. Unset in production changes nothing. Env fallback (config wins): `DSH_FEISHU_BASE_URL` |
| `statusIntervalMs` | `5000` | yes | Process-card refresh beat (pseudo-streaming), range [5000, 600000] |
| `bodySegmentChars` | `3500` | yes | Fallback segmentation threshold, used only when a card send fails and the reply is re-sent as body cards; values outside [500, 30000] error the plugin off |
| `resumeListStyle` | `"auto"` | yes | `/resume` list renderer: `auto` tries the native table card then falls back to a markdown list; `table` / `list` force one |
| `btwContextMessages` | `6` | yes | Recent-conversation snapshot size carried into a `/btw` side call, range [0, 50]; `0` = no snapshot |
| `backgroundPush` | `"off"` | yes | Completion push for sessions the phone is not bound to, into the last active chat: `off` / `cron` (turns with a cron delivery or subagent-settled notice) / `all` (every finished turn). Env: `DSH_FEISHU_BACKGROUND_PUSH` |
| `roundButtons` | `"off"` | yes | `on` adds a ⛔ Stop button to the live process card; the frozen end-of-turn card never carries buttons; `off` keeps the live card button-free — stop via `/stop` (with its own confirmation). Env: `DSH_FEISHU_ROUND_BUTTONS` |
| `toolDetail` | `"off"` | yes | Tool-argument digest on the activity line: `off` name only; `brief` folds the raw arguments JSON to one clipped line (80 chars); `full` keeps the multi-line shape clipped at 600 chars. Env: `DSH_FEISHU_TOOL_DETAIL` |
| `askRace` | `true` | yes | Race the Feishu ask/approval card against the downstream (GUI) surface for bound sessions: first answer wins, the loser's card is withdrawn; `false` restores the legacy tail-registered, claim-and-consume behaviour. Env: `DSH_FEISHU_ASK_RACE` |
| `askRouterTakeover` | `false` | yes | Escape hatch for an unpatched `dsh-ask-router`: when an `askSurfaces` service is present and `askRace` is on, `true` skips `router.register` and races on the standalone waterfall instead so the two never stack a second card. Env: `DSH_FEISHU_ASK_ROUTER_TAKEOVER` |
| `foreignAskAnswer` | `"off"` | yes | `on` lets the phone answer asks from sessions it is NOT bound to — the card is labelled 「未绑定 · …」 and the answer is returned through the waterfall. Env: `DSH_FEISHU_FOREIGN_ASK_ANSWER` |
| `askTimeoutMs` | `0` | yes | Send ONE reminder card after an ask has gone unanswered for this many ms, range [0, 3600000]; answering or dismissing cancels the timer; `0` disables the watchdog. Env: `DSH_FEISHU_ASK_TIMEOUT_MS` |
| `navbarEntry` | `"show"` | yes | Sidebar settings-entry visibility: `show` always shows it, `hide` always hides it, `auto` behaves like `show` |
| `stateScope` | `"shared"` | no | State-file scope: `shared` keeps the single `~/.dsh/dsh-feishu-state.json`; `isolated` uses one state file per dsh profile. Decided at startup |

Twelve keys are hot: `statusIntervalMs`, `bodySegmentChars`, `resumeListStyle`, `btwContextMessages`, `backgroundPush`, `roundButtons`, `toolDetail`, `askRace`, `askRouterTakeover`, `foreignAskAnswer`, `askTimeoutMs`, `navbarEntry`.

Credential resolution order: plaintext in patch > `DSH_FEISHU_APP_ID` / `DSH_FEISHU_APP_SECRET` env vars > the credentials service.

Environment overrides (config wins): `DSH_FEISHU_APP_ID`, `DSH_FEISHU_APP_SECRET`, `DSH_FEISHU_OPERATORS`, `DSH_FEISHU_BASE_URL`, `DSH_FEISHU_BACKGROUND_PUSH`, `DSH_FEISHU_ROUND_BUTTONS`, `DSH_FEISHU_TOOL_DETAIL`, `DSH_FEISHU_ASK_RACE`, `DSH_FEISHU_ASK_ROUTER_TAKEOVER`, `DSH_FEISHU_FOREIGN_ASK_ANSWER`, `DSH_FEISHU_ASK_TIMEOUT_MS`.

## Settings page (desktop and web)

The plugin registers a standalone page in the left navigation bar as 「飞书机器人」 / "Feishu Bot". The Plugins-page row entry stays and renders the same page. Four tabs:

- **Status**: four metric cards (long connection, `armed`, `configured`, bound session), then connection, runtime, version, actions, operators and app-credential cards. One "last updated + refresh" control, no polling. The version card shows current and latest version with 「检查更新」 and a two-click 「升级」 that pins the newer version inside the profile directory and asks for a restart.
- **Tunables**: the 12 hot-applied keys, each with a one-line explanation.
- **Identity and access**: `mode`, `domain`, `stateScope`, `operators`, `appIdRef`, `appSecretRef`, written to the profile config; reconnects the bot (badged 「会重连机器人」). `baseUrl` is not shown on the settings page — set it through the patch config or `DSH_FEISHU_BASE_URL` only.
- **App credentials**: written to the credential service, never a config file. Plaintext `appId` / `appSecret` remain for local tests and config reference only.

The page follows the host's light/dark mode (`body[data-ds-dark-theme]`) with its own palette. The sidebar entry is hidden only by `navbarEntry: hide`.

## Commands

| Command | What it does |
| --- | --- |
| `/resume` | Interactive session picker card (dropdown + enter; or reply `/resume N`), sorted by last update; the list lives 5 minutes |
| `/new` | Start a brand-new session and bind to it (inherits working directory, model and reasoning effort) |
| `/stop` | Abort the running turn (queued messages survive) |
| `/btw <question>` | By-the-way side question while the main task runs: one tool-less model call over a recent-conversation snapshot, streamed into its own card. Not kept in the session; idle main line refuses; `--model provider/model` overrides the route; bare `/btw` re-sends the last exchange |
| `/status` | Binding and run status (includes ask-card switch, muted sessions, orchestrator role line) |
| `/mute` | Mute the bound session: its future ask/approval cards stop popping on the phone (the plugin steps aside — other surfaces keep handling them). Per-session and persisted; `/unmute` reverses it |
| `/unmute` | Unmute the current session |
| `/sub N` | Inspect the Nth subagent |
| `/model` | Interactive model picker (provider → model). Live-switches bot-created sessions, otherwise saved as the phone default for `/new` |
| `/think` | Interactive reasoning-effort picker for the current model (adapter-provided efforts + provider default). Live-switches bot-created sessions, otherwise saved as the phone default |
| `/permission` | Interactive permission-preset picker; the pick is replayed as `/permission <name>` through the dsh command registry |
| `/select-skill` | Interactive skill picker (user-invocable skills of the bound workspace); activation rides dsh's native `/name` skill gesture |
| `/profile-switch` | Interactive model-profile switcher over `$DSH_HOME/model-profiles.json`; applies the profile's provider/model/effort (agent frontmatter updates stay desktop-only) |
| `/feishu-plugin think on\|off` | Toggle the reasoning tail in the activity section (default on) |
| `/feishu-plugin ask on\|off` | Toggle ask/approval cards (default on): `off` is full silence — no ask or approval card pops for any session; `on` restores cards |
| `/feishu-onboard` | Desktop command: scan-to-create or bind a Feishu app, write credentials and operators, hot-activate. From the phone it replies with a pointer back to the desktop |
| `/help` | Print the command list |
| `/settings` `/preset` `/theme` `/reload` `/hotkeys` `/model-sync` `/export` `/agents` `/subagents` `/profile-cfg` `/login` `/logout` `/skills` | Provided by the desktop dsh-tui-pi plugin — the phone refuses them with a desktop pointer (and a phone-side stand-in hint where one exists, e.g. `/skills` → `/select-skill`) |
| `/goal` `/dcp` | Exist in the dsh runtime but not yet adapted — refused with a desktop pointer |
| `/session` | Mirrored to `/status` |
| Any image message | Downloaded and injected into the bound session as an image block (DM directly; group only while that group is the active dispatch surface). Requires the model route to accept image input |
| Any file message | Downloaded (Feishu cap 100 MB — bigger fails with a friendly retry hint) and injected as a file block the agent can read; folders are declined with a hint |
| Ask the agent for a file/picture | The agent sends it back with `feishu_send_file`: images ≤10 MB as image messages, larger images as file cards, ≤30 MB total — requires the `im:resource` scope and a published version |
| Any other text | Injected as a prompt into the bound session (steered into the running turn when one is live) |

Group usage: add the bot to a Feishu group and @-mention it — commands work the same way after a mention. Only allowlisted members trigger the bot. The binding stays the bot's single global one; cards go to the chat that dispatched last.

## Mute and silence

1. **Per-card mute**: every ask card carries a 🔕 屏蔽此会话 button — that session's future ask/approval cards stop popping while the card in front of you stays answerable (grey notice, form intact). Approval cards cannot carry the button; their description shows a `/mute` hint instead.
2. **Per-session mute**: `/mute` mutes the bound session (persisted across restarts), `/unmute` reverses it; `/status` lists muted sessions.
3. **Global silence**: `/feishu-plugin ask off` silences ask/approval cards for all sessions; `on` restores them.

Muting and silence never swallow anything: the plugin steps aside and other plugins/surfaces handle the prompt as before.

## dsh-orchestrator loop awareness

- **Role badges** on the process card status line: `· 🧠 Planner`, `· 🔧 Executor`, `· 🔁 Review N/10`.
- **Plan todos first**: in the Executor phase the folded Todo panel prefers the checklist parsed from the planner's plan (`## Steps` / `## 执行步骤`); once the executor's live todo/write snapshot arrives it wins.
- **`/status` role line**: e.g. `🧠 orchestrator：Planner（handoff）`; during review it reads `复核 Round N/10`.
- **Mid-run takeover backfill**: `/resume` into a mid-loop session, or the automatic rebind after a restart, backfills role state from the session log.

Known tradeoffs: at a turn switch the todos may briefly render all-unchecked; the `Review N/10` denominator uses the loop's default cap of 10.

## Bundled skill

The package ships `dsh-feishu-config`: asking the agent to set up or configure the bot loads the guide automatically. It checks prerequisites, collects the operators allowlist and `backgroundPush` mode via `ask_user_question`, writes the `config:` block and walks phone-side pairing. It also documents all config keys, the `DSH_FEISHU_*` env vars and the runtime-state vs config distinction.

## Recommended: ask-router

```bash
npm install -g @aiwayds/dsh-ask-router
```

Add `@aiwayds/dsh-ask-router` to `bundles` after dsh-base and before any UI bundle. Phone cards and the desktop TUI panel then prompt simultaneously — first answer wins. Never install ask-router into a **web** profile (the upstream apiproxy does not tolerate duplicate provider registrations).

## Uninstall

```sh
dsh plugin --profile <name> remove @aiwayds/dsh-feishu
```

The host splices the `dsh.profile.bundles` entry and drops the patch layer. Kept on disk on purpose:

- dsh-home `dsh-feishu-state.json` (bound session id, picker style, phone-model preference, `pairedOperators`). Delete the file to reset pairing, admins included. First 0.1.7 boot automatically absorbs the `dsh-feishu:` section of the renamed `settings.yaml.imported` (or `settings.yaml`), skipping unreadable legacy values.
- Repair artifacts in session dirs: `*.corrupt-bak*` (pre-repair copy) and `*.repaired.*`.
- `/tmp/dsh-feishu-bot.lock` may linger after a SIGKILL; the stale-pid check steals it on the next start.

Plugin unload settles pending phone-side flows: unanswered cards are patched to a terminal state and host-side callers fail fast.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Log shows `pairing mode` | Expected with credentials set but an empty allowlist — the first person to DM gets the admin-pairing card. Pre-configure `operators` to skip pairing |
| Others can't use the bot | No published version covers them: create and publish a version under Version Management & Release, and keep them inside the availability scope |
| Log: `no Lark credentials` | Credentials missing; restart after changing |
| Log: `startup failed` | Wrong App ID/Secret, network blocked, or the app version isn't published |
| Bot ignores DMs | Your open_id isn't in the allowlist (non-allowlisted users are silently ignored) |
| Ask card taps do nothing | `card.action.trigger` isn't subscribed |
| `/resume N` says expired | The list lives 5 minutes — send `/resume` again |

## Development

```bash
npm run check        # tsc --noEmit
npm test             # build + node --test (600+ pure-logic unit tests)
npm run check:panel  # local (non-CI): light/dark contrast + typography check via Playwright
```

## Boundaries

- dsh 0.1.6 compatibility (upstream B-21): resuming a session saved under dsh 0.1.5-rc.2 whose subagent completion notices carried reasoning content fails to serialize the first model request (host-side data issue). Run `/new` instead.
- Single-writer guarantee (host-native since dsh 0.1.5): cold-resuming a session another process is driving is refused by the write lease and degrades to a READ-ONLY watch (final replies arrive poll-delayed; queued follow-ups take over when the other process lets go).
- Group chats are mention-gated and share the bot's single global binding; a group image is accepted only from the active dispatch surface.
- Approval cards ride the host's `approval/request` waterfall with the standard 10-minute selector TTL; an expired or undeliverable approval fails closed as `unavailable`.
- After attaching, session history is not replayed; counters start from attach time when a turn is already running.
- Group availability: only allowlisted members can trigger the bot; other members are invisible.

---

Licensed under the [Apache 2.0-NC License](../LICENSE) (identifier: LicenseRef-Apache-2.0-NC; NC = No Claude, not Non-Commercial). Source-available, not OSI-approved open source. The license text comes from [try-works/apachenc](https://github.com/try-works/apachenc) with its optional automated-agent notice removed. Copyright 2026 fan56.
