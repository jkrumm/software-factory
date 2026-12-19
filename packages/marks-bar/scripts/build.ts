import { join } from 'node:path'
import { buildToolbar } from './bundle.ts'

const { file, bytes } = await buildToolbar({ outdir: join(import.meta.dir, '..', 'dist') })
console.log(`${file}: ${bytes} bytes`)
