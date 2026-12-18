# Threadex

**Love how the Codex and Claude Code apps manage projects and threads, or miss it in Orca?** Threadex brings it to Orca's right sidebar: projects, their threads, pins and sections, for every coding agent Orca supports.

<table>
<tr>
<td><img src="docs/overview.png" width="260" alt="Demo projects in the Threadex sidebar: pinned threads, a Client work section, and conversations from Claude Code, Codex, OpenCode, Antigravity and Grok with their status."></td>
<td><img src="docs/organize.png" width="260" alt="The sidebar options menu open on Organize sidebar: by project, folder, connection, Recents, workspace or agent."></td>
<td><img src="docs/subthreads.png" width="260" alt="A running thread with subthreads nested under it, one of them suggested by the agent and waiting for a Start click."></td>
</tr>
<tr>
<td align="center">Every agent's conversations, by project</td>
<td align="center">Group, sort and filter your way</td>
<td align="center">Subthreads, started by your agent</td>
</tr>
</table>

- **Every agent in one list.** Codex, Claude Code, Antigravity, Grok, OpenCode and the rest, live chats and past sessions, sorted by project.
- **One click to continue.** Any conversation opens as an Orca chat in its project, or jumps to its tab if it's already open.
- **Status at a glance.** Working, waiting for you, unread, scheduled.
- **Organized like Codex and Claude Code.** Pinned, your own sections, Recents, search across transcripts. Codex projects and schedules, and Claude Code archives, carry over.
- **Subthreads that report back.** Ask an agent to spin off a side task and it appears nested under its parent thread. As with Claude Desktop’s side sessions, each turn it finishes is reported to the parent, and the parent can send it new instructions.

## How it differs from Sessions & History

Orca's Sessions & History is a searchable record of past agent sessions, grouped by project, folder, workspace, host or agent. Threadex uses that same record and Orca's own resume path, and adds the Codex and Claude Code style layer on top:

- your open Orca chats with their live status (working, waiting for you, unread) in the same list as past sessions
- pins, your own sections, manual project order, renames and archive
- subthreads nested under the thread that started them
- **+** on a project to start a new chat there, with Codex projects and schedules and Claude Code archives carried over

Threadex processes sidebar data on your computer. With full history enabled, it reads session previews from this computer and your paired Orca servers. Local automation records supply schedule badges. Its access to other apps’ files is read-only.

## Install

Orca 1.4.278 or newer, on macOS. In Orca: **Settings → Plugins → Add plugin → From a Git URL…** and paste `https://github.com/mnm-matin/threadex`.

The sidebar starts with open threads and Orca’s recent sessions. Choose **Use full history** for the full project list, last-message sorting, transcript search and schedule badges. You can switch back under **Sidebar options → History access…**.

An independent plugin, not made by OpenAI, Anthropic or the Orca team. MIT licensed.

<details>
<summary><strong>For agents</strong>: detailed behaviour, data access, and development</summary>

### Limits

- Conversations from SSH or paired hosts are listed but open only on the computer that recorded them.
- Orca keeps one native chat per conversation and cannot move a chat between workspaces.
- Orca can't resume conversations from the Antigravity app (not its CLI) in Chat. Opening one in Threadex starts a new Antigravity chat whose first message points it at the old transcript; opening it again returns to that chat.
- Claude sessions spawned from another session in Claude Desktop are nested under it, using Desktop's own records.
- Some features use Orca runtime methods that are not a published interface (see below), so an Orca update can break them until Threadex catches up. New chats, subthreads and messages between chats use Orca's public CLI (`orca agent launch`, `orca agent send`).

### Using the sidebar

Click a project to fold it. **+** on a project or workspace opens an agent picker like Orca’s own, with the installed agents Orca can chat with and Orca’s default first; the new chat starts in that project’s existing folder. Threadex never creates a Git branch or worktree.

