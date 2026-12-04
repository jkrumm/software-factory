import { createFormat } from 'basalt-ui'

/** The Console's formatter outside React: the provider's locale (main.tsx) and the browser's own zone. */
export const format = createFormat({ locale: 'en-GB', timeZone: 'host' })
