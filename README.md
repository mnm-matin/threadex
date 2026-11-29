# Threadex

**Every agent conversation you have, sorted by project, in Orca's sidebar.**

<table>
<tr>
<td><img src="docs/overview.png" width="260" alt="Demo projects in the Threadex sidebar: pinned threads, a Client work section, and conversations from Claude Code, Codex, OpenCode, Antigravity and Grok with their status."></td>
<td><img src="docs/organize.png" width="260" alt="The sidebar options menu open on Organize sidebar: by project, folder, connection, Recents, workspace or agent."></td>
<td><img src="docs/subthreads.png" width="260" alt="A running thread with subthreads under it, one suggested by an agent with a Start button, and a new subthread being named with a task brief."></td>
</tr>
<tr>
<td align="center">Every agent's conversations, by project</td>
<td align="center">Group, sort and filter your way</td>
<td align="center">Subthreads, started by you or your agent</td>
</tr>
</table>

If you work with more than one coding agent, your conversations end up scattered: some in Codex, some in Claude Code, some open as Orca chats, most buried in history files. Threadex puts all of them in one list, grouped under the project they belong to, the way the Codex and Claude desktop apps show their own threads. Click any conversation, old or running, and it opens as an Orca chat in the right place.

## What you get

- **One list for all your agents.** Codex, Claude Code, Antigravity, Grok, OpenCode and every other agent Orca records, live chats and past sessions together. You stop remembering which app a conversation was in.
- **Pick up any conversation in one click.** A session from last month opens as a native Orca chat in its project folder, ready to continue. If it's already open, Threadex takes you to its tab.
- **See what needs you.** Each thread shows whether its agent is working, waiting for you or stuck, and finished chats you haven't looked at get an unread dot. Scheduled chats carry a small clock.
- **Organize it your way.** Pin threads, group projects into named sections, drag projects into order, or switch to one chronological Recents list. Search covers titles and full transcripts.
- **Break work into subthreads.** Start a named chat under the current one for a side task or a review, and it stays nested under its parent. You can also let your agents start or suggest subthreads themselves.
- **Your Codex and Claude setup comes along.** Threads you filed under Codex desktop projects land in the matching Orca workspace, Codex scheduled tasks show their clock, and sessions you archived in Claude Desktop start out archived.

Threadex is local. It makes no network requests, never changes another app's files, and never creates Git branches or worktrees.

## Install

You need Orca 1.4.278 or newer, on macOS. Linux should work but is untested; Windows isn't supported yet.

In Orca, open **Settings → Plugins → Add plugin → From a Git URL…**, paste

```
https://github.com/mnm-matin/threadex
```

and choose **Install**. Orca shows what the plugin can access before you approve it. Then open **Threadex** from the right sidebar.

## A quick tour

- **+** on a project starts a new chat there, with the same agent picker as Orca's own.
- **⋯** on a thread (or right-click) pins, renames, archives, marks it unread or starts a subthread.
- **⋯** on a project pins it, moves it, or puts it in a section.
- The three-line button changes how the list is grouped, sorted and filtered.
- To let agents start subthreads, open that menu and turn on **Let agents start subthreads**. Then ask an agent to "start a subthread to review the tests".

## Good to know

- Conversations from SSH or paired machines are listed, but open only on the computer that recorded them.
- Orca keeps one chat per conversation, so a conversation always opens in the workspace where Orca already holds its chat.
- Threadex relies on some Orca internals that aren't a published interface yet, so an Orca update can occasionally break something until Threadex catches up.

MIT licensed.

<details>
<summary><strong>For agents</strong>: detailed behaviour, data access, and development</summary>

### Using the sidebar

Click a project to fold it. **+** on a project or workspace opens an agent picker like Orca’s own, with the installed agents Orca can chat with and Orca’s default first; the new chat starts in that project’s existing folder. Threadex never creates a Git branch or worktree.

Clicking a thread opens its chat, then shows the chat’s workspace and selects its tab. Repeat clicks reuse the same chat. A conversation is listed under the project that contains the folder its agent recorded, in the workspace that holds its native chat when that workspace contains the folder. Orca keeps one chat per conversation, so a conversation whose chat lives in an unrelated workspace is listed under its recorded folder and still opens where Orca holds it. If no Orca project contains the folder, the first click adds it as an Orca **folder** project (`orca repo add --kind folder`) and opens the chat there.

Each row starts with the agent’s mark, read from the installed Orca so it matches Sessions & History; Threadex ships no logos. Conversations recorded in temporary folders or the home folder are collected in **Temporary folders** and **Home folder** at the bottom. Rows Orca cannot open in Chat are dimmed and explain why on hover. Which agents' history opens in Chat follows Orca's own adoption table, read from the installed Orca the same way. Times come from the newest message, because resuming a transcript rewrites its file.

A spinning arc means **Working**, a speech bubble means **Waiting for input**, and a warning triangle means **Needs attention**, **Failed** or **Stopped**. Completed children show a check. A chat that finishes while you are elsewhere gets an unread dot until you open it. A small clock marks a scheduled conversation; hover it to see **Scheduled task attached**, **Scheduled task paused** or **Scheduled task run**.

#### Thread and project actions

Hover or keyboard-focus a thread to reveal **⋯**, or right-click it.

- **Pin** adds a shortcut to **Pinned** while keeping the thread in its project. Pinned threads can be dragged into order.
- **Rename** changes the Orca chat title for a native local chat, and a sidebar-only title for a saved transcript.
- **Mark as unread**, **Copy** (title or session ID) and **Archive** apply to Threadex only. Claude Code sessions archived in Claude Desktop start out archived here. Codex removes archived sessions from Agent Session History, so they do not appear.
- **New subthread** starts a named chat under this one, in the same folder. Enter a task brief to start work immediately, or leave it empty for a blank chat.

