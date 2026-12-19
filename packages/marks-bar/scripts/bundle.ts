import { join } from 'node:path'

/** The one expression agentation gates its component names on; a build for the page forces it on (the third spike). */
const DEV_CHECK = 'process.env.NODE_ENV === "development"'

/** The toolbar's source with its dev-mode check forced to true, and how many it replaced. */
export function forceDevMode(source: string): { contents: string; count: number } {
  const parts = source.split(DEV_CHECK)
  return { contents: parts.join('true'), count: parts.length - 1 }
}

/** Bun's plugin of it: a build that replaces nothing fails, so a later agentation pin cannot silently lose component names. */
const devModePlugin: Bun.BunPlugin = {
  name: 'force-dev-mode',
  setup(build) {
    build.onLoad({ filter: /agentation\/dist\/index\.mjs$/ }, async (args) => {
      const { contents, count } = forceDevMode(await Bun.file(args.path).text())
      if (count === 0)
        throw new Error(`the toolbar has no \`${DEV_CHECK}\` to force on: the pin of agentation changed its dev check`)
      return { contents, loader: 'js' }
    })
  },
}

/** Builds `<outdir>/toolbar.js`, one IIFE for a browser, and returns its size. */
export async function buildToolbar(input: { outdir: string }): Promise<{ file: string; bytes: number }> {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, '..', 'src', 'entry.tsx')],
    outdir: input.outdir,
    naming: 'toolbar.js',
    target: 'browser',
    format: 'iife',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [devModePlugin],
  })
  if (!result.success) throw new Error(`the toolbar did not build:\n${result.logs.join('\n')}`)
  const file = join(input.outdir, 'toolbar.js')
  return { file, bytes: Bun.file(file).size }
}
