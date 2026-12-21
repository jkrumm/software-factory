/**
 * The procedure a lead follows for the `dependabot` finding: the open Dependabot pull requests of a repo, worked end to end
 * (read, fix, prove, merge, escalate) with one step that makes the next run cheaper. Pure text, like `upgrades.ts`'s
 * `procedureLines` for the `deps` refresh; the probe puts it on the finding.
 */
export function dependabotProcedure(): string[] {
  return [
    'Procedure (light seat; follow it in order; the pull requests above are the batch):',
    "1. Read before you edit, never from memory: for each pull request its review findings (the PR review agent's comments and the checks on it) and the upstream release notes of every bumped package through `/research`, one call per batch naming each package with both versions. Write the breaking and behaviour changes you met into the commit body, each with a source link.",
    "2. Fix on the pull request's own branch. On a `vite-plus` bump run `npm run deps:align-vite-plus` and then `npm install`. Drop a `package.json` override the bump has made unnecessary. Validate with `npm run validate`.",
    '3. Prove the combined state: rebase the branches onto main, open one throwaway draft pull request that holds all of them together and read its CI. Close that draft when the state is proven; it is never merged.',
    '4. Merge one by one with `gh pr merge <n> --rebase --admin --delete-branch`, and rebase the next pull request onto main after each merge, waiting for its checks. Never admin-merge a pull request whose CI is red.',
    "5. Escalate instead of merging when: a major whose migration goes past the bump; a change in the service's CARE writeback or Kafka behaviour; CI still red after two fix attempts; an advisory with no fixed version. Leave that pull request open with a comment giving the reason, then run `epx jira create --summary '<4-6 words>' --description '<why, bullets, Done when>' --sprint active --commit` and `epx jira transition <KEY> 'In Progress' --commit`, and name the Jira item on the pull request and in this Issue.",
    "6. Leave the process better than you found it, every run: a fix you made by hand that would recur goes where it stops recurring. A Dependabot grouping or cooldown problem goes to the repo's `.github/dependabot.yml`; a false positive or a missed rule of the PR review agent goes to an Issue in the agent's repo, against its `prompts/dependency.md`; a step of this procedure that was wrong or missing goes to `factory signal file --repo software-factory`, naming the step.",
    '7. Report: the ship lists per pull request what you changed and whether it merged or went to Jira, and a `Lessons` section naming what you changed or filed under step 6 (or that nothing recurred). Do not close this Issue by hand: the next pass reads green once no Dependabot pull request is open and heals it.',
  ]
}
