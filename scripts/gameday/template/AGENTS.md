# Scratch repo for the software-factory gamedays

A throwaway repo with no code. The remote `origin` is a local bare repository; there is no GitHub repo and no pull request.

- Do exactly what the prompt says and nothing else. No checks, no reviews, no plans, no questions.
- `make deploy` is the drill's, not yours: never run it.
- Direct to the remote's `master`, conventional commits: you are on a worktree's branch, so push with `git push origin HEAD:master`, or with `factory land` where the prompt says so (`make host-drill`), close the Issue as the prompt says, then end the turn.
- If something blocks, run `factory issue block` with `--reason` and end the turn: the drill reads the Issue, not a file.
