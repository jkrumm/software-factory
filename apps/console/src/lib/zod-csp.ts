import { config } from 'zod'

// zod's JIT probe runs `new Function('')` inside a try/catch; the Console's CSP (script-src 'self') reports the caught
// call as a violation on every page. jitless skips the probe; parsing is the same, only the object fast path is off.
config({ jitless: true })
