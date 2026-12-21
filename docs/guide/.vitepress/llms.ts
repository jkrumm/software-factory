/**
 * The site's llms.txt (https://llmstxt.org): the title, the project's line and text as a block quote, then one link per
 * guide page and per reference page under the site address of the `about` record in project.yaml. config.ts reads the
 * record and its two page lists and writes the result at the end of the build; this file reads nothing.
 */

export interface About {
  title: string
  line: string
  text: string
  site: string
}

export interface Page {
  text: string
  link: string
}

const section = (heading: string, site: string, pages: Page[]): string[] => [
  `## ${heading}`,
  '',
  ...pages.map(({ text, link }) => `- [${text}](${site}${link})`),
  '',
]

export function llmsText(about: About, pages: Page[], reference: Page[]): string {
  const site = about.site.replace(/\/+$/, '')
  return [
    `# ${about.title}`,
    '',
    `> ${about.line} ${about.text}`,
    '',
    ...section('Guide', site, pages),
    ...section('Reference', site, reference),
  ].join('\n')
}
