import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { type AboutCheckout, type AboutEntry, aboutList, aboutRender } from '@software-factory/contract'
import { parseProject, type ProjectFile } from '@software-factory/contract/project'
import type { ProbeFinding } from '../../../domains/hygiene/hygiene-model.ts'
import { gitOut, gitTry, type Tools } from '../git.ts'
import { type AboutLookup, githubAbout, projectDocument } from './about-lookup.ts'
import { type Outcome, clean, finding, found, skipped, unjudging } from './finding.ts'
import { githubRepoOf } from './github-repo.ts'
import { mainCheckoutOf } from './readme.ts'

const LICENCE_FILES = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING']
const WRITE = 'factory about render --write'
const GH_KEYS = ['about:github-line', 'about:github-homepage', 'about:github-topics', 'about:visibility']
const START = /^<!-- about:start -->[ \t]*$/gm
const END = /^<!-- about:end -->[ \t]*$/gm

type About = NonNullable<ProjectFile['about']>

export interface AboutOptions {
  /** what GitHub says of the repo's About box; the `gh` CLI by default */
  about?: AboutLookup
  /** the repo roots (`FACTORY_REPO_ROOTS`) a used project's checkout is read from, the first one holding it; the directory beside the main checkout is the last */
  roots?: readonly string[]
}

const readText = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

const shown = (text: string): string => (text === '' ? 'none' : JSON.stringify(text))
const listed = (items: readonly string[]): string => (items.length ? items.join(', ') : 'none')
const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  new Set(a).size === new Set(b).size && a.every((item) => b.includes(item))

/** `pair`: one start line then one end line, the repo adopted the block; `lone`: markers that make no pair; `none`. */
function markersOf(readme: string | undefined): 'none' | 'pair' | 'lone' {
  const starts = [...(readme ?? '').matchAll(START)]
  const ends = [...(readme ?? '').matchAll(END)]
  if (starts.length === 0 && ends.length === 0) return 'none'
  const [start] = starts
  const [end] = ends
  return starts.length === 1 && ends.length === 1 && start && end && end.index > start.index ? 'pair' : 'lone'
}

/**
 * The record of each project `uses` names, read from its checkout in a repo root (the first root that holds one, as `factory about
 * render` reads them) or beside this repo's main checkout; a problem names what could not be read.
 */
async function usedEntries(
  tools: Tools,
  path: string,
  uses: readonly string[],
  roots: readonly string[],
): Promise<{ ok: true; entries: AboutEntry[] } | { ok: false; problems: string[] }> {
  const main = await mainCheckoutOf(tools, path)
  if (!main) return { ok: false, problems: ['the checkout has no main directory to read its siblings beside'] }
  const bases = [...new Set([...roots.filter((root) => isAbsolute(root)), dirname(main)])]
  const checkouts = await Promise.all(
    uses.map(async (id): Promise<AboutCheckout[]> => {
      const dir =
        bases.map((base) => join(base, id)).find((candidate) => existsSync(join(candidate, 'project.yaml'))) ??
        join(dirname(main), id)
      const document = projectDocument(dir) as { about?: Record<string, unknown> } | null | undefined
      if (!document || typeof document.about !== 'object' || document.about === null) return []
      // only the sibling's own title, site and address are read: its parent and uses are its repo's to judge
      const about = { ...document.about, uses: [], parent: undefined }
      const remote = (await gitTry(tools, dir, ['remote', 'get-url', 'origin']))?.trim()
      return [
        {
          dir: id,
          document: { ...document, about },
          remote: remote || undefined,
          licenceText: LICENCE_FILES.map((file) => readText(join(dir, file))).find((text) => text !== undefined),
          changes: [],
        },
      ]
    }),
  )
  const list = aboutList(checkouts.flat())
  return list.ok ? { ok: true, entries: list.entries } : list
}

const workflowsOf = (path: string): string[] => {
  try {
    return readdirSync(join(path, '.github', 'workflows'))
  } catch {
    return []
  }
}

/** Every tracked package.json outside node_modules and dot directories, by path from the root. */
function packageFilesOf(path: string, tracked: readonly string[]): { path: string; text: string }[] {
  return tracked
    .filter((file) => basename(file) === 'package.json')
    .filter((file) => !file.split('/').some((segment) => segment === 'node_modules' || segment.startsWith('.')))
    .flatMap((file) => {
      const text = readText(join(path, file))
      return text === undefined ? [] : [{ path: file, text }]
    })
}

const kind = (name: string, title: string, lines: string[], extra: Partial<ProbeFinding> = {}): ProbeFinding => ({
  ...finding('about', `about:${name}`, `Hygiene: ${title}`, lines, lines.length),
  ...extra,
})

/**
 * The places that describe a project, against its `about` record in `project.yaml`: the README block, the npm package fields,
 * and what GitHub holds (About line, homepage, topics, visibility) and the credit file of its site. One finding a kind, key
 * `about:<kind>`. What `gh` or a sibling's record does not answer is left unjudged, never green.
 */