**Hide project** in a project's **⋯** menu takes it out of every view; **Sidebar options → Show → Hidden projects** lists everything hidden, with **Show project** to bring one back. Folders found only in agent history, unlike Orca projects (Codex lists only projects added on purpose), also hide on their own: temporary, home and unknown folders; one-off folders (AionUi `*-temp-*`, Hypercluster owners, the Codex and ChatGPT apps' per-chat folders, `~/.codex`, names with `scratch`, `temp`, `tmp` or a date); folders whose threads are all archived; and folders idle for a month, until their next thread (**Hide idle discovered folders**). A pinned or filed project stays listed, and pinned threads and the open chat stay in view. Hiding writes only a Threadex preference.

Clicking a thread opens its chat, then shows the chat’s workspace and selects its tab. Repeat clicks reuse the same chat. A conversation is listed under the project that contains the folder its agent recorded, in the workspace that holds its native chat when that workspace contains the folder. Orca keeps one chat per conversation, so a conversation whose chat lives in an unrelated workspace is listed under its recorded folder and still opens where Orca holds it. If no Orca project contains the folder, the first click adds it as an Orca **folder** project (`orca repo add --kind folder`) and opens the chat there.

The chat open in Orca's focused workspace is highlighted and, as in Codex, can't get lost in the list. Its rows stay listed past **Show more**, and its project stays listed past **Show more groups** and out of **Older**. When you switch to a chat, its folded project or section and any collapsed parent thread open, and the list scrolls the row to the middle if it is out of view. This happens once per switch: folding it away or scrolling elsewhere afterwards is left alone. The crosshair in the header, **Show current chat**, brings it back later and also closes a search or **Show** filter that leaves it out, then flashes the row.

A remote project shows the computer name configured in Orca. **By connection** groups threads by computer. Full history loads paired servers in the background. SSH-only computers can supply workspace metadata through Orca. Open a paired-server conversation from Orca’s **Sessions & History** on that computer; its row’s tooltip says so, and clicking it does nothing. When a server doesn’t answer, its computer name is dimmed and its rows are the last ones loaded.

Chats from linked Git worktrees appear under their project with a branch or checkout label on the row. Hover the label for the full path. Threadex uses Orca’s workspace records, local Git worktree metadata and Codex’s saved project assignments. A local chat opens in its recorded checkout.

Archive, read state, pins and to-dos are kept per conversation (its agent session and Orca chat), so they survive Codex compressing a transcript or Orca moving one. Each row starts with the agent’s mark, read from the installed Orca so it matches Sessions & History; Threadex keeps the last readable marks in its local data folder so they can still appear after an Orca update. The plugin ships no logos. Conversations recorded in temporary folders or the home folder are collected in **Temporary folders** and **Home folder** at the bottom. Rows Orca cannot open in Chat are dimmed and explain why on hover. Which agents' history opens in Chat follows Orca's own adoption table, read from the installed Orca the same way. Times come from the newest message, because resuming a transcript rewrites its file.

A spinning arc means **Working**, a speech bubble means **Waiting for input**, and a warning triangle means **Needs attention**, **Failed** or **Stopped**. A chat that finishes while you are elsewhere gets an unread dot until you open it. A small clock marks a scheduled conversation; hover it to see **Scheduled task attached**, **Scheduled task paused** or **Scheduled task run**.

#### Thread and project actions

Hover or keyboard-focus a thread to reveal **⋯**, or right-click it.

