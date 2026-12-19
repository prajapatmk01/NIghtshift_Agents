# Night Gate

An overnight crew of agents for one boring chore: clear one safe SonarQube issue and bump one
outdated or vulnerable npm package in a target repo, hand every code change to
[Tirion](https://www.tirioncode.com), and open a pull request for review only after the SonarQube
quality gate passes. A morning report says what happened, honestly.

Built for the WeMakeDevs **Night Shift** hackathon. The agents run on
[Omega](https://github.com/future-agi/omega) (`@future-agi/omega-core`, `-sdk`, `-memory`).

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
restarted watcher continues the same window. At the end it writes `runs/watch-summary.md`.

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
- The target must have safe issues left; when none remain the crew stops early and says so.

## What is not verified yet

- A real Tirion call from inside the crew, a live SonarQube gate read, and a real overnight run have not been done.
  Everything so far is tested with fakes and scripted models.
- Other AI tools used while building: Tirion is the main tool; the commit history shows the rest.

## License

Apache-2.0.
