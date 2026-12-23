import { expect, test } from 'bun:test'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')

test('the e2e step image holds the browsers of the pinned @playwright/test', async () => {
  const dockerfile = await Bun.file(join(root, 'tests/e2e/step.Dockerfile')).text()
  const { devDependencies } = (await Bun.file(join(root, 'package.json')).json()) as {
    devDependencies: Record<string, string>
  }
  const image = /^FROM mcr\.microsoft\.com\/playwright:v([\d.]+)-noble@sha256:[0-9a-f]+$/m.exec(dockerfile)
  expect(image?.[1]).toBe(devDependencies['@playwright/test'])
})