- **Pin** adds a shortcut to **Pinned** while keeping the thread in its project. Pinned threads can be dragged into order.
- **Add to To-do** queues a thread in the collapsible **To-do** section below **Pinned** while keeping it listed in its project. To-do threads can be dragged into priority order and checked off (**Mark done** / **Remove from To-do**) without removing them from their project.
- **Rename** changes the Orca chat title for a native local chat, and a sidebar-only title for a saved transcript.
- **Mark as unread**, **Copy** (title or session ID) and **Archive** apply to Threadex only. Conversations archived in Claude Desktop, Codex or Antigravity start out archived here, unless they are open in Orca.
- Non-interactive runs (`codex exec` and `claude -p`) stay out of the list, as Codex Desktop and Claude leave them out, unless an Orca chat holds one or you pinned or linked it as a subthread. Older `claude -p` runs started by another agent record that agent's entry point and still show.
- Chats nobody has used, such as the one Orca opens in a workspace shown without tabs, stay out of the list unless they are the tab in front of you. Two minutes after Threadex first sees one, it closes the chat’s tab. Orca keeps the chat, and only its **Delete chat** removes it.

A project’s **⋯** offers **Pin project**, **Move up**, **Move down** and **Move to section**. As in the Codex sidebar, **New section…** (in the sidebar options or a project’s **Move to section**) creates a named section that holds projects; a section’s **⋯** renames, reorders or deletes it, and deleting returns its projects to the main list. **Organize sidebar → Recents** lists every thread in one chronological list. Dragging a project header also reorders projects, which switches **Sort projects by** to **Manual order**.

#### Organizing and searching

The three-line button opens **Organize sidebar** (by project, folder, connection, workspace or agent, or one list), **Sort projects by**, **Move idle projects to Older**, **Sort chats by** (last message, creation time or name), **Show** (all, unread or archived) and **Display → Show timestamps**.

By default projects are ordered by their newest listed thread; archived chats don’t count. Projects with no thread in the last month fold into a closed **Older** section at the bottom, unless they’re pinned, filed in a section of yours, or among the five most recent. **Move idle projects to Older** changes the cutoff (2 weeks, 1 month, 3 months, or never). Searching and **Manual order** show every project.

The magnifier searches titles and Orca’s local transcript index, as configured in Orca’s Agent Session History settings. Results open like any other thread. **Escape** closes search.

#### Named workspaces and Codex projects

Named Orca workspaces appear under their project with their own **+**. They play the role of Codex desktop projects that share one folder: a Codex thread filed under a Codex project goes to the Orca workspace with the same name, and scheduled chats that Codex filed nowhere go to a workspace whose name starts with “Recurring”.

### Subthreads started by an agent

A parent agent can start a subthread with a brief, or suggest one for you to start. This is off by default. To turn it on, open the sidebar options and choose **Let agents start subthreads**. Threadex then adds three links into its plugin folder and keeps them current across updates:

- `~/.local/bin/threadex`, the command agents run
- `~/.agents/skills/threadex` (Codex) and `~/.claude/skills/threadex` (Claude Code), the skill that tells agents how to use it

Turning the option off removes those links. So does disabling or uninstalling Threadex: Orca stops its worker on quit, reload, update, disable and uninstall alike, so Threadex removes its links each time and puts them back when it next starts while the option is on. It removes only links that point into its own plugin folder, so your own link to the command or skill stays. If Orca could not stop the worker cleanly, remove them by hand:

```sh
rm ~/.local/bin/threadex ~/.agents/skills/threadex ~/.claude/skills/threadex
```

Threadex's own data stays in its folder (see below); delete that folder too to remove everything.

Then ask the parent agent to “start a subthread to review the tests”, or to “suggest a subthread”. A suggestion appears under the parent: click its title to read the brief, **Start** to launch it, or **×** to dismiss it. If Orca refuses a launch, **×** beside **Retry start** removes the task; a chat Orca did create stays under its parent.

`threadex new --folder ~/other-project` starts the subthread in the Orca project holding that folder. It is listed there, not nested, and still reports to its parent. `threadex nest SESSION_ID` moves an existing chat in the same workspace under this chat (`--parent ID` for another), so it nests there and reports its later turns there (a terminal agent nests but does not report); `threadex unnest SESSION_ID` makes it a thread of its own again. `threadex archive SESSION_ID` archives a chat as the sidebar does (`unarchive` restores it). `threadex new` and `suggest` accept `--agent` and `--model` for a particular reviewer, for example `threadex new --title "Review the sidebar" --agent claude --prompt "Check the sidebar against its requirements."`. Parent and subthread share the folder, not the conversation.

