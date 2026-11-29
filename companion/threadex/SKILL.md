---
name: threadex
description: Start a subthread under the current Orca chat in the Threadex sidebar when the user asks for one, or suggest a subthread for the user to review and start. Use for a separate navigable chat in the same project.
---

When the user asks you to start or delegate a task in a subthread, run `~/.local/bin/threadex new --title "Review tests" --prompt "Review the changed tests in src/parser and identify missing cases."` from the parent Orca chat. Write a self-contained brief with relevant decisions or file paths. A subthread uses the parent’s agent and checkout. An empty subthread needs only the title.

When a particular reviewer is requested, add `--agent AGENT --model MODEL_ID` to `new` or `suggest`. Use the provider’s exact model ID. For an agy chat, the Orca agent is `antigravity`.

When asked to suggest a subthread for review, use `suggest` in place of `new` with a title and brief. The user can inspect it and click **Start** under the parent in Threadex. No agent runs until they start it. Tell them where to find the suggestion.

The command returns a session ID on a confirmed launch or a task ID for a suggestion or uncertain launch. To recover the latter, inspect its sidebar row and use **Start** or **Retry start**, or run `~/.local/bin/threadex start TASK_ID` if the user already asked to start it. Reusing the task ID preserves the original chat and first message.
