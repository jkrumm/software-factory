// The agent of the terminal contract's real run: it draws the screens of an idle, a busy and an asking Claude Code and
// reports its state to herdr-core as Claude Code does (OSC 7501). A line typed at it is a message, unless it begins with
// `!`, which is the test telling it what to do. The screens follow recorded ones, with nothing of anyone's in them.
const RULE = '─'.repeat(60)

let state: 'idle' | 'working' | 'blocked' = 'idle'
let stubborn = false
let box = ''
let line = ''
const transcript: string[] = [`env ${JSON.stringify(pick(process.env))}`]

function pick(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const names = ['CONTRACT_SWITCH', 'CONTRACT_ACCOUNT', 'FACTORY_SESSION']
  return Object.fromEntries(names.map((name) => [name, env[name]]))
}

function screen(): string[] {
  const conversation = ['⏺ Ready.', ...transcript, '']
  if (state === 'blocked') {
    return [...conversation, RULE, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel']
  }
  const spinner = state === 'working' ? ['✻ Working… (esc to interrupt)'] : []
  return [...conversation, ...spinner, RULE, `❯ ${box}`, RULE, '  ⏵⏵ bypass permissions on (shift+tab to cycle)']
}

/** The screen first, then the word: whoever reads the status finds the screen already drawn. */
function draw(): void {
  process.stdout.write(`\x1b[2J\x1b[H${screen().join('\r\n')}`)
  process.stdout.write(`\x1b]7501;state=${state}\x1b\\`)
}

function submitted(text: string): void {
  if (text === '!ask') state = 'blocked'
  else if (text === '!work' || text === '!work-stubborn') {
    state = 'working'
    stubborn = text === '!work-stubborn'
  } else if (text.startsWith('!draft ')) box = text.slice('!draft '.length)
  else if (text === '!crash') process.kill(process.pid, 'SIGKILL')
  else transcript.push(`heard ${JSON.stringify(text)}`)
  draw()
}

process.stdin.setRawMode(true)
process.stdin.on('data', (data) => {
  const chunk = data.toString('utf8')
  // The stop key alone: an escape that begins a longer sequence is no stop.
  if (chunk === '\x1b') {
    if (state === 'working' && !stubborn) {
      state = 'idle'
      draw()
    }
    return
  }
  for (const char of chunk) {
    if (char !== '\r') {
      line += char
      continue
    }
    const text = line
    line = ''
    submitted(text)
  }
})
draw()
