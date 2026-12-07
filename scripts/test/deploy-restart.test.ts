import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DEPLOY = join(import.meta.dir, '..', 'deploy.sh')

/**
 * Sources deploy.sh (which runs nothing then), replaces the launchd-facing steps with stubs and runs `restart_until_healthy`.
 * `healthyOn` is the attempt (1-based) at which the stub service answers; 0 never.
 */
async function restart(healthyOn: number, attempts: number): Promise<{ code: number; out: string; err: string }> {
  const script = `
    source "${DEPLOY}"
    n=0; stops=0
    start_service() { n=$((n + 1)); return 0; }
    wait_healthy() { (( ${healthyOn} > 0 && n >= ${healthyOn} )); }
    stop_service() { stops=$((stops + 1)); return 0; }
    tail_logs() { :; }
    restart_until_healthy /rel aaaa 5; rc=$?
    echo "starts=$n stops=$stops"
    exit $rc`
  const proc = Bun.spawn(['bash', '-c', script], {
    env: { ...process.env, RESTART_ATTEMPTS: String(attempts), RESTART_PAUSE_SECS: '0' },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out: out.trim(), err }
}

describe('restart_until_healthy', () => {
  test('a release healthy at once is started once', async () => {
    const { code, out } = await restart(1, 3)
    expect(code).toBe(0)
    expect(out).toBe('starts=1 stops=0')
  })

  test('a start that fails once (a lock timeout) is stopped and started again', async () => {
    const { code, out, err } = await restart(2, 3)
    expect(code).toBe(0)
    expect(out).toBe('starts=2 stops=1')
    expect(err).toContain('attempt 1 of 3')
  })

  test('a release that never answers is tried RESTART_ATTEMPTS times, then fails', async () => {
    const { code, out } = await restart(0, 3)
    expect(code).toBe(1)
    expect(out).toBe('starts=3 stops=2')
  })
})

/**
 * A real process tree in the shape launchd runs: a wrapper, the server below it in a process group of its own, and a child
 * of the server. launchctl is a stub: the job is the wrapper's pid, and `bootout` unloads it and sends the server TERM,
 * which a `stubborn` server ignores and a `late` one answers by starting one more child before it ends. Runs `stop_service` with `max` seconds and ends the tree afterwards.
 */
async function stop(max: number, server?: 'stubborn' | 'late'): Promise<{ code: number; out: string; log: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'deploy-stop-'))
  await Bun.write(
    join(dir, 'server.sh'),
    `${server === 'stubborn' ? "trap '' TERM" : ''}
${server === 'late' ? `trap 'sleep 30 & echo $! > "$1/late"; sleep 1; exit' TERM` : ''}
sleep 30 & echo $! > "$1/child"
wait`,
  )
  await Bun.write(
    join(dir, 'wrapper.sh'),
    `set -m
bash "$1/server.sh" "$1" & echo $! > "$1/server"
wait`,
  )
  const script = `
    source "${DEPLOY}"
    dir="${dir}"
    (bash "$dir/wrapper.sh" "$dir" >/dev/null 2>&1 & echo $! > "$dir/wrapper")
    while [[ ! -s "$dir/child" || ! -s "$dir/server" ]]; do sleep 0.05; done
    loaded() { [[ ! -e "$dir/unloaded" ]]; }
    launchctl() {
      case "$1" in
        print) echo "  pid = $(<"$dir/wrapper")" ;;
        bootout) touch "$dir/unloaded"; kill -TERM "$(<"$dir/server")" ;;
      esac
    }
    mark_deliberate_restart() { :; }
    mkdir -p "$DATA_DIR"; ln -s "$$" "$LOCK"
    stop_service ${max}; rc=$?
    echo "child=$(<"$dir/child")"
    (release_lock)
    kill -9 $(cat "$dir/late" 2>/dev/null) "$(<"$dir/child")" "$(<"$dir/server")" "$(<"$dir/wrapper")" 2>/dev/null
    exit $rc`
  try {
    const proc = Bun.spawn(['bash', '-c', script], {
      env: { ...process.env, FACTORY_ROOT: dir },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    const log = await Bun.file(join(dir, 'data', 'deploys.log'))
      .text()
      .catch(() => '')
    return { code, out, log }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('stop_service', () => {
  test('a child that outlives the server is not waited for: it is named and counted', async () => {
    const { code, out, log } = await stop(10)
    const child = /child=(\d+)/.exec(out)?.[1]
    expect(code).toBe(0)
    expect(out).toContain(`left running: pid ${child} (sleep)`)
    expect(log).toContain('left_running=1')
  })

  test('a server that is still alive is waited for, until the limit', async () => {
    const { code, out } = await stop(1, 'stubborn')
    expect(code).toBe(1)
    expect(out).not.toContain('left running')
  })

  test('a child the server starts while it ends is counted too', async () => {
    const { code, log } = await stop(10, 'late')
    expect(code).toBe(0)
    expect(log).toContain('left_running=2')
  })
})

/** Sources deploy.sh, stubs `load_avg` with the given readings in turn (the last repeats) and runs `wait_calm_host`. */
async function calm(
  loads: number[],
  env: Record<string, string>,
  liveUp = 'true',
): Promise<{ code: number; out: string; err: string }> {
  const script = `
    source "${DEPLOY}"
    readings=(${loads.join(' ')}); counter=$(mktemp); echo 0 > "$counter"
    load_avg() { # a subshell call: the count lives in a file
      local i; i=$(<"$counter"); echo $((i + 1)) > "$counter"
      echo "\${readings[$i]:-\${readings[\${#readings[@]}-1]}}"
    }
    live_is_up() { ${liveUp}; }
    sleep() { :; }
    wait_calm_host; rc=$?
    echo "reads=$(<"$counter")"
    exit $rc`
  const proc = Bun.spawn(['bash', '-c', script], { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out: out.trim(), err }
}

describe('wait_calm_host', () => {
  const env = { LOAD_MAX: '96', LOAD_WAIT_SECS: '30', LOAD_POLL_SECS: '10' }

  test('a calm host passes at once', async () => {
    const { code, out } = await calm([20], env)
    expect(code).toBe(0)
    expect(out).toContain('reads=1')
  })

  test('a loaded host is waited for until the load falls', async () => {
    const { code, out } = await calm([250, 200, 90], env)
    expect(code).toBe(0)
    expect(out).toContain('reads=3')
  })

  test('a host that stays loaded refuses after LOAD_WAIT_SECS', async () => {
    const { code, err } = await calm([250], env)
    expect(code).toBe(1)
    expect(err).toContain('stayed above 96')
  })

  test('a live service that is down is not waited for', async () => {
    const { code, out } = await calm([250], env, 'false')
    expect(code).toBe(0)
    expect(out).toContain('reads=0')
  })

  test('LOAD_MAX=0 turns the gate off', async () => {
    const { code, out } = await calm([250], { ...env, LOAD_MAX: '0' })
    expect(code).toBe(0)
    expect(out).toContain('reads=0')
  })
})
