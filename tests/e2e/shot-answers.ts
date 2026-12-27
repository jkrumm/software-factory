/**
 * The routes the shot proxy (shot.ts) answers from the fixtures. A `*-fixture.ts` that answers one exports `shotAnswers`;
 * `shotAnswers()` reads every such file, so a fixture with its answer is a new file and shot.ts lists nothing. The answers are
 * tried in file-name order and the first that gives a response wins; one that gives null passes the request on, and a route no
 * answer gives goes on to the seeded Console.
 */
import { join } from 'node:path'

/** What an answer is given: the request, the routes the shots were asked for, the seeded Console and a way to ask it. */
export interface ShotRequest {
  url: URL
  request: Request
  routes: string[]
  upstream: URL
  forward(): Promise<Response>
}

export interface ShotAnswer {
  /** the pathname it answers: exact, or a pattern over it */
  path: string | RegExp
  /** its response, or null to let the request go on */
  answer(request: ShotRequest): Response | null | Promise<Response | null>
}

export const matches = (path: ShotAnswer['path'], pathname: string): boolean =>
  typeof path === 'string' ? path === pathname : path.test(pathname)

/** The answers of every `*-fixture.ts` beside this file, in file-name order. */
export async function shotAnswers(): Promise<ShotAnswer[]> {
  const names: string[] = []
  for await (const name of new Bun.Glob('*-fixture.ts').scan({ cwd: import.meta.dir })) names.push(name)
  const answers: ShotAnswer[] = []
  for (const name of names.sort()) {
    const mod: { shotAnswers?: ShotAnswer[] } = await import(join(import.meta.dir, name))
    answers.push(...(mod.shotAnswers ?? []))
  }
  return answers
}