A project’s **⋯** offers **Pin project**, **Move up**, **Move down** and **Move to section**. As in the Codex sidebar, **New section…** (in the sidebar options or a project’s **Move to section**) creates a named section that holds projects; a section’s **⋯** renames, reorders or deletes it, and deleting returns its projects to the main list. **Organize sidebar → Recents** lists every thread in one chronological list. Dragging a project header also reorders projects, which switches **Sort projects by** to **Manual order**.

#### Organizing and searching

The three-line button opens **Organize sidebar** (by project, folder, connection, workspace or agent, or one list), **Sort projects by**, **Sort chats by** (last message, creation time or name), **Show** (all, unread or archived) and **Display → Show timestamps**.

The magnifier searches titles and Orca’s local transcript index, as configured in Orca’s Agent Session History settings. Results open like any other thread. **Escape** closes search.

#### Named workspaces and Codex projects

Named Orca workspaces appear under their project with their own **+**. They play the role of Codex desktop projects that share one folder: a Codex thread filed under a Codex project goes to the Orca workspace with the same name, and scheduled chats that Codex filed nowhere go to a workspace whose name starts with “Recurring”.

### Subthreads started by an agent

A parent agent can start a subthread with a brief, or suggest one for you to start. This is off by default. To turn it on, open the sidebar options and choose **Let agents start subthreads**. Threadex then adds three links into its plugin folder and keeps them current across updates:

- `~/.local/bin/threadex`, the command agents run
- `~/.agents/skills/threadex` (Codex) and `~/.claude/skills/threadex` (Claude Code), the skill that tells agents how to use it

Anything you already have at one of those paths is left alone. Turning the option off removes the links again.

Then ask the parent agent to “start a subthread to review the tests”, or to “suggest a subthread”. A suggestion appears under the parent: click its title to read the brief, **Start** to launch it, or **×** to dismiss it. If Orca refuses a launch, **×** beside **Retry start** removes the task; a chat Orca did create stays under its parent.

`threadex new` and `suggest` accept `--agent` and `--model` for a particular reviewer, for example `threadex new --title "Review the sidebar" --agent claude --prompt "Check the sidebar against its requirements."`. The subthread receives only its brief; parent and subthread share the folder, not the conversation.

Subagents that Orca reports inside a chat appear under it with their last reported status.

### What it reads and writes

Threadex runs as a trusted worker with your user account’s access. It makes no network requests.

Through Orca’s plugin API it reads your projects, workspaces and agent status, and shows workspaces.

Orca’s plugin API has no calls for native chats or the full history listing yet. For those, the worker calls Orca’s local runtime socket with the session token Orca writes to `orca-runtime.json`, as Orca’s own CLI does. It lists Agent Session History, open chat tabs and automations, and create, reveal and select native chats. These runtime methods are not a published interface and can change between Orca versions.

It reads, and never modifies, these files that belong to other apps:

- the first line of each Codex transcript that has an Orca chat, for the folder the conversation started in;
- `.codex-global-state.json` and `sqlite/codex.db` in `CODEX_HOME` (default `~/.codex`), for Codex desktop project names and which threads have schedules;
- Claude Desktop’s `claude-code-sessions` records, for which sessions are archived.

It writes:

- its own database of subthread links, pins and view preferences, at `~/Library/Application Support/Threadex/library.sqlite3` (`$XDG_CONFIG_HOME/Threadex` or `~/.config/Threadex` on Linux), shared with the `threadex` command;
- with **Let agents start subthreads** on, the path of Orca’s executable in `runtime` beside that database, which the `threadex` command runs in Node mode;
- in Orca: new chats, a chat’s title when you rename it, and a folder project the first time you open a conversation recorded in an unregistered folder.

### Development

The plugin and the `threadex` command need nothing beyond Orca: both run on Orca's built-in Node runtime. Tested on Orca 1.4.278 to 1.4.282. Windows is unsupported because Threadex talks to Orca over a Unix socket.

```sh
orca plugin install .                            # from a checkout; add --approve <fingerprint> when Orca asks
orca plugin types .                              # writes .orca/types for the TypeScript check
orca plugin test . && orca plugin check . && orca plugin validate .
node --test test/*browser.cjs                    # panel in Chromium
```

The browser tests need `typescript` and `playwright-core` resolvable by Node and a local Chromium; set `CHROME_PATH` to choose the executable.

| Path | Role |
| --- | --- |
| `src/worker.ts` | Panel request handlers and Orca host calls |
| `src/model.ts` | `groupThreads`: places live chats and history into projects and workspaces |
| `src/navigation.ts` | Sections, sorting, pins and archive filters |
| `src/sidebar.ts`, `src/sidebar-menu.ts`, `src/panel.*` | The panel |
| `src/runtime.ts` | Orca runtime socket calls, data folders and the library database |
| `src/history.ts`, `src/schedules.ts` | Agent Session History listing, open tabs, schedules and the read-only extras |
| `src/open-chat.ts` | Opens, resumes and selects native chats |
| `src/library.ts`, `src/command.ts` | Subthreads, pins and preferences; the `threadex` command |
| `src/cli.ts` | Runs the Orca CLI |
| `tools/readme-screenshot.cjs` | Renders the README screenshots in `docs/` from made-up demo data |
| `companion/` | The `threadex` command's launcher (`threadex-cli`, run with Orca's executable in Node mode) and the skill |

[ORCA-SYNC.md](ORCA-SYNC.md) lists what Threadex copies from Orca and the Orca internals it calls, for updating after an Orca release.

</details>
