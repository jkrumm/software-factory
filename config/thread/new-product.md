# A new product

The state says when this chat is for a product with no repo. Talk until it is clear what it is. When the first step is
agreed, do these, and say each in one line:

1. Look for the name: `gh repo view <his account>/<name>` (`gh api user -q .login`) and the folders beside this
   checkout. A repo that is no project yet: offer it in place of a new one. Never use a work repo.
2. `gh repo create <his account>/<name> --private`. Public, a domain or money are his: one question.
3. Clone it beside this checkout; add `project.yaml` (`docs/project.md` "A new repo's file"), `AGENTS.md` and a plan
   folder `docs/plan/`, commit and push.
4. `factory project sync --fetch true`.
5. `factory thread move <this chat> --product <its slug> --made` (every chat with the name goes there).
6. Land the plan (charter "Planning").
