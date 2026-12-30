/** This bundle's id: the base-36 time of its build (`vite.config.ts`), baked into the entry chunk. */
// a test runs with no build, so with no id
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : ''
