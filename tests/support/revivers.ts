/** What brings back a server that Bun's test timeout killed; `revive-servers.ts` runs each before every test. */
export const revivers = new Set<() => Promise<void>>()
