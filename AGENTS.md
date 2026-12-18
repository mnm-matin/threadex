# Threadex

Threadex is an Orca right-sidebar plugin, written in TypeScript. It lists agent threads the way the Codex app does, and lets agents start, nest and archive subthreads that report back to their parent, like Claude Desktop's side sessions.

## Where things are

| Path | What it holds |
|---|---|
| `src/worker.ts` | The plugin worker: reads Orca's state and history and answers the panel's requests |
| `src/model.ts`, `src/navigation.ts`, `src/agent-marks.ts` | Rows, grouping and ordering. The panel bundles these too, so they must not import `node:` modules. |
| `src/sidebar.ts`, `src/panel.html`, `src/panel.css` | The panel |
| `src/history.ts` | Orca's history, plus read-only data from Codex, Claude Desktop and Antigravity |
| `src/command.ts`, `src/library.ts`, `src/relay.ts` | The `threadex` command and the subthread relay. Orca's Node loads these directly, so use erasable TypeScript only, with `import type` for types. |
| `companion/` | The `threadex-cli` launcher and the `threadex` agent skill |
| `ORCA-SYNC.md` | Everything copied from or called in Orca, Claude Desktop and Codex, and what would replace it |

## Checks

- `orca plugin test .` runs the unit tests.
- Run each browser test with `NODE_PATH=<folder with playwright and typescript> node test/<name>-browser.cjs`.
- Then run `orca plugin check .` and `orca plugin install .`. Afterwards `~/.local/bin/threadex` must point at the newest build in Orca's plugin folder.

## Rules

- This repository is public. Tests, fixtures, comments and docs use made-up data only. Never copy a real conversation's title, session or chat ID, file path, host name or person's name into the code, even when it is the case you are debugging. Describe the case in neutral terms instead.
- Match the Codex app and Claude Desktop for sidebar behaviour and wording, and match Orca wherever Orca already does the same thing.
- Prefer Orca's plugin API. Any other use of Orca (internal methods, copied code, file layouts) gets an entry in `ORCA-SYNC.md` that says what would replace it. Once Orca provides that, remove the workaround.
- Data from Codex, Claude Desktop and Antigravity is read-only. Never write to it.
- Keep the code small, and delete code that is no longer needed.
- Don't install a second, development copy of the plugin. Its worker relinks the `threadex` command.
