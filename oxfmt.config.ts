import base from 'basalt-config/oxfmt.json' with { type: 'json' }

export default {
  ...base,
  // The repo's width since before the shared base; the base is 100.
  printWidth: 120,
  sortPackageJson: false,
  ignorePatterns: [
    '**/*.md',
    'docs/**',
    '.claude/**',
    '.basalt/**',
    '.oxlintrc.basalt.json',
    '.stylelintrc.basalt.json',
    'apps/console/src/styles/basalt.tokens.css',
    'bun.lock',
    'deploy/**',
    'node_modules/**',
    'apps/console/src/routeTree.gen.ts',
    'apps/console/src/styles/tokens.css',
    'apps/console/dist/**',
    'apps/console/components.json',
    'schema/project.schema.json',
    'schema/about.schema.json',
  ],
}
