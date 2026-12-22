import { describe, expect, test } from 'bun:test'
import { chainRenames } from '../src/land-regenerate.ts'

describe('chainRenames', () => {
  test('follows a file renamed twice and keeps a new one', () => {
    expect(
      chainRenames(
        [['3.sql', '4.sql']],
        [
          ['4.sql', '5.sql'],
          ['8.sql', '9.sql'],
        ],
      ),
    ).toEqual([
      ['3.sql', '5.sql'],
      ['8.sql', '9.sql'],
    ])
  })
})
