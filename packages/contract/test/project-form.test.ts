import { expect, test } from 'bun:test'
import { childKeys, type SettingNode, settingForm, unworded } from '../src/project-form.ts'
import { projectJsonSchema } from '../src/project-file.ts'

const root: SettingNode = projectJsonSchema()
const at = (path: string) => {
  const node = path.split('.').reduce<SettingNode>((parent, key) => {
    const child = childKeys(parent)?.[key]
    if (!child) throw new Error(`no key ${path}`)
    return child
  }, root)
  return settingForm(path, node)
}

test('a key is edited as its schema says, in the words of the form', () => {
  expect(at('checks.ci')).toMatchObject({ kind: 'yes_no', label: 'CI runs full', group: 'Checks', unit: null })
  expect(at('merge')).toMatchObject({
    kind: 'choice',
    choices: [
      { value: 'factory', label: 'Factory' },
      { value: 'person', label: 'A person' },
    ],
  })
  expect(at('leads')).toMatchObject({ kind: 'number', unit: 'leads' })
  expect(at('deploy.hold')).toMatchObject({ kind: 'time', label: 'Watch time' })
  expect(at('doctor')).toMatchObject({ kind: 'text' })
  expect(at('lanes')).toMatchObject({ kind: 'list' })
  expect(at('checks')).toMatchObject({ kind: 'text' })
  // a union of objects names the keys of both
  expect(at('deploy.public.tag')).toMatchObject({ kind: 'text', label: 'Public release tags' })
})

test('a label is at most four words', () => {
  const labels = (node: SettingNode, prefix = ''): string[] =>
    Object.entries(childKeys(node) ?? {}).flatMap(([key, child]) => [
      settingForm(`${prefix}${key}`, child).label,
      ...labels(child, `${prefix}${key}.`),
    ])
  expect(labels(root).filter((label) => label.split(' ').length > 4)).toEqual([])
})

test('a key without words falls back to its own name and is named, never refused', () => {
  const schema = { properties: { checks: { properties: { newKey: { type: 'boolean', description: 'new' } } } } }
  expect(settingForm('checks.newKey', schema.properties.checks.properties.newKey)).toMatchObject({
    label: 'newKey',
    group: 'Checks',
    kind: 'yes_no',
  })
  expect(unworded({ properties: { checks: { ...schema.properties.checks, description: 'checks' } } })).toEqual([
    'checks.newKey (label)',
  ])
})
