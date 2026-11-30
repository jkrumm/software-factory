import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDoctorReader } from '../../src/adapters/doctor/index.ts'
import {
  DOCTOR_GREEN_RECHECK_MS,
  DOCTOR_RED_RECHECK_MS,
  describeDoctor,
  doctorDue,
  doctorMessage,
  failingLines,
} from '../../src/domains/capacity/doctor.ts'
import { PassStopped, withPassStop } from '../../src/kernel/pass-stop.ts'

const base = mkdtempSync(join(tmpdir(), 'doctor-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))

let counter = 0
function repo(makefile: string): string {
  const dir = join(base, `repo-${++counter}`)
  mkdirSync(dir)
  writeFileSync(join(dir, 'Makefile'), makefile)
  return dir
}

const START = new Date('2026-11-15T12:00:00Z')
const after = (ms: number) => new Date(START.getTime() + ms)

describe('doctor model', () => {
  test('a reading stands for its kind of interval: red 5 minutes, green an hour', () => {
    const red = { ok: false, lines: ['x'], at: START }
    const green = { ok: true, lines: [], at: START }
    expect(doctorDue(undefined, START)).toBe(true)
    expect(doctorDue(red, after(DOCTOR_RED_RECHECK_MS - 1))).toBe(false)
    expect(doctorDue(red, after(DOCTOR_RED_RECHECK_MS))).toBe(true)
    expect(doctorDue(green, after(DOCTOR_RED_RECHECK_MS))).toBe(false)
    expect(doctorDue(green, after(DOCTOR_GREEN_RECHECK_MS))).toBe(true)
  })

  test('the message names the project and the first lines, counting the rest', () => {
    const lines = ['lab seed missing; fix: rsync it', 'no imagemagick; fix: brew install imagemagick']
    const message = doctorMessage('lab', { ok: false, lines, at: START })
    expect(message.startsWith(lines[0] as string)).toBe(true)
    expect(message).toBe(`${lines.join('; ')} (lab cannot run on this host)`)
    expect(describeDoctor(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a; b; c; d; and 2 more')
    expect(doctorMessage('lab', { ok: false, lines: [], at: START })).toContain('exited non-zero')
  })
})

describe('the failing lines', () => {
  test('a doctor that grades its lines keeps the failed ones with their fix, in order', () => {
    expect(
      failingLines([
        'gate (make check)',
        'ok       cargo',
        'MISSING  lab seed',
        'fix: rsync it',
        'warn     sccache',
        'fix: brew install sccache',
        '✗ core does not answer',
        'ok       bun',
      ]),
    ).toEqual(['MISSING  lab seed', 'fix: rsync it', '✗ core does not answer'])
  })

  test('one that marks no failure keeps what it does not mark passed, else everything', () => {
    expect(failingLines(['ok cargo', '✓ bun', 'seed missing; fix: rsync'])).toEqual(['seed missing; fix: rsync'])
    expect(failingLines(['ok cargo', '✓ bun'])).toEqual(['ok cargo', '✓ bun'])
  })

  test('the reader sorts before it cuts: a failure past the line limit still opens the reading', async () => {
    const passed = Array.from({ length: 30 }, (_, i) => `\t@echo "ok tool ${i}"\n`).join('')
    const dir = repo(`doctor:\n${passed}\t@echo "MISSING seed"\n\t@exit 1\n`)
    const reading = await createDoctorReader({ now: () => START }).read({
      project: dir,
      repo: dir,
      command: 'make doctor',
    })
    expect(reading?.lines).toEqual(['MISSING seed'])
  })
})

describe('doctor reader', () => {
  const read = (reader: ReturnType<typeof createDoctorReader>, dir: string) =>
    reader.read({ project: dir, repo: dir, command: 'make doctor' })

  test("exit 0 is green, any other exit is red with the output lines and none of make's own", async () => {
    const reader = createDoctorReader({ now: () => START })
    expect(await read(reader, repo('doctor:\n\t@exit 0\n'))).toEqual({ ok: true, lines: [], at: START })
    const red = await read(
      reader,
      repo(
        'doctor:\n\t@echo "seed missing; fix: rsync"\n\t@echo "no convert; fix: brew install imagemagick" >&2\n\t@exit 1\n',
      ),
    )
    expect(red).toEqual({
      ok: false,
      lines: ['seed missing; fix: rsync', 'no convert; fix: brew install imagemagick'],
      at: START,
    })
  })

  test('a Makefile without the target, or a doctor that hangs, is no reading', async () => {
    const reader = createDoctorReader({ now: () => START, timeoutMs: 300 })
    expect(await read(reader, repo('other:\n\t@true\n'))).toBeNull()
    expect(await read(reader, repo('doctor:\n\t@sleep 5\n'))).toBeNull()
    expect(
      await read(createDoctorReader({ now: () => START, make: '/nonexistent/make' }), repo('doctor:\n')),
    ).toBeNull()
  })

  test('a reading is kept until due, then the doctor runs again', async () => {
    let now = START
    const reader = createDoctorReader({ now: () => now })
    const dir = repo('doctor:\n\t@echo run >> runs.log; exit 1\n')
    const runs = () => Bun.file(join(dir, 'runs.log')).text()
    await read(reader, dir)
    await read(reader, dir)
    expect((await runs()).trim().split('\n')).toHaveLength(1)
    now = after(DOCTOR_RED_RECHECK_MS)
    await read(reader, dir)
    expect((await runs()).trim().split('\n')).toHaveLength(2)
  })

  test('two reads at once share one run', async () => {
    const reader = createDoctorReader({ now: () => START })
    const dir = repo('doctor:\n\t@echo run >> runs.log; sleep 0.3\n')
    await Promise.all([read(reader, dir), read(reader, dir)])
    expect((await Bun.file(join(dir, 'runs.log')).text()).trim().split('\n')).toHaveLength(1)
  })
})

describe('doctor reader at a stop', () => {
  /** A doctor that notes its pid and then waits for the file `go`. */
  const waiting = () => repo('doctor:\n\t@echo $$$$ > pid; while [ ! -f go ]; do sleep 0.05; done\n')
  const pidIn = async (dir: string): Promise<number> => {
    const path = join(dir, 'pid')
    while (!existsSync(path) || !readFileSync(path, 'utf8').trim()) await Bun.sleep(10)
    return Number(readFileSync(path, 'utf8'))
  }
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const ask = (reader: ReturnType<typeof createDoctorReader>, dir: string) =>
    reader.read({ project: dir, repo: dir, command: 'make doctor' })

  test('a pass gives up its wait at once, and the run answers a caller outside a pass, early or late', async () => {
    const reader = createDoctorReader({ now: () => START })
    const dir = waiting()
    const draining = new AbortController()
    const pass = withPassStop(draining.signal, () => ask(reader, dir)).catch((error: unknown) => error)
    await pidIn(dir)
    const early = ask(reader, dir)
    draining.abort()
    expect(await pass).toBeInstanceOf(PassStopped)
    const late = ask(reader, dir)
    writeFileSync(join(dir, 'go'), '')
    expect(await early).toMatchObject({ ok: true })
    expect(await late).toMatchObject({ ok: true })
  }, 20_000)

  test('a process that exits takes the doctor it started along', async () => {
    const dir = waiting()
    const adapter = join(import.meta.dir, '../../src/adapters/doctor/index.ts')
    const script = `
      const { createDoctorReader } = await import(${JSON.stringify(adapter)})
      void createDoctorReader({ now: () => new Date() }).read({ project: 'p', repo: ${JSON.stringify(dir)}, command: 'make doctor' })
      const { existsSync } = await import('node:fs')
      while (!existsSync(${JSON.stringify(join(dir, 'pid'))})) await Bun.sleep(10)
      await Bun.sleep(50)
      process.exit(0)
    `
    expect(await Bun.spawn([process.execPath, '-e', script]).exited).toBe(0)
    const pid = await pidIn(dir)
    const deadline = Date.now() + 5_000
    while (alive(pid) && Date.now() < deadline) await Bun.sleep(20)
    expect(alive(pid)).toBe(false)
  }, 20_000)
})
