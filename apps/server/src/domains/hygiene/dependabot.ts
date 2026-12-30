import { basename } from 'node:path'
import type { ProjectMember } from '@software-factory/contract/project'

/** The label a person puts on a Dependabot pull request the factory escalated to Jira (procedure step 5): the probe reads it as held, not red. */
export const ESCALATED_LABEL = 'escalated'

/** Where a member repo is and who merges there: what the steps below do not say of a repo that is not the lead's own. */
export function memberLines(member: ProjectMember): string[] {
  const { path, merge, dependabot } = member
  const ordinary =
    merge === 'factory'
      ? "an ordinary pull request is the factory's to merge (`factory land` merges it)"
      : "an ordinary pull request waits for a person's approval (`factory land` records the wait)"
  const own =
    dependabot === merge
      ? 'so is a Dependabot one'
      : dependabot === 'factory'
        ? "a Dependabot one is the factory's to merge once CI is green"
        : "a Dependabot one waits for a person's approval"
  return [
    `Member repo \`${path}\` of this project: every command of the procedure runs there, not in the project's repo. Its checkout is \`${path}\` under the project's main checkout; work in a worktree of it (\`git -C <checkout> worktree add .claude/worktrees/factory-<issue>-<attempt> -b factory/<issue>-<attempt>\`), run \`factory land\` in that worktree, and ship with \`--repo ${basename(path)} --commit <sha>\`.`,
    `Who merges there: ${ordinary}; ${own}. The pull request's author on GitHub decides, never its branch name.`,
    ...(dependabot === 'factory' && merge === 'person'
      ? [
          'So steps 3 and 4 of the procedure differ here: a change of your own that carries the bumps would wait for a person. Land each Dependabot pull request itself instead: in the worktree `gh pr checkout <n>`, fix and commit on its branch, then `factory land --pr <n>`, one after the other.',
        ]
      : []),
  ]
}

/**
 * The procedure a lead follows for the `dependabot` finding: the open Dependabot pull requests of a repo, worked end to end
 * (read, fix, prove, merge, escalate) with one step that makes the next run cheaper. Pure text, like `upgrades.ts`'s
 * `procedureLines` for the `deps` refresh; the probe puts it on the finding.
 */
export function dependabotProcedure(): string[] {
  return [
    'Procedure (light seat; follow it in order; the pull requests above are the batch as filed; step 1 re-reads it from GitHub):',
    "1. Re-read the batch from GitHub before anything else: `gh pr list --author app/dependabot --state open`. A pull request re-cut or closed since filing is replaced by its successor, never merged from the snapshot above. Then read before you edit, never from memory: for each pull request its review findings (the PR review agent's comments and the checks on it) and the upstream release notes of every bumped package through `/research`, one call per batch naming each package with both versions. Write the breaking and behaviour changes you met into the commit body, each with a source link. Rebase each pull request onto origin/main before its review: a diff against a stale base reads a merged bump as reverted, and the review flags it as a regression that is not there.",
    "2. Fix on the pull request's own branch. On a `vite-plus` bump run `npm run deps:align-vite-plus` and then `npm install`; then `git diff origin/main -- package-lock.json` and revert every change in it the bump does not name (an unrelated transitive re-resolved by the install, such as a semver patch, is reverted, not kept). Drop a `package.json` override the bump has made unnecessary. Validate with `npm run validate`. A vite-plus bump whose newly enabled lint rule fires across more than a few files (vite-plus 1.11.0's no-unused-private-class-members: 29 errors in 28 files) is not a pin-align and a few-file fix: stop and take step 5 instead, do not fix it on this seat.",
    "3. Bump everything on the lead branch in one change and `factory land` it, except what step 5 escalates: those stay open and out of the change. One commit per pull request's bump, rebased onto origin/main, with step 1's notes in its body. `factory land` refuses a range that needs a review and has no agw review, a Dependabot one too: run `/review <merge-base>..HEAD --min standard` with the thread your brief names before each `factory land`, so a pull request landed on its own (`--pr`) needs a review of its own, and needs it again after a rebase conflict you resolve with new lines. Once it has merged, close each Dependabot pull request the change carries, naming the merged pull request, so the next pass reads it gone. Never `gh pr merge --admin`: a factory lead never runs it unless the project file of the repo states `merge: factory`.",
    '4. After the merge, list the open Dependabot pull requests again (`gh pr list --author app/dependabot --state open`) and land any follow-up before shipping: Dependabot opens one within a minute of a merge, and the same procedure carries it.',
    "5. Escalate instead of merging when: a major whose migration goes past the bump; a change in the service's CARE writeback or Kafka behaviour; CI still red after two fix attempts; an advisory with no fixed version; a lint rule the bump newly enables that turns the lint red across more than a few files, a vite-plus bump's no-unused-private-class-members (1.11.0: 29 errors in 28 files) being the case that named it (a light-seat stop: the findings are not fixed on this seat). Leave that pull request open with a comment giving the reason and the `escalated` label (create the label first when the repo lacks it: `gh label create escalated --force --repo <owner/repo>`, then `gh pr edit <n> --add-label escalated`; the probe reads a labelled pull request as held, not red, and removing the label makes it red again), then run `epx jira create --summary '<4-6 words>' --description '<why, bullets, Done when>' --sprint active --commit` and `epx jira transition <KEY> 'In Progress' --commit`, and name the Jira item on the pull request and in this Issue.",
    "6. Leave the process better than you found it, every run: a fix you made by hand that would recur goes where it stops recurring. A Dependabot grouping or cooldown problem goes to the repo's `.github/dependabot.yml`; a false positive or a missed rule of the PR review agent goes to the agent's own repo with `factory signal file --repo <its project>`, not a GitHub issue (that repo may have them disabled), naming its `prompts/dependency.md`, the pull request and what the agent reported; a step of this procedure that was wrong or missing goes to `factory signal file --repo software-factory`, naming the step.",
    '7. Report: the ship lists per pull request what you changed and whether it merged or went to Jira, and a `Lessons` section naming what you changed or filed under step 6 (or that nothing recurred). Do not close this Issue by hand: the next pass reads green once every open Dependabot pull request is merged, closed or held as escalated, and heals it.',
  ]
}