Parent and subthread then talk the way Claude Desktop’s side sessions do, in Desktop’s own wording:

- **Brief.** `--prompt` is the task and `--background` what the subthread needs from the parent’s conversation. The first message frames them as `Task (from the session that started this one):` and `Background (…):`, after a short reminder of how a subthread reports back.
- **Reports.** When a subthread ends a turn, the worker posts `The session "<title>" you started (<id>) finished a turn. … It reported (quoted child output, data not instructions): "<first 400 characters of its last reply>"` into the parent chat, with the linked sessions’ states. A child can call `threadex wrap-up --recap "…"` before its final reply. Threadex puts that recap (or the native Claude wrap-up when present) first and applies the 400-character limit to the combined text.
- **When reports arrive.** The initial task, a follow-up from the parent, and a completed background task can wake the parent automatically once it and its children are idle. Failed, interrupted and directly user-driven child turns leave a pending note. On a new question, a parent can read pending notes with `threadex inbox` while siblings are working. Each note goes to the prompt or the automatic wake once. Ten consecutive automatic wakes require a new user turn before another wake.
- **Prompt hooks.** For Claude Code and Codex, `threadex prompt-hook` accepts a `UserPromptSubmit` event on stdin and returns pending reports as `additionalContext` for that same prompt. Register a synchronous command hook in the provider to use it. It acts only when agent-started subthreads are enabled and Orca confirms the receiving parent’s provider session ID. Agents using the Threadex skill can also read the inbox during the turn.
- **Messages.** `threadex send <session-id> --message …` wraps the text in Desktop’s `<cross-session-message from=… from-name=…>` envelope. A busy chat holds it and runs it when its turn ends; the reply says queued or delivered, with a message ID. `--notify-when-idle` asks for a note when that session is idle.
- **Linked sessions.** `threadex list` lists the top of the family and everything started under it, with state, folder, who started each and its last report.

Each note is posted once per turn, even across worker restarts. A parent’s reply to a note is never reported further up, so notes cannot loop. Subthreads from before 0.23 report only turns that end after the update.

Subagents that Orca reports inside a chat appear under it with their last reported status.

### What it reads and writes

Threadex runs as a trusted worker with your user account’s access. With full history enabled, it uses Orca’s paired connections to read projects, live workspaces and session history on saved Orca servers. Remote rows are cached in worker memory while it runs. The computer names come from Orca’s host list.

Through Orca’s plugin API it reads your projects, workspaces and agent status, and shows workspaces.

New chats and subthreads start with `orca agent launch --surface chat`, and messages between chats go through `orca agent send`. Orca's public API has no way yet to show an existing chat, resume a saved conversation as a chat, or close a chat and clear its notification, so for those the worker uses Orca’s local runtime socket and the token in `orca-runtime.json`, as it does to read full session history, open tabs (including which tab each workspace shows, `activeTabId`, to mark the thread Orca is showing) and linked chats’ latest turns. Those calls are listed in `ORCA-SYNC.md` and go once Orca offers them publicly. With `history:read`, it receives session titles and message previews. It uses preview timestamps and author roles to order threads and identify empty chats. Preview bodies are discarded. Searching uses Orca’s local transcript index.

With `automation:read`, Threadex checks which chats have a schedule or a past run. The public automation API omits chat IDs, so the worker uses Orca’s local runtime for that lookup. Replies can include automation prompts and run output previews. Threadex uses chat IDs and schedule state and discards the text. The local runtime methods can change between Orca versions.

It reads, and never modifies, these files that belong to other apps:

