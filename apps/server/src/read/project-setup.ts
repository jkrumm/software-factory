import {
  childKeys,
  isMap,
  type ProjectSetupField,
  type ProjectSetupModel,
  type SettingNode,
  settingForm,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { stringify } from 'yaml'
import * as z from 'zod'
import { projectOf } from '../kernel/project-of.ts'
import { readShipping } from './landing-shipping.ts'
import { loadProjects } from './project-page.ts'

/**
 * One project's `project.yaml` in force as a form: each key in the schema's order with the schema's description and the
 * value the factory reads (defaults filled in), and the same file as YAML. The schema comes in as JSON Schema from the
 * caller (`projectJsonSchema()` of the contract): `read/` holds no code of a domain. Read-only SQL.
 */

const JsonNode: z.ZodType<SettingNode> = z.lazy(() =>
  z.looseObject({
    type: z.unknown().optional(),
    enum: z.array(z.unknown()).optional(),
    const: z.unknown().optional(),
    pattern: z.string().optional(),
    description: z.string().optional(),
    deprecated: z.boolean().optional(),
    default: z.unknown().optional(),
    items: JsonNode.optional(),
    properties: z.record(z.string(), JsonNode).optional(),
    additionalProperties: z.union([z.boolean(), JsonNode]).optional(),
    anyOf: z.array(JsonNode).optional(),
  }),
)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A scalar as text, a list or a map as YAML, an unset key as nothing. */
function render(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value) ? value.length === 0 : isRecord(value) && Object.keys(value).length === 0) return ''
  return stringify(value, { indent: 2 }).trimEnd()
}

/** An empty list or map is as good as a default of none. */
const same = (value: unknown, fallback: unknown): boolean => {
  const empty = (v: unknown) =>
    v === undefined ||
    v === null ||
    (Array.isArray(v) && v.length === 0) ||
    (isRecord(v) && Object.keys(v).length === 0)
  return (empty(value) && empty(fallback)) || Bun.deepEquals(value, fallback)
}

/** A schema description as the form shows it: plain text (no code marks), a capital first letter. */
const plainText = (text: string): string => {
  const plain = text.replaceAll('`', '')
  return `${plain.charAt(0).toUpperCase()}${plain.slice(1)}`
}

function fieldsOf(node: SettingNode, value: unknown, prefix: string): ProjectSetupField[] {
  const values = isRecord(value) ? value : {}
  const rows: ProjectSetupField[] = []
  for (const [key, child] of Object.entries(childKeys(node) ?? {})) {
    // a key with no description, or a retired one (accepted and dropped, read by nothing), is not part of the form
    if (child.description === undefined || child.deprecated === true) continue
    const path = `${prefix}${key}`
    const own = values[key]
    const keys = childKeys(child)
    const map = isMap(child)
    const nested = keys && (map || isRecord(own)) ? fieldsOf(child, own, `${path}.`) : []
    // a set key with keys of its own is those keys; a map is also the entries under names of its own
    if (nested.length === 0 || map) {
      const entries =
        keys && isRecord(own) ? Object.fromEntries(Object.entries(own).filter(([name]) => !(name in keys))) : own
      rows.push({
        path,
        ...settingForm(path, child),
        description: plainText(child.description),
        value: render(entries),
        isDefault: same(entries, child.default),
      })
    }
    rows.push(...nested)
  }
  return rows
}

export async function readProjectSetup(
  sql: SQL,
  options: {
    now: Date
    name: string
    /** `projectJsonSchema()`: the file's JSON Schema as an author writes it */
    schema: unknown
    /** the read token: a work project is not found */
    redact?: boolean
    /** the repo this server deploys itself (`readShipping`) */
    self?: { repo: string; dataDir: string } | undefined
  },
): Promise<ProjectSetupModel | null> {
  const project = projectOf(await loadProjects(sql), options.name)
  if (!project || (options.redact && project.work)) return null
  const root = JsonNode.parse(options.schema)
  // the file's `steps.defaults` is stored beside the steps, not among them
  const { stepDefaults, ...raw } = project.raw
  const values = {
    ...raw,
    steps: { ...(isRecord(raw.steps) ? raw.steps : {}), ...(stepDefaults ? { defaults: stepDefaults } : {}) },
  }
  const [shipping] = await readShipping(sql, { now: options.now, repo: project.name, self: options.self })
  return {
    shipping: shipping ?? null,
    at: options.now.toISOString(),
    project: project.name,
    source: project.source,
    projectError: project.error,
    fields: fieldsOf(root, values, ''),
    yaml: stringify(project.raw, { indent: 2 }).trimEnd(),
  }
}
