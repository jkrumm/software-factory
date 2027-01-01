# syntax=docker/dockerfile:1
# The image a lead runs in on a lead host (docs/plan/lh/plan.md), built by scripts/lead-kit.ts from stdin on the factory's
# step image (`BASE`: git, jq, make, shellcheck, bun, node and PostgreSQL are already there). No gh, agw or herdr-core. No
# browser either: Chromium's system libraries are, and a repo's own Playwright downloads the browser it pins into the cache. The CLI and the agent files are not in it: they are the kit, mounted from the host.
# Its tag is a hash of this file and the build arguments, so it is rebuilt only when one of them changes.
ARG BASE
FROM ${BASE}
ARG CLAUDE_VERSION
ARG MINI_HOME
ARG NODE_VERSION
ARG NODE_SHA256_AMD64
ARG NODE_SHA256_ARM64
ARG PLAYWRIGHT_VERSION
ARG ACTIONLINT_VERSION=1.7.12
ARG LEFTHOOK_VERSION=2.3.3
ARG UV_VERSION=0.13.15
USER root
RUN apt-get update && apt-get install -y --no-install-recommends fd-find imagemagick less openssh-client poppler-utils procps python3 ripgrep tmux unzip xz-utils \
 && ln -s "$(command -v fdfind)" /usr/local/bin/fd \
 && rm -rf /var/lib/apt/lists/*
RUN set -eu; case "$(dpkg --print-architecture)" in \
   amd64) node=x64 node_sum="$NODE_SHA256_AMD64" lint=amd64 hook=x86_64 uv=x86_64 \
     lint_sum=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8 \
     hook_sum=bea48e8c288466c8cd8a4dfbda120ccbab011c69d1b567f799f9f439f1df62f8 \
     uv_sum=0bfe1e1319fcf977189b2cae1e39de6525f9412714a580b5c6d209d03e7dceab ;; \
   arm64) node=arm64 node_sum="$NODE_SHA256_ARM64" lint=arm64 hook=arm64 uv=aarch64 \
     lint_sum=325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6 \
     hook_sum=d36fc356dc23507eff3f414906fa14a6a2c4a5a869ca2db971fcdf6d40150a20 \
     uv_sum=9c7ffc5ef480251577f6388ef1c09b5d717a61df5b23bdbd03ebf63ee9102767 ;; \
   *) exit 1 ;; esac; \
 get() { curl -fsSL -o "$1" "$2"; echo "$3  $1" | sha256sum -c -; }; \
 pkg="node-v$NODE_VERSION-linux-$node"; \
 get /tmp/node.tar.gz "https://nodejs.org/dist/v$NODE_VERSION/$pkg.tar.gz" "$node_sum"; \
 tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1 "$pkg/bin/npm" "$pkg/bin/npx" "$pkg/lib/node_modules/npm"; \
 get /tmp/actionlint.tar.gz "https://github.com/rhysd/actionlint/releases/download/v$ACTIONLINT_VERSION/actionlint_${ACTIONLINT_VERSION}_linux_$lint.tar.gz" "$lint_sum"; \
 tar -xzf /tmp/actionlint.tar.gz -C /usr/local/bin actionlint; \
 get /tmp/lefthook.gz "https://github.com/evilmartians/lefthook/releases/download/v$LEFTHOOK_VERSION/lefthook_${LEFTHOOK_VERSION}_Linux_$hook.gz" "$hook_sum"; \
 gunzip -c /tmp/lefthook.gz > /usr/local/bin/lefthook; chmod 755 /usr/local/bin/lefthook; \
 get /tmp/uv.tar.gz "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-$uv-unknown-linux-gnu.tar.gz" "$uv_sum"; \
 tar -xzf /tmp/uv.tar.gz -C /usr/local/bin --strip-components=1; \
 rm /tmp/node.tar.gz /tmp/actionlint.tar.gz /tmp/lefthook.gz /tmp/uv.tar.gz
# the libraries a headless Chromium loads, as the Playwright this repo pins lists them for this system
RUN npx --yes "playwright@$PLAYWRIGHT_VERSION" install-deps chromium && rm -rf /root/.npm /var/lib/apt/lists/*
# Ubuntu's own user holds uid 1000, which the host's folders belong to
RUN userdel -r ubuntu 2>/dev/null || true; groupadd -g 1000 lead && useradd -m -u 1000 -g 1000 -s /bin/bash lead
# the mini's home path (the kit passes it), so an absolute path a rule or a skill names resolves here too
RUN set -eu; if [ -n "$MINI_HOME" ] && [ "$MINI_HOME" != /home/lead ]; then \
  mkdir -p "$(dirname "$MINI_HOME")"; ln -s /home/lead "$MINI_HOME"; fi
USER lead
WORKDIR /home/lead
# the mount points, made as the user's: docker would make a missing parent as root's
RUN mkdir -p .claude account/projects SourceRoot
RUN bash -o pipefail -c 'curl -fsSL https://claude.ai/install.sh | bash -s "$0"' "$CLAUDE_VERSION"
ENV PATH=/factory/kit/bin:/home/lead/.local/bin:$PATH
ENV DISABLE_AUTOUPDATER=1 CLAUDE_CONFIG_DIR=/home/lead/account
# browsers stay in the host's cache, shared by its leads; no lead's install removes another's
ENV PLAYWRIGHT_BROWSERS_PATH=/factory/cache/ms-playwright PLAYWRIGHT_SKIP_BROWSER_GC=1
ENTRYPOINT []
CMD ["bash"]
