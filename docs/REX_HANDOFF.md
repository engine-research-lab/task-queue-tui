# Rex agent queue handoff

The installed tq symlink resolves to this checkout. No global agent configuration was changed. Restart old tq processes before using the new queue. Older builds can mistake new statuses for invalid JSON and move the file to a corrupt backup. Use an isolated TASKQUEUE_DB_PATH for testing.

## Working loop

See [the workflow](WORKFLOW.md). src/connect.ts discovers local Rex foreground agents and sends a token-bound prompt after user confirmation and process recheck. src/db.ts stores connections in a sibling .agents.json file under the task lock. Auto, single and demand modes rely on the agent following the prompt. No daemon or shell startup changes.

## Quick capture

The local Rex shortcut **Cmd+Shift+J** opens Quick Capture for the current terminal folder. It runs `tq capture` in that folder and stores the Rex session and block as the task origin. In tq, press **o** on a captured task to return to its source terminal. The action requires a local Rex terminal with a foreground working directory; remote Rex servers are rejected. The active setup is in `~/.config/rex/init.lua` and preserves the Leaf setup above it.

Use x in the queue, Enter to focus the selected assignment, f to approve, q to return. tq list prints full summaries. tq jump ID focuses a block. tq requeue ID releases an assignment without stopping its agent. Stop the old worker first. Ctrl-C cancels waiting in a shell. Agents may impose shell timeouts and need to retry. tq claim without --wait returns null if unavailable.

## Ownership and evidence

- src/agents.ts handles CLI, polling and Git root lookup. bin/tq.js preserves caller cwd. src/rex.ts checks REX_BLOCK against whoami and targets session and block IDs. TQ_REX_BIN overrides discovery.
- src/db.ts retains existing uncommitted normalization work. All operations lock and reload JSON. FIFO agent work is separate from manual focus. One running assignment per project and per block. Review releases the project. src/ui.ts polls the agents view.
- npm run typecheck and npm test passed including two simultaneous claim processes and quick capture origin. An isolated Rex action invocation wrote a task to its isolated database after preserving the inherited PATH. Real Rex confirmed the Cmd+Shift+J binding. No live user agents touched. No visible cross-session client switch verified.

## Next agent priorities

1. Test from an actual Codex or Claude conversation. Check inherited REX_BLOCK, PATH and shell timeout. Test recovery from shell timeouts and sandbox restrictions. Never inject text into arbitrary terminals based on idle screen heuristics.
2. Check cross-session desktop activation, moved and closed blocks. Show stale assignments and explicit recovery. Add claim generation tokens before automating retries. Ownership currently identifies a terminal, not a conversation. Local CLI approval is a convention, not an access boundary.
3. Improve project visibility, full result review, cancellation of ready tasks and blocked state. Test narrow widths and selection during refresh. Handle lock timeout in UI. Address backward compatibility before publishing. No remote routing or automatic worktree isolation yet.

Connect Agent was tested in an isolated Rex session with a compiled stand-in named codex. Confirmed prompt delivery, waiting claim, review, pause and disconnect. Discovery was then made asynchronous and the picker and controls rechecked. Real model behavior remains unverified.
