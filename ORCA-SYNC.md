# Orca sync

Threadex reuses parts of Orca's design, read either from the installed Orca or by copying Orca's source (github.com/stablyai/orca). After an Orca update, compare each item below with Orca's current version and update our side if it changed.

Keep this file up to date: add an entry whenever we copy something from Orca or start calling another Orca internal.

**Last checked against:** Orca 1.4.282 (source `0f17c880`).

## Read from the installed Orca at runtime

These are in `src/orca-assets.ts`, and its test fails if Orca moves them.

- Agent icons (`AgentIcon`), agent names and the agent order (`TUI_AGENT_AUTO_PICK_ORDER`). Icons drawn by components are rebuilt by reading their compiled JSX as text (`readIcon`), never by running Orca's code. It understands the forms Orca uses today: `(0,p.jsx)` / `jsxs` calls with literal attributes, the `size` default, the `letter` prop, `useId()` (also `y.useId()` and `.replace(/:/g,'')`) and template strings. After an update, check that the test still finds every icon; an icon it can't read falls back to Orca's letter icon. Remove this once Orca gives plugins agent icons directly.
- Which history rows a chat can take over (`CLI_CONVERSATION_ADOPTING_AGENTS`)

## Copied from Orca's source

- **New-agent menu rules** (`buildNewTabAgentMenuRows`)
- **Which history rows open in Chat** (`resolveAiVaultSessionResumeInChatEligibility`, `isAntigravityReferenceSession`)
- **Whether a folder sits in a workspace** (`aiVaultSessionCwdInWorkspace`)
- **Continue in CLI for Antigravity app transcripts** (`antigravityTranscriptReferencePrompt`, and `isAntigravityReferenceSession` for which rows get it). Orca runs `agy --prompt-interactive <prompt>`; Threadex starts the agent with that prompt through `agent.launch`.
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

## Orca internals we call (not the plugin API)

These are runtime socket methods with no stability promise (called from `src/runtime.ts`, using the request framing of Orca's CLI):

- `aiVault.listSessions` gives Threadex the history IDs and paths needed to reopen a chat, along with role and timestamp metadata from its message previews. Switch to the public history API when it provides these fields without the preview bodies.
- `aiVault.prepareSessionResume`
- `agentSession.create`
- `agentSession.createSupport`
- `agentSession.reveal`
- `agentSession.agents`
- `session.tabs.list`
- `session.tabs.activate`
- `settings.get`
- `automation.list` and `automation.runs` supply chat IDs for schedule badges under the approved `automation:read` capability. Switch to the public plugin API when it exposes the target and run chat IDs.

We also call these Orca CLI commands: `agent installed`, `chat rename`, `repo add`, `worktree create`, `worktree ps` and `search`.

## Orca's built-in Node runtime

The worker and the `threadex` command rely on the Node version inside Orca's Electron (24.22 in Orca 1.4.282): `node:sqlite` with `readOnly` and `timeout`, `module.registerHooks` and TypeScript type stripping (the command loads `src/command.ts` directly, so the files it imports must use only erasable TypeScript syntax and `import type` for types). `companion/threadex-cli` starts Orca's executable with `ELECTRON_RUN_AS_NODE=1`, as Orca's own CLI does.

## Read-only data outside Orca

Orca reads none of these. Its Automations tab lists only Orca's own automations and OpenClaw jobs (`src/main/automations/external-managers/external-manager-discovery.ts`). If Orca starts reading one of them, use Orca's version instead.

- `~/.codex`:
  - the first line of each rollout file
  - `.codex-global-state.json`
  - `sqlite/codex.db`
- Claude Desktop's `claude-code-sessions/*.json`, for archived sessions and which session each was spawned from (`spawnedFrom`, ignored when `lineageDetached`)
- `~/.gemini/antigravity*/annotations/<id>.pbtxt`, for the title Antigravity gave a conversation (Orca uses the first message). If Orca starts using it, drop `antigravityTitles`.
- `~/.gemini/antigravity/conversations/<id>.db` (`trajectory_metadata_blob`), for the folder an Antigravity conversation started in, because Orca reports none. If Orca starts reporting `cwd` for these sessions, drop `antigravityFolder` in `src/history.ts`.
