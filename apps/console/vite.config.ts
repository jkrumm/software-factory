import { readFileSync } from 'node:fs'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { basalt } from 'basalt-ui/vite'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { buildId } from './scripts/build-id.ts'

const tokensCss = readFileSync(new URL('./src/styles/tokens.css', import.meta.url), 'utf8')

/** The value of a `--basalt-*` token inside the generated block of one theme. */
function tokenValue(theme: 'dark' | 'light', name: string): string {
  const selector = theme === 'dark' ? ":root[data-theme='dark']" : ":root,\n:root[data-theme='light']"
  const start = tokensCss.indexOf(`${selector} {`)
  if (start === -1) throw new Error(`tokens.css has no ${theme} block: run \`bun run tokens\``)
  const end = tokensCss.indexOf('\n}', start)
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(tokensCss.slice(start, end))
  if (!match?.[1]) throw new Error(`tokens.css has no ${name} in its ${theme} block`)
  return match[1].trim()
}

const darkSurface = tokenValue('dark', '--basalt-canvas')
const lightSurface = tokenValue('light', '--basalt-canvas')

/** `<meta name="theme-color">` for each colour scheme, from the tokens. */
const themeColorMeta = (): Plugin => ({
  name: 'console-theme-color',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: { name: 'theme-color', content: darkSurface, media: '(prefers-color-scheme: dark)' },
      injectTo: 'head',
    },
    {
      tag: 'meta',
      attrs: { name: 'theme-color', content: lightSurface, media: '(prefers-color-scheme: light)' },
      injectTo: 'head',
    },
  ],
})

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // The server's CSP is `font-src 'self'`: a font inlined as a data: URL would be blocked.
  build: {
    assetsInlineLimit: 0,
    // The routes stay in the entry except the two split below, and the libraries are chunks of their own beside it: loaded with the entry as
    // before, and no one file passes the service worker's precache limit (2 MiB, the build fails over it).
    rolldownOptions: {
      output: {
        // a grammar and a theme of the code highlighter go to assets/code/, which workbox leaves out of the precache (globIgnores below):
        // a device loads one the first time a block in its language or theme shows. Two themes stay precached: basalt-ui loads them
        // when the highlighter starts, and a failed load there is kept for the whole page, so a theme missing on the device would turn
        // highlighting off until a reload.
        chunkFileNames: (chunk) => {
          const startup =
            /@shikijs[\\/]themes[\\/](?:[^\\/]+[\\/])*(?:github-dark-default|github-light-high-contrast)\.m?js/
          const code = /@shikijs[\\/](langs|themes)[\\/]/
          const ids = [chunk.facadeModuleId ?? '', ...chunk.moduleIds]
          if (ids.some((id) => startup.test(id))) return 'assets/[name]-[hash].js'
          return ids.some((id) => code.test(id)) ? 'assets/code/[name]-[hash].js' : 'assets/[name]-[hash].js'
        },
        codeSplitting: {
          groups: [
            // the shared runtime, the icon set and the Markdown stack the entry draws with: chunks of their own, loaded with the entry as before
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'icons', test: /node_modules[\\/]@phosphor-icons[\\/]/ },
            {
              name: 'markdown',
              test: /node_modules[\\/](micromark[^\\/]*|mdast-[^\\/]+|hast-[^\\/]+|unist-[^\\/]+|unified|vfile[^\\/]*|remend|react-markdown|markdown-table|@ungap)[\\/]/,
            },
            { name: 'vendor', test: /node_modules[\\/](@tanstack|@base-ui|@floating-ui)[\\/]/ },
            // basalt-ui's parts run on UI SDK: a chunk of its own, or it rides in the basalt chunk past the limit
            { name: 'ui-sdk', test: /node_modules[\\/]@ui-sdk[\\/]/ },
            // the shipped parts every screen draws with: the entry and they together passed the limit
            // its scripts alone: its stylesheet stays where the app imports it, so the order of rules does not move
            // `content` (the Markdown renderer) stays out: only the artifacts route loads it, in its own chunk
            // its charts and tables are the heaviest parts: apart, the rest of basalt-ui keeps the room the budget asks
            { name: 'basalt-charts', test: /node_modules[\\/]basalt-ui[\\/]dist[\\/](charts|table)[\\/].*\.[cm]?js$/ },
            { name: 'basalt', test: /node_modules[\\/]basalt-ui[\\/](?!dist[\\/]content[\\/]).*\.[cm]?js$/ },
            // zod's schemas read its jitless setting when built: its own chunk evaluates before the app's, so zod-csp's config runs first
            { name: 'zod', test: /node_modules[\\/]zod[\\/]|src[\\/]lib[\\/]zod-csp/ },
          ],
        },
      },
    },
  },
  define: { __BUILD_ID__: JSON.stringify(buildId(fileURLToPath(new URL('../..', import.meta.url)))) },
  plugins: [
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
      // the artifacts route (the Markdown renderer) and Work (basalt's table, board and chain) are chunks of their own; the other routes stay in the entry
      codeSplittingOptions: {
        defaultBehavior: [],
        splitBehavior: ({ routeId }) =>
          routeId === '/_reading/artifacts/$id' || routeId === '/work/' ? [['component']] : undefined,
      },
    }),
    react(),
    tailwindcss(),
    // the pre-paint theme script is public/theme-init.js: the Console's CSP forbids inline scripts
    basalt({ themeScript: false }),
    themeColorMeta(),
    VitePWA({
      registerType: 'autoUpdate',
      strategies: 'generateSW',
      injectRegister: false,
      includeAssets: ['icons/mark.svg', 'icons/favicon.ico', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'Software Factory',
        short_name: 'Factory',
        display: 'standalone',
        id: '/',
        start_url: '/',
        scope: '/',
        // a link into the Console opens in the installed window, where the system captures links
        launch_handler: { client_mode: 'navigate-existing' },
        theme_color: darkSurface,
        background_color: darkSurface,
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        // the artifact frame is a document of its own, served under its own policy: never the app shell, never precached
        navigateFallbackDenylist: [/^\/v1\//, /^\/health/, /^\/frame/, /^\/marks/],
        globIgnores: ['frame.html', 'frame/**', 'assets/code/**'],
        cleanupOutdatedCaches: true,
        // `injectRegister: false` (the app registers the worker itself, update.ts) makes the plugin skip its autoUpdate
        // defaults: without these two a new worker waits for ever behind the one that controls the open window
        skipWaiting: true,
        clientsClaim: true,
        importScripts: ['sw-skip-waiting.js'],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest}'],
      },
      devOptions: { enabled: false },
    }),
  ],
})
