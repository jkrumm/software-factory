import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'vitepress'
import { parse as parseYaml } from 'yaml'
import { type About, llmsText } from './llms.ts'
import { pictures as inlinePictures } from './pictures.ts'

// The pages are plain GitHub-flavoured Markdown that reads the same on github.com: no frontmatter, no Vue, no `:::`
// containers (scripts/guide-links.ts holds that). Everything site-only lives here and in the theme.
const repo = 'https://github.com/jkrumm/software-factory'
const site = 'https://software-factory.jkrumm.com'

// The whole, then one page per picture, then the generated reference: no page lies deeper.
const pages = [
  { text: 'Where you come in', link: '/where-you-come-in' },
  { text: 'What it is made of', link: '/parts' },
  { text: 'From a plan to parallel work', link: '/plan-to-work' },
  { text: 'The states of an Issue', link: '/states' },
  { text: 'What limits throughput', link: '/limits' },
  { text: 'Who supervises', link: '/loops' },
  { text: 'Running a factory', link: '/running' },
]

const reference = [
  { text: 'Words', link: '/reference/words' },
  { text: 'Events', link: '/reference/events' },
  { text: 'Waits and reasons', link: '/reference/waits' },
  { text: 'Loops', link: '/reference/loops' },
  { text: 'Settings', link: '/reference/settings' },
  { text: 'Project file keys', link: '/reference/project-file' },
  { text: 'CLI commands', link: '/reference/cli' },
]

export default defineConfig({
  title: 'Software Factory',
  description: 'Coding agents that ship to production unattended, explained through the system that does it.',
  lang: 'en',
  base: '/',
  cleanUrls: true,
  lastUpdated: false,
  // README.md is the folder's page on GitHub and the site's home.
  rewrites: { 'README.md': 'index.md' },
  srcExclude: ['node_modules/**'],
  sitemap: { hostname: site },
  // Each page names its own clean URL; the home page's is the root.
  transformHead({ pageData }) {
    if (pageData.isNotFound) return []
    const path = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '')
    return [['link', { rel: 'canonical', href: `${site}/${path}` }]]
  },
  head: [
    ['link', { rel: 'icon', href: '/glyph.svg', type: 'image/svg+xml' }],
    // The visit count. `data-domains` keeps a local preview out of it.
    [
      'script',
      {
        defer: '',
        src: 'https://umami.jkrumm.com/p.js',
        'data-website-id': '78d63c99-c151-4769-86de-8cf5a3ed2173',
        'data-domains': 'software-factory.jkrumm.com',
      },
    ],
    // Basalt's tokens switch on `data-theme`, VitePress on the `dark` class: mirror the class before the first paint and on
    // every toggle.
    [
      'script',
      {},
      `(()=>{const e=document.documentElement,s=()=>{e.dataset.theme=e.classList.contains('dark')?'dark':'light'};new MutationObserver(s).observe(e,{attributes:true,attributeFilter:['class']});s()})()`,
    ],
  ],
  markdown: { theme: { light: 'github-light', dark: 'github-dark' }, config: inlinePictures },
  themeConfig: {
    logo: '/glyph.svg',
    nav: [
      { text: 'Guide', link: '/where-you-come-in' },
      { text: 'Reference', link: '/reference/words' },
      { text: 'Source', link: repo },
    ],
    sidebar: [
      {
        text: 'Software Factory',
        link: '/',
        items: [...pages, { text: 'Reference', collapsed: false, items: reference }],
      },
    ],
    outline: { level: [2, 3] },
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: { pattern: `${repo}/edit/master/docs/guide/:path`, text: 'Edit this page on GitHub' },
    footer: {
      message:
        'MIT licensed. Built with <a href="https://basalt-ui.com">Basalt UI</a>. <a href="https://jkrumm.com/imprint">Imprint and privacy</a>.',
    },
  },
  // llms.txt: the `about` record of project.yaml and the two page lists above (llms.ts).
  buildEnd({ outDir }) {
    const about = parseYaml(readFileSync(new URL('../../../project.yaml', import.meta.url), 'utf8')).about as About
    writeFileSync(join(outDir, 'llms.txt'), llmsText(about, pages, reference))
  },
})
