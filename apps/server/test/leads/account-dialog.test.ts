import { describe, expect, test } from 'bun:test'
import { accountDialogKeys } from '../../src/adapters/programs/claude-code-screen.ts'

const RULE = '▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔'

// What `hc read` showed of a lead resumed under another account, as it was drawn on 2026-12-01.
const first = (selected: 'Exit Claude Code' | 'Change login' | 'Copy to <account> and continue') =>
  [
    '',
    '',
    RULE,
    '  This session belongs to another account',
    '',
    '  Started as    another account',
    '  Logged in as  <account>',
    '',
    ...['Exit Claude Code', 'Change login', 'Copy to <account> and continue'].map((label) =>
      label === selected ? `  ❯ ${label}` : `    ${label}`,
    ),
    '',
    '',
    '  Enter to confirm · Esc to exit',
  ].join('\n')

const second = (selected: 'Continue' | 'Go Back') =>
  [
    RULE,
    '  Copy this session to <account>?',
    '  Continuing this conversation in a new account shares its history, including the files that Claude read, with that account.',
    ...['Continue', 'Go Back'].map((label) => (label === selected ? `  ❯ ${label}` : `    ${label}`)),
    '  Enter to confirm · Esc to cancel',
  ].join('\n')

describe('the question of a session resumed under another account', () => {
  test('the first question is answered with the copy: two down from exit, then enter', () => {
    expect(accountDialogKeys(first('Exit Claude Code'))).toEqual(['down', 'down', 'enter'])
  })

  test('the choice is placed from where the cursor is', () => {
    expect(accountDialogKeys(first('Change login'))).toEqual(['down', 'enter'])
    expect(accountDialogKeys(first('Copy to <account> and continue'))).toEqual(['enter'])
  })

  test('the confirmation is answered with continue, drawn one above the selected go back', () => {
    expect(accountDialogKeys(second('Go Back'))).toEqual(['up', 'enter'])
    expect(accountDialogKeys(second('Continue'))).toEqual(['enter'])
  })

  test('the confirmation after the first question reads the newest heading', () => {
    expect(accountDialogKeys(`${first('Exit Claude Code')}\n${second('Go Back')}`)).toEqual(['up', 'enter'])
  })

  test('a screen that is not the question presses nothing', () => {
    const conversation = [
      '⏺ The dialog says: This session belongs to another account',
      '  ❯ Copy to <account> and continue',
      RULE,
      '❯ ',
      RULE,
      '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
    ].join('\n')
    expect(accountDialogKeys(conversation)).toBeNull()
    expect(accountDialogKeys('')).toBeNull()
    // no footer: the question is not drawn completely
    expect(accountDialogKeys(first('Exit Claude Code').replace('  Enter to confirm · Esc to exit', ''))).toBeNull()
    // no cursor: the choice cannot be placed
    expect(accountDialogKeys(first('Exit Claude Code').replace('❯', ' '))).toBeNull()
  })
})
