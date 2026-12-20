/**
 * The marks toolbar in the Console is off until an address turns it on: `?marks=on` is kept on the device and
 * `?marks=off` removes it. There is no control for it. The script is the marks listener's, passed through by the
 * Console's own listener (`apps/server/src/api/console.ts`); its marks are filed under this project.
 */
const KEY = 'factory-marks'
const PARAM = 'marks'
const SCRIPT = '/marks/toolbar.js'
const REPO = 'software-factory'

export interface MarksPage {
  /** the address the page was opened on */
  href: string
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  /** rewrites the address without a new history entry */
  replace: (path: string) => void
  /** appends the toolbar's script tag */
  load: (script: { src: string; repo: string }) => void
}

export function applyMarksSwitch(page: MarksPage): void {
  const url = new URL(page.href)
  const asked = url.searchParams.get(PARAM)
  if (asked === 'on' || asked === 'off') {
    if (asked === 'on') page.storage.setItem(KEY, asked)
    else page.storage.removeItem(KEY)
    url.searchParams.delete(PARAM)
    page.replace(`${url.pathname}${url.search}${url.hash}`)
  }
  if (page.storage.getItem(KEY) === 'on') page.load({ src: SCRIPT, repo: REPO })
}

/** Once, at boot. */
export function startMarksSwitch(): void {
  applyMarksSwitch({
    href: location.href,
    storage: window.localStorage,
    replace: (path) => history.replaceState(history.state, '', path),
    load: ({ src, repo }) => {
      const script = document.createElement('script')
      script.src = src
      script.dataset.repo = repo
      document.body.append(script)
    },
  })
}
