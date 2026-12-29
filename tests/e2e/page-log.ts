import { writeFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { test } from './fixtures.ts'

/**
 * What a page said and what it could not load, for a page that never started: a blank page leaves no snapshot in the error
 * context. Read from what Playwright already kept, so a page no fixture prepared has one too.
 */
export async function pageLog(page: Page): Promise<string> {
  const requests = await page.requests()
  const failed: string[] = []
  for (const request of requests) {
    const failure = request.failure()?.errorText
    const response = request.existingResponse()
    const why = failure ?? (response ? (response.status() >= 400 ? String(response.status()) : null) : 'no answer yet')
    if (why) failed.push(`${why} ${request.method()} ${request.url()}`)
  }
  const section = (title: string, lines: string[]) => [`## ${title} (${lines.length})`, ...lines, '']
  return [
    `url: ${page.url()}`,
    `requests: ${requests.length}`,
    '',
    ...section(
      'console',
      (await page.consoleMessages()).map((message) => `${message.type()}: ${message.text()}`),
    ),
    ...section(
      'page errors',
      (await page.pageErrors()).map((error) => error.stack ?? error.message),
    ),
    ...section('failed or unanswered requests', failed),
  ].join('\n')
}

/** Writes the page's log into the test's results, which CI uploads for a red job. */
export async function keepPageLog(page: Page): Promise<void> {
  const path = test.info().outputPath(`page-log-${test.info().attachments.length + 1}.txt`)
  await writeFile(path, await pageLog(page))
  await test.info().attach('page-log', { path, contentType: 'text/plain' })
}