export async function aboutProbe(tools: Tools, path: string, options: AboutOptions = {}): Promise<Outcome> {
  const document = projectDocument(path) as { name?: unknown; about?: unknown } | null | undefined
  if (typeof document?.about !== 'object' || document.about === null) return skipped('project.yaml has no about block')
  const name = typeof document.name === 'string' ? document.name : ''
  const parsed = parseProject(document, name)
  if (!parsed.ok) return skipped(`the about record does not pass the project schema: ${parsed.message}`)
  const about: About | undefined = parsed.project.about
  if (!about) return skipped('project.yaml has no about block')

  const findings: ProbeFinding[] = []
  const unjudged = new Set<string>()
  const notes: string[] = []
  const remote = (await gitOut(tools, path, ['remote', 'get-url', 'origin']).catch(() => '')).trim()
  const repo = githubRepoOf(remote)
  const tracked = (await gitOut(tools, path, ['ls-files', '-z']).catch(() => '')).split('\0').filter(Boolean)

  // README block and package fields: what `factory about render` would write
  const readme = readText(join(path, 'README.md'))
  const markers = markersOf(readme)
  const siblings = about.uses.length
    ? await usedEntries(tools, path, about.uses, options.roots ?? [])
    : { ok: true as const, entries: [] }
  const rendered = siblings.ok
    ? aboutRender({
        checkout: {
          dir: name,
          document,
          remote: remote || undefined,
          licenceText: LICENCE_FILES.map((file) => readText(join(path, file))).find((text) => text !== undefined),
          changes: [],
        },
        workflows: workflowsOf(path),
        siblings: siblings.entries,
        readme: markers === 'pair' ? readme : undefined,
        packageFiles: packageFilesOf(path, tracked),
      })
    : siblings
  if (rendered.ok) {
    const readmeLines =
      markers === 'lone'
        ? ['README.md: it needs one <!-- about:start --> line followed by one <!-- about:end --> line']
        : markers === 'pair'
          ? rendered.differences.filter((d) => d.file === 'README.md').map((d) => `${d.file}: ${d.message}`)
          : []
    if (readmeLines.length) {
      findings.push(
        kind(
          'readme',
          'the README block differs from the about record',
          [`write it with \`${WRITE}\``, ...readmeLines],
          {
            reproduce: 'factory about render',
          },
        ),
      )
    }
    const packageLines = rendered.differences
      .filter((d) => d.file !== 'README.md')
      .map((d) => `${d.file}: ${d.message}`)
    if (packageLines.length) {
      findings.push(
        kind(
          'package',
          'the npm package fields differ from the about record',
          [`write them with \`${WRITE}\``, ...packageLines],
          { reproduce: 'factory about render' },
        ),
      )
    }
  } else {
    unjudged.add('about:readme').add('about:package')
    notes.push(`README and package fields not judged: ${rendered.problems.join('; ')}`)
  }

  // the credit file of the site
  if (about.credit !== undefined && about.uses.length > 0) {
    const credit = readText(join(path, about.credit))
    const titles = siblings.ok ? about.uses.map((id) => siblings.entries.find((entry) => entry.id === id)?.title) : []
    if (credit === undefined) {
      findings.push(
        kind('credit', 'the credit file does not name every project the record uses', [
          `credit: ${about.credit} is missing`,
        ]),
      )
    } else if (titles.length === 0 || titles.some((title) => title === undefined)) {
      unjudged.add('about:credit')
      notes.push('credit file not judged: a used project has no record beside this repo')
    } else {
      const lacking = titles.filter((title): title is string => title !== undefined && !credit.includes(title))
      if (lacking.length) {
        findings.push(
          kind('credit', 'the credit file does not name every project the record uses', [
            `credit: ${about.credit} lacks ${lacking.map(shown).join(', ')}`,
          ]),
        )
      }
    }
  }

  // what GitHub holds
  if (repo) {
    const slug = `${repo.owner}/${repo.repo}`
    const github = await (options.about ?? githubAbout)({ tools, path, slug }).catch(() => undefined)
    if (!github) {
      for (const key of GH_KEYS) unjudged.add(key)
      notes.push('GitHub not judged: it did not answer')
    } else {
      const reproduce = `gh repo view ${slug} --json description,homepageUrl,repositoryTopics,isPrivate`
      const line = github.description.trim()
      if (line !== about.line) {
        findings.push(
          kind(
            'github-line',
            'the GitHub About line differs from the about record',
            [
              `description: wanted ${shown(about.line)}, found ${shown(line)}`,
              'set it with `gh repo edit --description`',
            ],
            { reproduce },
          ),
        )
      }
      const homepage = github.homepageUrl.trim()
      if (homepage !== (about.site ?? '')) {
        findings.push(
          kind(
            'github-homepage',
            'the GitHub homepage differs from the about record',
            [
              `homepage: wanted ${shown(about.site ?? '')}, found ${shown(homepage)}`,
              'set it with `gh repo edit --homepage`',
            ],
            { reproduce },
          ),
        )
      }
      if (!sameSet(about.topics, github.topics)) {
        findings.push(
          kind(
            'github-topics',
            'the GitHub topics differ from the about record',
            [
              `topics: wanted ${listed(about.topics)}, found ${listed(github.topics)}`,
              'set them with `gh repo edit --add-topic` and `--remove-topic`',
            ],
            { reproduce },
          ),
        )
      }
      if (github.isPrivate !== about.private) {
        findings.push(
          kind(
            'visibility',
            'the repo visibility differs from the about record',
            [
              `visibility: wanted ${about.private ? 'private' : 'public'}, found ${github.isPrivate ? 'private' : 'public'}`,
              'the record is wrong or the repo is: `private` in the about block of project.yaml names the one it is',
            ],
            { reproduce },
          ),
        )
      }
    }
  }

  const detail = `about record of ${name}: ${findings.length} kind(s) differ${notes.length ? ` (${notes.join('; ')})` : ''}`
  const outcome = findings.length ? found(detail, findings) : clean(detail)
  return unjudged.size ? unjudging({ ...outcome, partlyRun: true }, [...unjudged]) : outcome
}
