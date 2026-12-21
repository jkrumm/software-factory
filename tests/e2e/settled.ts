import { expect } from '@playwright/test'

/**
 * Reads until two reads in a row are equal and returns that value: a moving thing (a smooth scroll, a layout that animates
 * in) has come to rest. It polls with a deadline, so a thing that never rests fails the test with its last reading.
 */
export async function settled<T>(read: () => Promise<T>, options: { timeout?: number } = {}): Promise<T> {
  let last: { text: string; value: T } | undefined
  await expect
    .poll(
      async () => {
        const value = await read()
        const text = JSON.stringify(value)
        const same = last?.text === text
        last = { text, value }
        return same
      },
      { intervals: [100], message: 'the reading did not come to rest', timeout: options.timeout },
    )
    .toBe(true)
  if (!last) throw new Error('settled: no reading')
  return last.value
}
