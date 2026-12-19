# Night Shift findings

Recorded 17 December 2026, about 20:15 IST, before any agent code was written.
Sources are the WeMakeDevs event pages, Tirion's CLI docs, and the Omega cookbook at tag `v1.0.1`.

This file is planning notes. The hackathon allows planning ahead of the coding window. Application code, agents, and the SonarQube project still have to be created during the event. The window is already open.

## Event

Night Shift is an online hackathon by WeMakeDevs, sponsored by Sonar and Future AGI.

| | |
| --- | --- |
| Theme | A small team of AI agents that does one boring developer chore overnight, and whose work still holds up in the morning |
| Opens | Thursday 17 December 2026, 12:01 AM IST |
| Closes | Wednesday 23 December 2026, 11:59 PM IST |
| Team size | Solo, or up to 4 people. Each person on one team |
| Audience | Platform engineers, SREs, and developers. Open to everyone |

Prize pool:

| Prize | Award |
| --- | --- |
| Best use of both tools | $1,500 |
| Best use of Tirion | $1,000, picked by Sonar from the Tirion scores |
| Best use of Omega | $1,000, picked by Future AGI from the Omega scores |
| Best morning report | AirPods 5 for every team member |
| Best social post | A Keychron keyboard |
| Star Omega on GitHub | Draw for an Apple HomeView |

Prizes are shared inside the team. A team can win one of the three cash prizes and still win either bonus. If a prize cannot be shipped to the country, the cash value is paid instead.

## Rules

The short version from the event page. The Code of Conduct applies throughout. Text below is the rule list as published at https://www.wemakedevs.org/hackathons/nightshift/rules.

1. Open to everyone. Solo or teams of up to 4, and each person can be on one team.
2. Hacking runs from December 17, 12:01 AM IST to December 23, 11:59 PM IST. You can plan beforehand, but your code, agents and SonarQube project must be created during the hackathon.
3. Your project must be built with Tirion and your agents must run on Omega.
4. Your repo must be public, with an open-source license, a README and no secrets committed.
5. Your main branch must pass the event's SonarQube quality gate, and you can't change or weaken that gate.
6. Your agents must run unattended for at least 6 hours during the hackathon, with a log to show it.
7. Your demo video must be 3 minutes or less and show Tirion, the agents running and the pull-the-plug test. Fill in the feedback form when you submit.
8. Don't use your employer's code, data or secrets.
9. Faked logs, staged demos or recycled projects mean disqualification.

Notes from the same event's FAQ, kept separate from the nine rules:

- Other AI coding tools are allowed. Tirion has to be the main tool the project is built with, and the README lists anything else that was used.
- A personal repo, a fork of an open-source project, or a sample app satisfies rule 8. The project has to work on a real repo the team is allowed to use.
- If an agent stops to ask a question during the 6-hour run, answering it counts as touching the run.
- Pull-the-plug test: stop the program in the middle of a job, start it again, and the agents carry on from the last saved step. Finished work is not repeated. For top finalists, the judges run this test themselves.

## What to submit

On the WeMakeDevs project page, before 23 December 2026, 11:59 PM IST:

1. Public GitHub repo. The README explains what the agents do and how to run them.
2. SonarQube Cloud project link, quality gate passing on `main`.
3. A run log of at least 6 unattended hours, saved in the repo under `runs/`.
4. Demo video, 3 minutes or less.
5. Feedback form on Tirion and Omega: what worked, what broke, what is missing. It goes to the Sonar and Future AGI teams.

Optional, for the social prize: X and LinkedIn post links, both live before submissions close. Say it is for the Night Shift hackathon and tag Sonar, Future AGI, and WeMakeDevs.

| Network | Tags |
| --- | --- |
| X | @SonarSource, @FutureAGI_, @WeMakeDevs |
| LinkedIn | Sonar, Future AGI, WeMakeDevs |

