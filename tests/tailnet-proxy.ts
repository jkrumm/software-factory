/** What the tailnet's proxy adds to a request from another device (a made-up peer): the Console listener's writes need it. */
export const PROXIED = { 'x-forwarded-for': '100.101.102.103' }
