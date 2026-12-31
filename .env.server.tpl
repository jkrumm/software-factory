# Read only by scripts/launch.sh and deploy.sh's check_refs; clients (the CLI, verify, import, the gameday drill) never read it.
# Refs only the server needs, plus one literal non-secret setting (FACTORY_OTEL_ENDPOINT), copied as it is. Every ref here is optional: one that does not resolve is said once and the server starts without it.
# Hermes' filing bearer: POST /signals only, as owner:hermes. Must differ from every other token.
FACTORY_SIGNAL_TOKEN=op://mini/software-factory/FACTORY_SIGNAL_TOKEN
# The owner's delegate agent (the orchestrator): the owner's rights bar nine judgment routes (policy.ts), its own actor in the log. Must differ from every other token.
FACTORY_ORCHESTRATOR_TOKEN=op://mini/software-factory/FACTORY_ORCHESTRATOR_TOKEN
# Hermes: the owner's verbs bar a verdict, an Errand's approve and done, and the owner's read mark; recorded as owner:hermes. Must differ from every other token.
FACTORY_HERMES_TOKEN=op://mini/software-factory/FACTORY_HERMES_TOKEN
# The Iris server: `POST /v1/threads/say` alone, a memo of the owner's by its id. Iris reads the same ref. Must differ from every other token.
FACTORY_IRIS_CALLER_TOKEN=op://mini/software-factory/FACTORY_IRIS_CALLER_TOKEN
# The uptime count in the overview (Argo's Kuma snapshot), off without FACTORY_UPTIME_URL; FACTORY_UPTIME_URL is a non-secret setting in ~/.config/factory/env.
FACTORY_UPTIME_TOKEN=op://common/api/SECRET
# The capacity figures, spans and logs pushed to ClickStack (adapters/otel/, basalt-server's startTelemetry), off without the endpoint.
# A literal, not a ref: the host agent's loopback OTLP receiver on this machine (dotfiles docs/host-agent.md). It holds the ClickStack key and a disk queue, so a restart of ClickStack loses nothing; no secret here.
FACTORY_OTEL_ENDPOINT=http://127.0.0.1:4417
# The InstaBox API key of the `rented` step host (docs/operations.md "Steps off the mini"), off without a host of that kind.
FACTORY_INSTABOX_KEY=op://common/instabox/API_KEY
# The owner's questions on his phone (Iris): the factory's own caller token, off without it and without FACTORY_IRIS_URL (a non-secret setting in ~/.config/factory/env). Must be one of the tokens Iris's IRIS_DEVICE_TOKENS names.
IRIS_TOKEN=op://mini/software-factory/IRIS_TOKEN
