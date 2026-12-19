# loop-agents

A Claude Code mod that shows how many workflow agents are running, and what they're doing, in a line above the prompt.

Claude Code's agents chip under the prompt counts only the agents a chat starts itself, so while a workflow runs its own agents (builders, reviewers, verifiers) the chip can read "0 agents" even though work is going on. This mod fills that gap:

```
Loop: 3 agents running (Review) · 47 done · verify: sign export in Safari · manager: team play   [Hide]
```

- **Running**: agents a workflow has started that haven't answered yet, with the phase of the newest one.
- **Done**: agents that have answered, across the workflows still active.
- The newest three agents' labels, cut to fit.
- **Hide** tucks the line away for the rest of the session.
- **A timeline for each running workflow** on the line's right, one row per workflow: a segment per phase, the finished ones filled, the current one filling as it goes, and its name, the phase it's on and the estimated time left (`daily-loop · Build 3/5 · ~1h 10m left`). In the VS Code extension, the desktop app and the mobile apps it's a small drawing; in the terminal it's a row of characters.

### How the time left is estimated

Each run that finishes leaves a record of when every agent in it started. From those records, a phase's usual length is the median of how long it took over that workflow's last 10 runs, across all your projects. A stopped run counts only for the phases it got past. The time left is what remains of the current phase plus the usual length of each phase still to come. It reads `≥` when a phase to come has never finished before, `running long` once the current phase has gone past its usual length, and how long the run has been going (`25m in`) for a workflow that has never finished.

It shows up by itself the moment a workflow starts in the chat (and comes back after Hide when the next one starts), updates every 5 seconds, and shows only while a workflow in the current session is active. `/loop-agents` shows the line again after Hide (or hides it), without waiting for the next workflow. `/loop-agents show` and `/loop-agents hide` set it outright. A workflow that finishes or is stopped drops off at the next update, and an agent whose transcript hasn't changed in 10 minutes counts as gone, so a hung workflow doesn't linger either.

### Workflows inside workflows

A workflow can run another as a step (`workflow()` in its script), the way a build loop hires a review squad for one task. The child's agents count in the line like any other, its time belongs to the parent phase it runs in, and the timeline names it: `dolf-daily · Build 3/5 ▸ super-squad · ~4h left`. Once a run has started a child, its time left comes from past runs that ran the same child, since those phases run far longer; until then, from every run.

### The second shift

The second shift (`shift.mjs`) is a plain script, not a workflow, so it leaves no journal. The line reads its folder instead: `state.json` for the jobs, `shift.lock` for whether a shift is running, and the step logs in `logs/` for where each job is. Each running job counts as one agent and gets its own timeline, `second-shift trace-team-5-join (glm) · Build 1/4 · ~3h left`, with the steps Build, Test, Peer review and, for a task with a bench gate, Gate. Its time left comes from the step lengths of finished jobs of the same sort (gated or not). It shows in every session, whatever chat started the shift.

The folder is found by itself: any folder a shell command ran `shift.mjs` from is remembered, and the `second-shift` folder beside the session's project and the one under `~/Documents/WORK/disc-golf-prototypes` are always looked at. A job that has been going for more than 10 hours, or a shift whose lock is empty, counts as gone.

### Resync

The timeline takes a workflow's name and phases from the copy of its script the Workflow tool saves. A workflow launched from a script file (`scriptPath`) gets no such copy, so the line remembers the file when the launch happens, and for a run that was already going it finds the launch in the session's transcript. A run it can't place yet shows its run id and is looked for again every 30 seconds, so the same run mends itself once the path turns up.

`/loop-agents resync` starts the line over from disk for the runs going now: every journal read again, every run's name and phases looked up again, every past run's record read again (after any scan already going has finished), and the second shift's folder read again. It answers with what it found, for example `dolf-daily · Sweep 2/5 · ~3h left (name and phases from the file it was launched from; estimate from 4 past runs)`. Use it when the line looks wrong on a running workflow, such as after a workflow's script or this mod was updated mid-run.

## How it works

Each workflow keeps a journal beside the session's transcript (`<session>/subagents/workflows/wf_*/journal.jsonl`), with one line when an agent starts and one when it answers. The mod reads what each journal gained since the last poll, the folder listing for when each agent last wrote, the first line of each agent's transcript for when it started, and the script the Workflow tool saved for the run, for its name and phases (`<session>/workflows/scripts/`). For the estimates it reads finished runs' records (`<projects>/*/*/workflows/wf_*.json`) when a session starts and every 15 minutes, each one once, and keeps each phase's length in the plugin's store. It writes nothing else to disk and sends nothing over the network.

## Install

At the prompt of a terminal session:

```
/plugin marketplace add dinglestein/loop-agents
/plugin install loop-agents@loop-agents
```

From a shell:

```
claude plugin marketplace add dinglestein/loop-agents
claude plugin install loop-agents@loop-agents
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `dinglestein/loop-agents`, then Add plugin.

Needs a Claude Code version with mods (hooks modules), 2.1.330 or later.

## License

MIT, see [LICENSE](LICENSE).
