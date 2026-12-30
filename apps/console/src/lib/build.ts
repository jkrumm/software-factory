/** This bundle's id: a hash of its sources (`scripts/build-id.ts`), baked into the entry chunk. Equal sources, equal id. */
// a test runs with no build, so with no id
export const BUILD_ID: string = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : ''
