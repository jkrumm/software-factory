#!/usr/bin/env bun
/**
 * Makes the rented step host what the factory expects of it, and makes it again after a loss (docs/operations.md "Steps
 * off the mini"): the one machine of its name from the agent-browser template, docker's classic image store on /data, docker restarted
 * after a boot that showed it fewer CPUs than the machine has. Never a second machine: where the account holds one of
 * another name, it stops. Run from the checkout on the mini:
 * `secrets-run run --env-file=.env.server.tpl -- bun scripts/instabox-setup.ts [ssh-alias]`
 */
import { homedir } from 'node:os'
import { helperEnv, runHelper } from '../apps/server/src/adapters/intake/process.ts'
import { instaboxApi } from '../apps/server/src/adapters/remote/instabox-api.ts'
import { rentedAccess } from '../apps/server/src/adapters/remote/instabox-ssh.ts'
import { viaSh } from '../apps/server/src/adapters/remote/trim.ts'
import type { Result } from '../apps/server/src/kernel/result.ts'
import { RENTED_MACHINE } from '../apps/server/src/kernel/step-hosts.ts'

const TEMPLATE = 'agent-browser'
const SETUP_TIMEOUT_MS = 600_000
const WAIT_MS = 300_000

/** The machine's whole `/etc/docker/daemon.json`. */
const DAEMON_JSON = '{"data-root":"/data/docker","features":{"containerd-snapshotter":false}}'

/** Run on the machine, each part written so that a second run changes nothing. */
export const SETUP_SCRIPT = `set -eu
sudo mkdir -p /data/docker /etc/docker /etc/systemd/system/docker.service.d
# the mini copies a step's files back with rsync, which the template leaves out
command -v rsync >/dev/null || { sudo apt-get update -qq && sudo apt-get install -y -qq --no-install-recommends rsync && sudo apt-get clean && sudo rm -rf /var/lib/apt/lists/*; }
printf '[Unit]\\nRequiresMountsFor=/data\\n' | sudo tee /etc/systemd/system/docker.service.d/data.conf >/dev/null
# containerd's own data goes there too: left at its default it sits on the small root disk
sudo mkdir -p /data/containerd /etc/systemd/system/containerd.service.d
printf '[Unit]\\nRequiresMountsFor=/data\\n' | sudo tee /etc/systemd/system/containerd.service.d/data.conf >/dev/null
# docker's classic store keeps a layer once, unpacked; containerd's keeps the compressed copy beside it, and the step
# images of two projects do not fit this disk that way (issue 13917). Changing the store or its place drops every image
want='${DAEMON_JSON}'
rooted() { grep -q '^root = "/data/containerd"' /etc/containerd/config.toml; }
have=$(cat /etc/docker/daemon.json 2>/dev/null || true)
if [ "$have" != "$want" ] || ! rooted; then
  case "$have" in ''|'{"data-root":"/data/docker"}'|"$want") ;; *) echo 'an unknown /etc/docker/daemon.json is there: change it by hand' >&2; exit 1 ;; esac
  rooted || ! grep -q '^root' /etc/containerd/config.toml || { echo 'containerd has another root: set it by hand' >&2; exit 1; }
  if sudo systemctl is-active --quiet docker.service; then
    running=$(sudo docker ps -q)
    [ -z "$running" ] || { echo 'a step is running on the machine: run this again when it has ended' >&2; exit 1; }
  fi
  sudo systemctl stop docker.socket docker.service containerd.service
  sudo rm -rf /var/lib/docker /var/lib/containerd /data/docker /data/containerd
  sudo mkdir -p /data/docker /data/containerd
  rooted || sudo sed -i '1i root = "/data/containerd"' /etc/containerd/config.toml
  # last: an interrupted run leaves the old file, so the next one wipes again
  printf '%s\\n' "$want" | sudo tee /etc/docker/daemon.json >/dev/null
  sudo systemctl daemon-reload
  sudo systemctl start containerd.service
fi
sudo tee /etc/systemd/system/factory-docker-cpus.service >/dev/null <<'UNIT'
[Unit]
Description=Restart docker when it sees fewer CPUs than the machine has
After=docker.service
[Service]
Type=oneshot
ExecStart=/bin/sh -c '[ "$(docker info --format "{{.NCPU}}")" -ge "$(nproc)" ] || systemctl restart docker'
UNIT
sudo tee /etc/systemd/system/factory-docker-cpus.timer >/dev/null <<'UNIT'
[Unit]
Description=Look at docker's CPUs once the machine has all of them
[Timer]
OnBootSec=60
[Install]
WantedBy=timers.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now factory-docker-cpus.timer
sudo systemctl start docker.service factory-docker-cpus.service
rm -rf /data/bench
docker info --format 'docker: {{.NCPU}} CPUs, {{.Driver}} store, data in {{.DockerRootDir}}'
df -h / /data`

const must = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.detail)
  return result.value
}

async function main(alias: string): Promise<void> {
  const key = process.env.FACTORY_INSTABOX_KEY?.trim()
  if (!key) throw new Error('FACTORY_INSTABOX_KEY is not set: run it through secrets-run (see the file head)')
  const api = instaboxApi({ key })
  let machine = must(await api.find(RENTED_MACHINE))
  if (machine === null) {
    if (must(await api.any()))
      throw new Error(
        `the account holds a machine of another name, and it takes no second one: none named ${RENTED_MACHINE}`,
      )
    must(await api.create(RENTED_MACHINE, TEMPLATE))
  }
  const until = Date.now() + WAIT_MS
  let resumed = false
  while (machine?.state !== 'running') {
    if (Date.now() > until) throw new Error(`${RENTED_MACHINE} did not come up: ${machine?.state ?? 'not listed'}`)
    if (!resumed && (machine?.state === 'suspended' || machine?.state === 'stopped')) {
      must(await api.resume(machine.id))
      resumed = true
    }
    await Bun.sleep(5000)
    machine = must(await api.find(RENTED_MACHINE))
  }
  const access = rentedAccess({ home: homedir(), alias })
  must(await access.keep(machine.id, must(await api.connect(machine.id, must(await access.publicKey())))))
  const done = await runHelper(
    ['ssh', '-o', 'BatchMode=yes', alias, viaSh(SETUP_SCRIPT)],
    SETUP_TIMEOUT_MS,
    helperEnv(),
  )
  process.stdout.write(done.stdout)
  if (done.exit !== 0) throw new Error(`the setup on the machine failed (exit ${done.exit ?? 'timeout'})`)
}

if (import.meta.main) await main(process.argv[2] ?? 'factory-instabox')
