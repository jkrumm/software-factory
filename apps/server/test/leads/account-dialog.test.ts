import { expect, test } from 'bun:test'
import { accountDialogKeys } from '../../src/adapters/hc/screen.ts'

const RULE = '▔'.repeat(40)
const first = (cursor: number): string =>
  [
    '⏺ Usage limit reached · set to continue automatically at 5pm',
    RULE,
    '  This session belongs to another account',
    '',
    '  Started as    another account',
    '  Logged in as  owner@example.com',
    '',
    ...['Exit Claude Code', 'Change login', 'Copy to owner@example.com and continue'].map(
      (label, i) => `  ${i === cursor ? '❯' : ' '} ${label}`,
    ),
    '',
    '  Enter to confirm · Esc to exit',
  ].join('\n')
const second = (cursor: number): string =>
  [
    RULE,
    '  Copy this session to owner@example.com?',
    '  Continuing this conversation in a new account shares its history with that account.',
    ...['Continue', 'Go Back'].map((label, i) => `  ${i === cursor ? '❯' : ' '} ${label}`),
    '  Enter to confirm · Esc to cancel',
  ].join('\n')

test('the first dialog is answered with the copy option, wherever the cursor stands', () => {
  expect(accountDialogKeys(first(0))).toEqual(['down', 'down', 'enter'])
  expect(accountDialogKeys(first(1))).toEqual(['down', 'enter'])
  expect(accountDialogKeys(first(2))).toEqual(['enter'])
})

test('the confirmation is answered with Continue, never Go Back', () => {
  expect(accountDialogKeys(second(1))).toEqual(['up', 'enter'])
  expect(accountDialogKeys(second(0))).toEqual(['enter'])
})

test('no dialog, a dialog scrolled away or one with no cursor yet answers nothing', () => {
  const prompt = ['⏺ working', RULE, '❯ ', RULE, '  bypass permissions on'].join('\n')
  expect(accountDialogKeys(prompt)).toBeNull()
  expect(
    accountDialogKeys([first(2), ...Array.from({ length: 20 }, (_, i) => `line ${i}`), prompt].join('\n')),
  ).toBeNull()
  expect(accountDialogKeys(first(2).replaceAll('❯', ' '))).toBeNull()
})
