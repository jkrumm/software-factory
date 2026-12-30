# The scratch repo's deploy, for the drill's deploy-killed case: with DRILL_DEPLOY_SLEEP set it sleeps that many seconds
# (a deploy that never ends, held under `factory deploy-lock` until the drill kills it); without, it deploys nothing.
.PHONY: deploy check
# `factory land` runs it on a rebased head.
check:
	@true

deploy:
	@if [ -n "$$DRILL_DEPLOY_SLEEP" ]; then sleep "$$DRILL_DEPLOY_SLEEP"; else echo "nothing to deploy"; fi
