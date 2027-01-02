# How a change ships

A test runs when it can find something new, and a release leaves when somebody gains from it: work is checked small,
proven together and released together. Running every test for every change finds the same nothing again and again, and
releasing every change restarts the product for something nobody was waiting for.

This page holds the idea and the rules. The mechanics are in [loops](loops.md) (`batch` and `release`), and the keys are
in the [project file](project.md).

## What is live

As of 2 January 2027 these rules are on trial for 48 hours in this repo. The figures may move with the result; the idea
stays.

Each rule ends with one of four states:

- **live:** works today in every project that turned it on.
- **built, off until the trial is read:** the code is there, and no project uses it yet.
- **waits for the trial:** not done yet, and starts after the result.
- **being built:** an agent is on it now, whatever the trial says.

For the current state of each step, run `factory plan show software-factory/landing`.

## The four moments

A change lands when it reaches the default branch. A batch is one run of all tests over several landed changes.

| Moment | What runs | State |
|-|-|-|
| While building | The tests the change can break, run by the agent that makes it. | (live) |
| At landing | One quick check, meant to take under five minutes. In a project with a batch a pull request runs only the tests its change can break. | (live) |
| Together | All tests once, for about ten landed changes, or once the oldest has waited the project's longest wait. | (live) |
| Release | The newest commit that all tests passed on, on the project's timer. | (built, off until the trial is read) |

Until a project has the timer, the agent that landed a change also releases it, in some cases before all tests ran.
(live) Later the factory runs the quick check itself and pushes the change, with no pull request. (waits for the trial)

## A plan of 10 to 15 features

A plan can say `release: together`. Each step lands by itself and the next one builds on it, then all tests run once
after the last step and one release leaves. It never goes more than 24 hours without a full run: after that the normal
rules apply again. (being built)

## What leaves at once

Four things do not wait for the timer:

- An incident.
- A security fix.
- A change that had been taken back.
- A release somebody asks for (`factory deploy now <repo>`).

They still need all tests green on their commit, so in a project with a batch a full run starts for them at once.
(built, off until the trial is read)

## What a red does

A red is a failed check, test run or release.

| Where it is red | What happens | Who repairs | State |
|-|-|-|-|
| While building | The change goes no further. | The agent that makes it. | (live) |
| At landing | The change does not land, and everybody else goes on. | The agent whose change it is. | (live) |
| Together | The failed tests run again on the same commit. Green means chance: the run counts as passed and the flaky test gets its own repair. If still red, the change that broke it is looked for and named. | The agent that landed the named change. | (live) |
| Release | The release is taken back where the project has a way back, and that commit never leaves again. | The agents whose changes were in it. | (built, off until the trial is read) |

After 30 minutes without a repair, that agent is asked to take the change back; a change with a database migration is
repaired forward instead. Others keep landing for two hours, then only the repair may land. (live) The factory taking
the change back by itself comes later. (waits for the trial)

## The two ways of a project

A project works in one of two ways:

- **Together:** a batch for the tests and a timer for the releases, set by `batch` and `deploy.cadence` in its project
  file. (the batch is live; the timer is built, off until the trial is read)
- **Each:** the whole check takes under five minutes, so it runs before every landing, and nothing is bundled. (live)

Tests and releases are judged apart, so a project can bundle one and not the other. A project is "each" until its
measured figures say otherwise. `factory read landing` and the project's Setup view say for every project which way it
tests and releases, and why. A project over a limit states its reason in `shipping` in its project file. (live)

## Who keeps it

- **Files:** a daily check finds workflows that break the rules, such as a job with no time limit or a full run on every
  push; read `factory read project-hygiene <name>`. (live)
- **Minutes:** each day the project furthest over its target of CI minutes per landed change (`config/ci-targets.json`)
  gets a repair; read `factory read ci`. (live)
- **Figures:** the Throughput Manager, on the factory's team, judges whether batches run in time, a red is named, the
  default branch stays green and releases keep their timer; read `factory read landing`. (live)

## Exceptions

- Apple test suites run on hosted Macs, and all projects share about five of those at once, so they belong in the batch.
  (live where the project has a batch; the others wait for the trial)
- A project whose deploy is its only real test releases each change alone, because bundling would hide which change broke
  production. (live)
- A paused project gets no new work except a security fix, so there is nothing to bundle. (live)
