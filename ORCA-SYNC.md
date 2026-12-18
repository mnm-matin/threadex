# Orca sync

Threadex reuses parts of Orca's design, read either from the installed Orca or by copying Orca's source (github.com/stablyai/orca). After an Orca update, compare each item below with Orca's current version and update our side if it changed.

Keep this file up to date: add an entry whenever we copy something from Orca or start calling another Orca internal.

**Last checked against:** Orca 1.4.313 (source `dc86f6ef`).

## Copied from Orca as static data

- Agent icons (`AgentIcon`), names, catalog order and which history rows a chat can take over (`CLI_CONVERSATION_ADOPTING_AGENTS`) are copied into `src/agent-marks.ts`; the order is `TUI_AGENT_AUTO_PICK_ORDER` (checked on 1.4.312). Until 0.27.0 Threadex read them from Orca's renderer bundle at runtime; that reader was removed. Re-copy when Orca adds an agent or changes a mark, and drop the copy once Orca exposes agent icons to plugins.

## Copied from Orca's source

- **New-agent menu rules** (`buildNewTabAgentMenuRows`)
- **Which history rows open in Chat** (`resolveAiVaultSessionResumeInChatEligibility`, `isAntigravityReferenceSession`; Grok only from its legacy `summary.json` store, `isGrokLegacySummaryPath`)
- **Whether a folder sits in a workspace** (`aiVaultSessionCwdInWorkspace`)
- **Antigravity app transcripts** (`isAntigravityReferenceSession` for which rows, `antigravityTranscriptReferencePrompt` for the prompt). Orca offers Continue in CLI; Threadex sends the same prompt as the first message of a new Antigravity chat.
- **Error messages when Orca refuses to resume a session** (Sessions & History resume-in-chat launch)
- **Sessions & History list behaviour:**
  - relative timestamps
  - search: delay, stale results, cursor restart, matching on ID and folder
  - keyboard navigation
  - loading, empty and error states
- **Look:**
  - the sidebar colour for the built-in themes, plus the documented fallback (`--sidebar`)
  - sidebar-accent hover
  - scrollbar

## Orca's public CLI for writes

- New chats, the Antigravity transcript continuation and subthreads start with `orca agent launch --surface chat` (`--focus` for chats opened from the sidebar, `--prompt` for the first message, `--model`). A reply Orca could not confirm comes back as `agent_session_operation_unknown` with `data.operationId`; Threadex keeps it and the next try passes `--retry-launch`, so Orca never starts a second chat. Orca names the chat, so a subthread's task ID is no longer its chat ID. A prompt is one argument, so briefs and messages stay under 100 KB (Linux caps one argument at 128 KiB).
- Subthread reports and `threadex send` go through `orca agent send --id … --text …`, which queues behind a running turn. A send Orca could not confirm (`runtime_timeout`, `runtime_unavailable`, `operation_unknown`) keeps `data.orchestrationRequestId` in `relay_outbox.request`, and the next relay pass replays it with `--retry-request`; a replay Orca refuses was never taken and is sent again.
- `orca agent list` and `orca agent show` for the relay's chat states and titles.

## Orca internals we call (not the plugin API)

