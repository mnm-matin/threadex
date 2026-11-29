# Orca sync

Threadex reuses parts of Orca's design, read either from the installed Orca or by copying Orca's source (github.com/stablyai/orca). After an Orca update, compare each item below with Orca's current version and update our side if it changed.

Keep this file up to date: add an entry whenever we copy something from Orca or start calling another Orca internal.

**Last checked against:** Orca 1.4.282 (source `0f17c880`).

## Read from the installed Orca at runtime

These are in `src/orca-assets.ts`, and its test fails if Orca moves them.

- Agent icons (`AgentIcon`), agent names and the agent order (`TUI_AGENT_AUTO_PICK_ORDER`)
- Which history rows a chat can take over (`CLI_CONVERSATION_ADOPTING_AGENTS`)

## Copied from Orca's source

- **New-agent menu rules** (`buildNewTabAgentMenuRows`)
- **Which history rows open in Chat** (`resolveAiVaultSessionResumeInChatEligibility`, `isAntigravityReferenceSession`)
- **Whether a folder sits in a workspace** (`aiVaultSessionCwdInWorkspace`)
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

These are runtime socket methods with no stability promise:

- `aiVault.listSessions`
- `aiVault.prepareSessionResume`
- `agentSession.create`
- `agentSession.createSupport`
- `agentSession.reveal`
- `agentSession.agents`
- `session.tabs.list`
- `session.tabs.activate`
- `settings.get`
- `automation.list`
- `automation.runs`

We also call these Orca CLI commands: `agent installed`, `chat rename`, `repo add`, `worktree create`, `worktree ps` and `search`.

## Read-only data outside Orca

- `~/.codex`:
  - the first line of each rollout file
  - `.codex-global-state.json`
  - `sqlite/codex.db`
- Claude Desktop's `claude-code-sessions/*.json`
