# Using tq with a Rex agent

Open `tq` in your project folder. Keep your existing agent open in another Rex terminal in the same Git worktree. Outside Git, use the same folder in both terminals.

## Capture a task from the current terminal

Press **Cmd+Shift+J** in a local Rex terminal, enter a short reminder, and submit it. tq saves the task to the personal queue for that terminal's project and remembers its source session and block. In the queue, press **o** on the task to return to its source terminal.

You can also run `tq capture "task text"` in the project terminal. Capture needs a local Rex shell to record a source link; without Rex, tq still saves the task to the current project's queue.

## 1. Queue a task

From the main queue, press **x** to open Agents. Press **a**, type a task, then press **Enter**.

> Fix the sidebar resize bug. Check that the width survives a restart and run the relevant tests.

The task appears as **READY**. Pressing **a** from the main queue instead creates a personal task.

## 2. Connect an existing agent

Press **c** from the queue or Agents. Choose a local terminal agent such as omp, Pi, Codex or Claude in the same project and press **Enter**. Press **r** to refresh if it’s missing.

| Mode | What happens |
| --- | --- |
| Auto-pickup | Wait for work, submit it for review, then repeat. |
| Single task | Wait for one task and disconnect after submission. |
| On demand | Wait for a specific assignment. In Agents select a READY task, press **c**, select the linked agent and press **a**. |

Choose a mode and press **Enter**. Check that the selected agent is idle with an empty prompt, then press **y**. This sends one instruction to that terminal. **Unknown** means Rex has no readiness signal. The picker also lists other foreground programs. Confirm only an interactive agent that can run shell commands and follow the queue instructions.

Press **c** to check progress. **Sent** means the agent hasn’t checked in yet. **Waiting** means it has polled the queue recently. If you see **check agent**, press **Enter** on the linked terminal to inspect it. The agent may need permission to run tq or its command may have timed out.

Use **p** to pause or resume future claims and **d** to disconnect. Neither stops work already in progress. Press **Esc** to return to Agents.

## 3. Check progress and approve

Use **↑** and **↓** to select a task in Agents.

| Status | What to do |
| --- | --- |
| **READY** | Wait for an agent in the same project to claim it. |
| **RUNNING** | Press **Enter** to focus the agent’s Rex block. |
| **REVIEW** | Check the result. Press **f** to approve and move it to history. |

The agent can pick up another task while you review. Press **q** to return to the main queue, then **h** to see completed tasks.

## If an agent stops

Run `tq list` to find the task ID and full summary. Once you know the original agent has stopped working on it, run `tq requeue ID` to make it available again. Requeuing does not stop the original agent.