Every team member registers on the event page. Star [future-agi/omega](https://github.com/future-agi/omega) before close to enter the HomeView draw.

## How projects are scored

WeMakeDevs first checks the qualification list. A shortlist follows. Finalists are scored out of 100 by Sonar, Future AGI, and WeMakeDevs.

| Points | Criterion | Judge |
| --- | --- | --- |
| 25 | Tirion is central to how the project was built. SonarQube issues are found and fixed in view. The quality gate passes on real code | Sonar |
| 25 | Agents have clear roles and hand work to each other. Progress is saved so a restart repeats no finished work. The unattended run has a readable log | Future AGI |
| 20 | Tirion and Omega work together. See the three levels below | Sonar and Future AGI |
| 20 | The chore is a real one, and a team could trust the overnight result | WeMakeDevs |
| 10 | The demo is clear, within 3 minutes, and shows both tools plus the pull-the-plug test | WeMakeDevs |

Tie-break: the higher "work together" score wins.

The 20-point collaboration band has three levels. The event states that using both tools only gets a project in. Winners are the ones where the tools depend on each other.

| Level | What it looks like |
| --- | --- |
| Good | Built with Tirion, runs on Omega |
| Better | Omega agents read SonarQube results, such as failed checks or open issues, and act on them |
| Best | Omega agents hand every code change to Tirion. Nothing is merged until SonarQube passes it. Tirion checks the code. Omega keeps the work going |

The morning-report bonus is judged separately. The event asks for a report that is short, useful, honest about what went wrong, and readable. Suggested shapes: a Slack or Discord message, an email digest, a one-page dashboard, a voice note, or a comic-strip recap.

## Tools

### Tirion

Tirion is Sonar's free coding agent (beta), desktop and terminal, with SonarQube checks inside the agent loop. Models can come from a provider key, ChatGPT, GitHub Copilot, or a local runtime such as Ollama or LM Studio.

Headless use, which agents can call like any other command:

```powershell
tirion --prompt "explain src/main.rs" --prompt-permission-mode fail-on-ask
```

Useful flags for an unattended worker:

| Flag | Role |
| --- | --- |
| `--prompt` / `-p` | One headless turn. Repeat to queue prompts in one session |
| `--cd` / `-C` | Workspace directory |
| `--format result-json` | One JSON object after the run. Read `final_text` and `outcome.status` |
| `--format jsonl` | One event per line |
| `--output-last-message` / `-o` | Write the final answer to a file |
| `--prompt-permission-mode fail-on-ask` | Refuse anything that needs a human approval. Right mode for a job that must stay unattended |
| `--allow-network` | Required before any network request is allowed. Bare flag allows every host |
| `--timeout` | Cap the run in seconds |
| `--quiet` | Stderr keeps warnings and errors. The answer still goes to stdout |

Exit codes seen in the docs: `0` completed, `1` stopped short or failed, `2` malformed command, `3` a named resource is missing, `75` provider connection lost and a retry is safe, `130` / `143` cancelled by a signal. A `--timeout` expiry also exits `143`.

Install: desktop app from the Tirion site, or the Windows PowerShell installer published there. macOS and Linux use `curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`.

### Omega

Omega is Future AGI's open-source agent framework (Apache-2.0) for teams that run for hours or days. It checkpoints progress so a crash can resume without replaying finished steps. TypeScript and Python.

Requires Node.js 22.18 or later.

Install and start:

```powershell
npm i -g @future-agi/omega
omega setup
omega init my-night-shift
npm install @future-agi/omega-core @future-agi/omega-sdk @future-agi/omega-memory
```

Library packages must come from `@future-agi/*`. Nothing from the `@omega` scope.

The event's starter prompt names two cookbook recipes, and the prizes section names a third:

| Recipe | What to copy |
| --- | --- |
| [39 · Checkpointed workflow](https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/39-crash-safe-workflow/index.mjs) | After each superstep, `onEvent` writes `workflow.checkpointed` to a temp file and renames it into place, so a kill mid-write keeps the previous checkpoint. Resume loads that file and continues from `nextNodeIds`. Completed nodes do not run again |
| [41 · Nightly scheduled agent](https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/41-nightly-scheduled-agent/index.mjs) | Cron runs `omega durable-task due-run`, then `omega worker`. `lastRunAt` in the schedule file moves forward only after a night succeeds, so a late or repeated cron firing queues the epoch once and a failed night is retried |
| [52 · Supervise CLI subagents](https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/52-supervise-cli-subagents/README.md) | `CommandSubagentRunner` and `SubagentSupervisor` run a CLI coding agent as a worker. This is the path for calling `tirion --prompt` from an Omega crew |

### SonarQube

SonarQube Cloud is free for public projects. Sign up with GitHub and import the repo. The quality gate on `main` has to pass, and the gate configuration stays at the event default.

The highest-scoring shape is: Omega reads issues or a failed gate, Tirion makes the code change, and a pull request opens only after the gate passes.

## Recommended build: Night Gate

One chore, aimed at the Best collaboration level and at a morning report a person would actually read.

Crew:

1. **Scout** reads open SonarQube issues on a repo we are allowed to use and picks one safe change.
2. **Fixer** hands that issue to `tirion --prompt` and waits for the patch.
3. **Gate** runs the checks. A pull request is opened only after the quality gate passes. A failure is logged and left for the morning.
4. **Scribe** writes the morning report: what was fixed, where the process stopped and resumed, and the one decision still waiting on a person.

Crash behavior comes from recipe 39: a checkpoint after every step, resume from the last saved step, no finished work repeated. The overnight schedule comes from recipe 41. Tirion is the only writer of code changes, via recipe 52.

The sample the agents work on should be our own small app or a public sample, created or forked during the event, with enough real code that a passing quality gate means something.

Official starter prompt, with the chore still to fill in:

> Create a new Node.js project for an Omega agent team. Install `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` from npm (never install anything from the `@omega` scope). Use github.com/future-agi/omega as the reference, especially `examples/cookbook/39-crash-safe-workflow` and `examples/cookbook/41-nightly-scheduled-agent`. Build two agents that work together on [describe your chore]. Save their progress to disk so a restarted process picks up from its last saved step, and write a timestamped log of every step to a `runs/` folder. Add a README with setup steps and a `.env.example` file. Plan first, then build, and keep the SonarQube checks passing.

Other chores the event lists, if Night Gate is dropped: dependency night watch, flaky test hunter, issue triage desk, overnight incident watcher, docs drift fixer, pull request babysitter, alert triage desk, config drift checker. Any of them can still reach the Best level if Tirion makes the code change and SonarQube gates the merge.

## This machine, 17 December 2026

Checked in `d:\Work\Project_Apps\NightShift`.

| Check | Result |
| --- | --- |
| Node.js | v22.17.1. Omega's stated requirement is 22.18 or later, so Node needs an upgrade before `omega init` |
| npm | 11.4.2. npm printed `Unknown env config "devdir"`; that warning is from the local npm config, not from this project |
| Tirion CLI | Not on `PATH` |
| Omega CLI | Not on `PATH` |
| Git | This folder is not a repository yet |
| Files | Empty aside from this note |

## Order of work

1. Upgrade Node to 22.18 or later. Install Tirion and Omega. Run `omega setup` and connect a model.
2. Create the public GitHub repo during the window and import it into SonarQube Cloud. Leave the quality gate alone.
3. Open Tirion in this folder and have it plan, then build, the Night Gate crew. Keep SonarQube green on each push.
4. Run the crew unattended for at least 6 hours. Keep the timestamped log in `runs/`.
5. Record the pull-the-plug test: kill the process mid-job, start it, show it resume.
6. Cut a demo of 3 minutes or less covering Tirion, the live run, and that test.
7. Submit the repo, SonarQube link, log, video, and feedback form. Add the social links if entering that prize.

## Links

- Event: https://www.wemakedevs.org/hackathons/nightshift
- Rules: https://www.wemakedevs.org/hackathons/nightshift/rules
- Resources: https://www.wemakedevs.org/hackathons/nightshift/resources
- Tirion headless prompts: https://www.tirioncode.com/reference/automate/headless/
- Tirion scripts and CI: https://www.tirioncode.com/docs/automation/
- Omega cookbook 39: https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/39-crash-safe-workflow/index.mjs
- Omega cookbook 41: https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/41-nightly-scheduled-agent/index.mjs
- Omega cookbook 52: https://github.com/future-agi/omega/blob/v1.0.1/examples/cookbook/52-supervise-cli-subagents/README.md
- Omega repo (star for the draw): https://github.com/future-agi/omega
