import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseProject } from '@software-factory/contract/project'
import { parse } from 'yaml'
import { exec, type Tools } from '../git.ts'

const LOOKUP_TIMEOUT_MS = 30_000

/** What GitHub says of a repo's About box, as the `gh` call answers it. */
export interface GithubAbout {
  description: string
  /** the homepage field; '' for none */
  homepageUrl: string
  /** the repo's topics, GitHub's `null` for none as `[]` */
  topics: string[]
  isPrivate: boolean
}

/** What GitHub says of a repo's About box; undefined when it could not be asked. Injected so tests never touch the network. */
export type AboutLookup = (query: { tools: Tools; path: string; slug: string }) => Promise<GithubAbout | undefined>

const topicName = (topic: unknown): string[] => {
  if (typeof topic === 'string') return [topic]
  const name = (topic as { name?: unknown } | null)?.name
  return typeof name === 'string' ? [name] : []
}

export const githubAbout: AboutLookup = async ({ tools, path, slug }) => {
  const viaGh = await exec(
    [tools.gh, 'repo', 'view', slug, '--json', 'description,homepageUrl,repositoryTopics,isPrivate'],
    LOOKUP_TIMEOUT_MS,
    path,
  ).catch(() => undefined)
  if (viaGh?.exitCode !== 0) return undefined
  try {
    const value = JSON.parse(viaGh.stdout) as Record<string, unknown>
    if (typeof value.isPrivate !== 'boolean') return undefined
    return {
      description: typeof value.description === 'string' ? value.description : '',
      homepageUrl: typeof value.homepageUrl === 'string' ? value.homepageUrl : '',
      topics: Array.isArray(value.repositoryTopics) ? value.repositoryTopics.flatMap(topicName) : [],
      isPrivate: value.isPrivate,
    }
  } catch {
    return undefined
  }
}

/**
 * Whether GitHub says the repo is archived, asked with the About lookup's time limit and error handling: true only on that
 * answer, so a repo `gh` could not be asked about is swept as any other.
 */
export async function githubArchived(query: {
  tools: Tools
  path: string
  slug: string
  env?: Record<string, string>
}): Promise<boolean> {
  const { tools, path, slug, env } = query
  const viaGh = await exec(
    [tools.gh, 'repo', 'view', slug, '--json', 'isArchived'],
    LOOKUP_TIMEOUT_MS,
    path,
    env,
  ).catch(() => undefined)
  if (viaGh?.exitCode !== 0) return false
  try {
    return (JSON.parse(viaGh.stdout) as { isArchived?: unknown } | null)?.isArchived === true
  } catch {
    return false
  }
}

/** The parsed `project.yaml` of a checkout; undefined when it has none or it is no YAML. */
export function projectDocument(path: string): unknown {
  const file = join(path, 'project.yaml')
  if (!existsSync(file)) return undefined
  try {
    return parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Whether the checkout's `project.yaml` holds an `about` record that passes the project schema: the record every place that
 * describes the project is written from. A broken one is the `project` probe's finding, and judges nothing here.
 */
export function hasAboutRecord(path: string): boolean {
  const document = projectDocument(path) as { name?: unknown; about?: unknown } | null | undefined
  if (typeof document?.about !== 'object' || document.about === null || typeof document.name !== 'string') return false
  const parsed = parseProject(document, document.name)
  return parsed.ok && parsed.project.about !== undefined
}