These are runtime socket methods with no stability promise (called from `src/runtime.ts`, using the request framing of Orca's CLI). Writes, all waiting for a public route (asked for in the Orca issue linked from `mnm-matin/threadex#1`):

- `agentSession.reveal` and `session.tabs.activate` (with `session.tabs.list` to wait for the switch): show an existing chat. Replace with a public "open this session as a chat and focus it" call.
- `aiVault.prepareSessionResume`, `agentSession.createSupport` and `agentSession.create` with `resumeFrom`: resume a saved conversation as a chat, as Sessions & History's Resume in Chat does. `agentSession.create` keeps a stable chat ID from the history row (`adoptedSession`) so a retry finds the same chat. Same replacement.
- `agentSession.close`: Archive closes an idle chat's tab, or a running chat's after Stop and archive (Codex's convention).
- `agentSession.acknowledgeAttention` with the newest journal cursor from `agentSession.history`: Archive clears the chat's Orca notification, as reading the chat does (`structured-agent-session-attention-acknowledgment.ts`).

Reads:

- `aiVault.listSessions` gives Threadex the history IDs and paths needed to reopen a chat, along with role and timestamp metadata from its message previews. Switch to the public history API when it provides these fields without the preview bodies.
- `agentSession.agents`
- `session.tabs.list`: open chat tabs, and which tab each workspace shows (`activeTabId` `agent-session:<id>`, `tabGroups[].activeTabId`, per-tab `isActive`; a terminal row's pane is `<parentTabId>:<leafId>`). `threads.active` combines it with the plugin API's `workspace.readContext`, whose worker-side `workspaceId` is the `workspace.list` ID (`pluginWorkspaceId`: `identity:<key>` or the raw `<projectId>::<path>`; frames get only path-free IDs). Checked on 1.4.309. Tab switches inside a workspace raise no event, so the panel asks.
- Subthread relay (`src/relay.ts`):
  - `agentSession.history` (`direction: 'tail'` and `'before'`) for a chat's `working`, `latestTurn`, `queuedMessages` and `providerSession`. A turn's opening message is the user message journaled just before the turn's own row (`latestTurn.itemId`), because `userItemId` names a provider item Orca does not keep for Claude chats. `orca agent read` gives the text but not turn boundaries or cursors.
  - `agentSession.item` for a reply's whole text
- `settings.get`
- `automation.list` and `automation.runs` supply chat IDs for schedule badges under the approved `automation:read` capability. Switch to the public plugin API when it exposes the target and run chat IDs.

Paired server history uses the installed Orca CLI’s authenticated `RuntimeClient`, addressed by the saved environment ID. It calls `repo.list`, `worktree.ps` and `aiVault.listSessions` on that server, then scopes the returned records to its `runtime:<environmentId>` the way Sessions & History does. The CLI module paths and its inline environment-store bootstrap were checked on 1.4.291. Replace these imports when the plugin API provides a routed remote history call. SSH target IDs occupy their own namespace.

We also call these Orca CLI commands: `host list`, `environment list`, `agent installed`, `agent launch`, `agent send`, `agent list`, `agent show`, `chat rename`, `repo add`, `worktree create`, `worktree ps` and `search`.

From each `worktree ps` agent, Threadex reads `activity.unread` (Orca's own read state, as `Thread.orcaUnread`), `activity.childOf` or `parentPaneKey` (an orchestration worker or other child pane, as `Thread.orchestrated`), and `children` (keeping only active subagents with `kind: 'agent'` or absent, `membership !== 'settled'`, and active state; skipping background `command` tasks and settled subagents). Checked on Orca 1.4.310, where `childOf` holds the coordinator's pane key.

Threadex also reads Orca's `orchestration.db` (`dispatch_contexts(assignee_orca_session_id, creator_orca_session_id)`), opened read-only and probed with `PRAGMA table_info` first, to recognize orchestration workers after Orca releases their terminal: active or currently active-tab workers nest under their coordinator, and finished workers leave the sidebar unless pinned or linked as a subthread.

A provider-started turn can have its own journal key as `userItemId` when it has no user opener. Use this or a task-notification opener to recognize a background completion. A completed `mcp__ccd_turn__wrap_up` journal tool call supplies its turn's explicit `input.recap`. The plugin also accepts an explicit recap through its companion command.

Orca 1.4.287 limits its plugin hook `agent.prompt.before` to terminals. The optional provider `UserPromptSubmit` hook and `threadex inbox` both collect and claim pending reports for the current parent without posting a separate chat message. Revisit this integration if Orca adds a native-chat pre-submit context hook.

Orca runs each Antigravity chat with its own home, `agy-sessions/<first 32 hex characters of sha256(chat ID)>`. Threadex uses that name to give an ownerless Antigravity transcript back to its chat (`claimAntigravityTranscripts` in `src/history.ts`). Since 1.4.312 Orca lists the transcripts under those folders itself and fills their `cwd`, but still names no owner. Drop it if Orca starts naming the owner of every transcript.

## Orca's built-in Node runtime

The worker and the `threadex` command rely on the Node version inside Orca's Electron (24.23 in Orca 1.4.313): `node:sqlite` with `readOnly` and `timeout`, `module.registerHooks` and TypeScript type stripping (the command loads `src/command.ts` directly, so the files it imports must use only erasable TypeScript syntax and `import type` for types). `companion/threadex-cli` starts Orca's executable with `ELECTRON_RUN_AS_NODE=1`, as Orca's own CLI does.

## Copied from Claude Desktop

Subthreads use Claude Desktop's side-session wording, read from its transcripts and `claude-code-sessions` records (Claude Code 2.1.309 and 2.1.330; since Claude Desktop 19.28495.1 the app itself holds this text, and Claude Code 2.1.347 only the envelope), in `src/relay.ts`: the `Task`/`Background` framing of a brief, the side-session reminder (adapted to the `threadex` command), the `<cross-session-message>` envelope, the "finished a turn" note with its 400-character report flattened with ⏎, the "Linked sessions now" reminder and the `<side-sessions-event>`. The tests hold the exact text. When Desktop changes them, compare a new side session's first message and a parent's note with these.

## Read-only data outside Orca

Orca reads none of these. Its Automations tab lists only Orca's own automations and OpenClaw jobs (`src/main/automations/external-managers/external-manager-discovery.ts`). If Orca starts reading one of them, use Orca's version instead.

- `~/.codex`:
  - the first line of each rollout file
  - `.codex-global-state.sqlite`, table `settings(scope, key, value)`, opened read-only: global `thread-project-assignments` and `local-projects`. Codex desktop stopped writing the JSON copy in Nov 2026.
  - `.codex-global-state.json`, only when the SQLite store is absent or lacks the project keys
  - `sqlite/codex.db`
  - `state_5.sqlite`, table `threads(id, source, archived)`, opened read-only and probed with `PRAGMA table_info` first: `archived = 1` marks a thread archived, and `source = 'exec'` marks a non-interactive `codex exec` run, which Threadex leaves out of the list as Codex Desktop does (`INTERACTIVE_SESSION_SOURCES`). Subagent sources (JSON) are skipped; Orca never lists them. Read once per `codexHome` a listed row names.
- Claude Desktop's `claude-code-sessions/*.json`, for archived sessions and which session each was spawned from (`spawnedFrom`, ignored when `lineageDetached`)
- `~/.gemini/antigravity*/annotations/<id>.pbtxt` (`antigravity`, `-ide` and `-cli`), for the title Antigravity gave a conversation (Orca uses the first message) and `archived:true`, which comes on its own line or inline after the title. If Orca starts using either, drop it from `antigravityAnnotations`.
- The first 64 KB (at most 40 lines) of each local Claude Code transcript no Orca chat holds, to find `claude -p` runs: a `derived-from` line with a `via: "subprocess"` session, or `sdk-cli` as the first `entrypoint`. The verdict is cached per file once the head holds an entrypoint or a lineage (or is full). Orca hides only its own text-task runs (`text-task-prompt-openings.ts`); if it starts hiding print-mode sessions, drop `claudeNonInteractive`.
- `~/.gemini/antigravity/conversations/<id>.db` (`trajectory_metadata_blob`), for the folder an Antigravity conversation started in, because Orca reports none. If Orca starts reporting `cwd` for these sessions, drop `antigravityFolder` in `src/history.ts`.

## Sidebar alignment checked

Codex (inside ChatGPT.app 26.1212.42035, `webview.asar`) and Claude Desktop 19.28495.1, checked 2026-12-18. Status marks follow Codex's priority (needs input > needs approval or failed > working > unread) and its labels ("Needs input", "Needs approval", "Task failed"); section and project menus say "Options for" and "Remove section".

