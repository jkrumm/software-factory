# syntax=docker/dockerfile:1
# The step image of `e2e` (project.yaml steps): the pinned Playwright image, which holds the browsers the suite drives, at
# the version of @playwright/test (scripts/e2e-image.test.ts keeps the two the same), with what `make e2e` needs on top:
# git and make, the bun of packageManager, and the PostgreSQL 16 server binaries, since each worker boots a private
# cluster (basalt-server/test reads PG_BIN_DIR). Node is the image's own.
FROM mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5
ARG BUN
# the package's default cluster would be created at build time: no step reads it
RUN mkdir -p /etc/postgresql-common && echo "create_main_cluster = false" > /etc/postgresql-common/createcluster.conf
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git make unzip postgresql-16 \
 && rm -rf /var/lib/apt/lists/*
RUN case "$(uname -m)" in x86_64) arch=x64 ;; aarch64) arch=aarch64 ;; *) exit 1 ;; esac \
 && curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v$BUN/bun-linux-$arch.zip" \
 && unzip -q /tmp/bun.zip -d /tmp && mv "/tmp/bun-linux-$arch/bun" /usr/local/bin/bun && ln -s bun /usr/local/bin/bunx \
 && rm -rf /tmp/bun.zip "/tmp/bun-linux-$arch"
ENV PG_BIN_DIR=/usr/lib/postgresql/16/bin
ENV PATH=/usr/lib/postgresql/16/bin:$PATH
# a step's container has CI=true, which alone would give the run one worker (tests/e2e/playwright.config.ts): two, as a
# shard in ci.yml has
ENV E2E_WORKERS=2
# its few cores are slower than the mini's, and the host's load does not show it: every wait is twice as long (tests/scenarios/patience.ts)
ENV TEST_PATIENCE=2
