# Night Gate

An overnight crew of agents for one boring chore: clear one safe SonarQube issue and bump one
outdated or vulnerable npm package in a target repo, hand every code change to
[Tirion](https://www.tirioncode.com), and open a pull request for review only after the SonarQube
quality gate passes. A morning report says what happened, honestly.

Built for the WeMakeDevs **Night Shift** hackathon. The agents run on
[Omega](https://github.com/future-agi/omega) (`@future-agi/omega-core`, `-sdk`, `-memory`).

## Agents & Tools

- **Scout & Scribe**: Two model-driven Omega agents using `xai:grok-4` that pick issues and write reports.
- **Tirion**: The only tool allowed to write code.
- **SonarQube**: Used for PR analysis and quality gate decisions.

Run the system with:
```bash
npm run watch -- --hours 6.5 --interval 40
```

Other AI tools used: **Omega** + Grok model.

## The crew

One Omega workflow with a checkpoint after every step. Two desks are model-driven Omega agents; the rest are
deterministic code, and Tirion is the only writer of code.

| Desk | Kind | Job |
| --- | --- | --- |
| Scout | scan step, **agent**, validating step | Reads open SonarQube issues and filters the safe ones (small effort, not in tests, not a duplication). The Scout agent picks one with a short reason. Its pick is accepted only if it is one of the candidates, otherwise the best-ranked one is used |
| Supply | code | Runs `npm audit` and `npm outdated` in the target repo and picks one bump |
| Fixer | code + Tirion | Hands each change to `tirion --prompt` and commits on a `nightshift/<run>` branch |
| Gate | code | Runs the tests, pushes, opens a **draft** PR, and waits for the SonarQube quality gate on that PR |
| Closer | code + Tirion | On a red gate, gives Tirion one more attempt. Marks the PR ready for review only when the gate is green |
| Scribe | **agent** + code | The Scribe agent writes a short honest summary from the run facts. The report's factual sections come from the saved state, so the model cannot invent outcomes |

If the model errors, times out or answers badly, the agents fall back to deterministic behaviour and the log says
so. A flaky model never fails the night. With `OMEGA_MODEL` empty, both always fall back.

Tirion runs as a CLI subagent under Omega's `SubagentSupervisor`, with `--prompt-permission-mode fail-on-ask`
so it never waits for a human.

## Crash safety (the pull-the-plug test)

- After every step the Omega checkpoint is written to `runs/checkpoint.json` through a temp file and a rename,
  so a kill mid-write keeps the previous checkpoint.
- `npm run resume` (or `npm run auto`) continues from the last saved step. Finished desks are not run again.
- Only the step that was in flight at the kill runs again. Each desk is built for that: Fixer rebuilds its branch
  from the base, Gate finds the PR it already opened.
- Omega prints a warning that tool calls re-run on resume because no durable tool journal is configured. That is
  the in-flight step above, and is expected.
- A step that fails does not overwrite the last good checkpoint, so the next night retries from that step.
- Every step appends a timestamped line to `runs/night.log` and `runs/night.jsonl`.

## Setup

Needs Node 22.18 or later, [Tirion](https://www.tirioncode.com) signed in on this machine, and a local clone of the
target repo (the sample app, `nightshift-target`).

```
npm install
copy .env.example .env     # then fill it in; never commit .env
```

You need: a SonarQube Cloud token, a GitHub token that can open pull requests on the target repo, an
`OMEGA_STORE_KEY` (the command to make one is in `.env.example`), and, for the agents, an `OMEGA_MODEL` such as
`gemini:gemini-2.5-flash` with that vendor's API key. The target repo must run the SonarQube scan
on pull requests (its workflow does).

Unattended Tirion runs with `--prompt-permission-mode fail-on-ask`, so anything it would have to ask about fails. The package
step needs `npm install` and `npm test`, which the crew allows for that step only with `--allow-network`, plus three narrow
rules in Tirion's Local settings for the target workspace
(`$TIRION_HOME/workspaces/<target-workspace>/config/local-settings.toml`):

```toml
[permissions]
allow = ["NetCommand(npm test *)", "NetCommand(npm install *)", "NetCommand(git status *)"]
```

## Run

```
npm run start      # a fresh run
npm run resume     # continue the saved run
npm run auto       # resume if unfinished, otherwise start fresh
npm run status     # show the next step in the saved checkpoint
npm run schedule   # one cron firing: run tonight's night only if it is due (see below)
npm run watch -- --hours 6 --interval 40   # the long unattended run: one cycle every 40 minutes for 6 hours
```

### Nightly schedule (cookbook 41, adapted)

`npm run schedule` calls `omega durable-task due-run` with `nightly.schedule.json`. A night is queued at most once, an
unfinished run is resumed first, and `lastRunAt` moves forward only after a night succeeds, so a late or repeated
firing never double-runs and a failed night is retried. We use only `due-run`: `omega worker` drains a model agent
spec, not our JavaScript workflow. Register `scripts/nightly.ps1` with Task Scheduler (the command is in the file).
The schedule file is rewritten as nights succeed, so commit it only deliberately.

### Long run

`npm run watch` runs one crew cycle per interval until the window ends. It resumes an unfinished cycle first, skips issues
already attempted, writes a heartbeat line to `runs/night.log` between cycles, and keeps its window in `runs/watch.json`, so a
restarted watcher continues the same window. At the end it writes `runs/watch-summary.md`. An idle cycle (nothing left to fix)
does not end the window; add `--stop-when-idle` to stop at the first one.

## Test

```
npm test
npm run coverage
```

The tests run the whole crew against fakes, including a crash mid-run followed by a resume that proves Scout
and Supply are not repeated.

## Known limits

- Omega warns that tool calls re-run on resume. Our steps are written for that: Scout and Supply results are saved
  and never repeated, and the Gate looks for an existing PR for the branch before opening one. A crash in the middle of
  a Tirion call can repeat that one call.
- The SonarQube PR analysis can arrive late. The gate poll then times out, the PR stays draft and the report says so.
- The model agents are advisory. Without a model, or with a bad key, the crew runs on its deterministic fallbacks.
- The target must have safe issues left. With nothing to fix, a cycle does nothing and `watch` stays alive, writing
  heartbeats until the window ends (`--stop-when-idle` makes it stop at the first idle cycle instead).
- Supply and Scout remember what they have attempted (`pkg:<name>@<version>` and the issue key), so an unmerged pull
  request is not opened a second time. Reset `runs/` to forget them.

## Verified live, and what is not

Checked against real Tirion, GitHub and SonarQube Cloud on 19-20 December 2026 (the logs are in `runs/`):

- a full cycle: Scout picks, Tirion commits, a draft PR opens, SonarQube analyses the PR, the gate is read, and the PR is
  marked ready only when the gate is green;
- the red-gate path (the gate timed out): one more Tirion attempt, the PR stays a draft, the report says so;
- pull the plug, twice (`scripts/pull-the-plug.ps1 -At fixer` and `-At gate`): the resumed run did not repeat finished
  desks and opened no duplicate PR;
- an 18-minute `watch` window with two cycles;
- this repository's own SonarQube finding (S8786) was fixed by headless Tirion and the gate is green.

- the model-driven Scout and Scribe on a real model (`xai:grok-4`), and with a deliberately wrong key, where both fell
  back and the workflow still succeeded (`node --env-file=.env scripts/agents-check.mjs [--bad-key]`).

Verified live: full 6.5-hour unattended run (7 cycles) with Scout and Scribe on xai:grok-4, multiple real-model cycles, and the pull-the-plug recovery test.

Other AI tools used while building: Tirion is the main tool; the commit history shows the rest.

## License

Apache-2.0.