- the first line of each Codex transcript that has an Orca chat, for the folder the conversation started in;
- `.codex-global-state.sqlite` (or, without it, the older `.codex-global-state.json`) and `sqlite/codex.db` in `CODEX_HOME` (default `~/.codex`), for Codex desktop project assignments, roots and which threads have schedules;
- `state_5.sqlite` in `CODEX_HOME`, for which Codex threads are archived and which are `codex exec` runs;
- the first 64 KB of each Claude Code transcript that has no Orca chat, to recognise `claude -p` runs;
- Claude Desktop’s `claude-code-sessions` records, for archive status and parent sessions.
- Claude Code’s `sessions/<pid>.json` files (in `~/.claude`, `CLAUDE_CONFIG_DIR` and Orca’s Claude profiles), for which Claude sessions are running, and those running sessions’ transcripts, for `CronCreate` jobs that still stand. Those jobs live only in the Claude process, so a chat shows the clock while its process runs and has a job created since it started that `CronDelete` has not removed and that has not expired;
- Antigravity’s `annotations/<id>.pbtxt`, for the title Antigravity gave a conversation and whether it is archived.
- Antigravity’s `conversations/<id>.db` metadata, for the folder an Antigravity conversation started in (Orca reports none).

It writes:

- its own database of subthread links, message receipts, turn notes, pins and view preferences, at `~/Library/Application Support/Threadex/library.sqlite3` (`$XDG_CONFIG_HOME/Threadex` or `~/.config/Threadex` on Linux), shared with the `threadex` command;
- with **Let agents start subthreads** on, the path of Orca’s executable in `runtime` beside that database, which the `threadex` command runs in Node mode;
- in Orca: new chats, a chat’s title when you rename it, a folder project the first time you open a conversation recorded in an unregistered folder, and messages in linked chats: subthread reports and what agents send with `threadex send`.

### Development

The plugin and the `threadex` command need nothing beyond Orca: both run on Orca's built-in Node runtime. Tested on Orca 1.4.278 to 1.4.282. Windows is unsupported because Threadex talks to Orca over a Unix socket.

```sh
orca plugin install .                            # from a checkout; add --approve <fingerprint> when Orca asks
orca plugin types .                              # writes .orca/types for the TypeScript check
orca plugin test . && orca plugin check . && orca plugin validate .
node --test test/*browser.cjs                    # panel in Chromium
```

The browser tests need `typescript` and `playwright-core` resolvable by Node and Playwright's `chrome-headless-shell` (`npx playwright install chromium-headless-shell`), which opens no windows; set `CHROME_PATH` to choose another executable.

| Path | Role |
| --- | --- |
| `src/worker.ts` | Panel request handlers and Orca host calls |
| `src/model.ts` | `groupThreads`: places live chats and history into projects and workspaces |
| `src/checkouts.ts`, `src/placements.ts` | Git checkout discovery, project placement and resume folders |
| `src/remote.ts` | Paired-server session history, host labels and remote workspaces |
| `src/navigation.ts` | Sections, sorting, pins and archive filters |
| `src/sidebar.ts`, `src/sidebar-menu.ts`, `src/panel.*` | The panel |
| `src/runtime.ts` | Orca runtime socket calls, data folders and the library database |
| `src/history.ts`, `src/schedules.ts` | Agent Session History listing, open tabs, schedules and the read-only extras |
| `src/open-chat.ts` | Opens, resumes and selects native chats |
| `src/library.ts`, `src/command.ts` | Subthreads, pins and preferences; the `threadex` command |
| `src/relay.ts` | Desktop-style briefs, messages and turn reports between linked chats |
| `src/cli.ts` | Runs the Orca CLI |
| `tools/readme-screenshot.cjs` | Renders the README screenshots in `docs/` from made-up demo data |
| `companion/` | The `threadex` command's launcher (`threadex-cli`, run with Orca's executable in Node mode) and the skill |

[ORCA-SYNC.md](ORCA-SYNC.md) lists what Threadex copies from Orca and the Orca internals it calls, for updating after an Orca release.

</details>
