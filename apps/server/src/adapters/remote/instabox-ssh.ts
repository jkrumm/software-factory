/**
 * The ssh access to a rented machine: an own key, the provider's short-lived certificate for it, its host CA and the
 * ssh config that names them under one alias, the host entry's `target`. `~/.ssh/config` includes the file, so ssh, git
 * and rsync reach the machine by that alias and no secret is ever a user name or an argument. The machine user's id is in
 * the file, nothing else of the account.
 */
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { helperEnv, type RunProcess, runHelper } from '../intake/process.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import type { RentedConnection } from './instabox-api.ts'

/** Under `~/.ssh`: the directory whose `config` the owner's ssh config includes (`Include factory-instabox/config`). */
const SSH_DIR = 'factory-instabox'
const KEYGEN_TIMEOUT_MS = 10_000

const Held = z.object({ machine: z.string(), expiresAt: z.string() })

export interface RentedAccess {
  /** when the certificate for this machine ends; null: there is none for it */
  expiresAt(machine: string): Promise<Date | null>
  publicKey(): Promise<Result<string>>
  keep(machine: string, connection: RentedConnection): Promise<Result<void>>
}

export function rentedAccess(input: { home: string; alias: string; run?: RunProcess }): RentedAccess {
  const run = input.run ?? runHelper
  const dir = join(input.home, '.ssh', SSH_DIR)
  const key = join(dir, 'key')
  const held = join(dir, 'held.json')
  const put = async (name: string, content: string): Promise<void> => {
    const path = join(dir, name)
    await writeFile(`${path}.new`, content, { mode: 0o600 })
    await rename(`${path}.new`, path)
  }
  return {
    async expiresAt(machine) {
      // no file, or one that does not read, is no certificate: the next connection writes it again
      try {
        const found = Held.parse(JSON.parse(await readFile(held, 'utf8')))
        return found.machine === machine ? new Date(found.expiresAt) : null
      } catch {
        return null
      }
    },
    async publicKey() {
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        await chmod(dir, 0o700)
        const existing = await readFile(`${key}.pub`, 'utf8').catch(() => null)
        if (existing !== null) return ok(existing.trim())
        const made = await run(
          ['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'factory', '-f', key],
          KEYGEN_TIMEOUT_MS,
          helperEnv(),
        )
        if (made.exit !== 0) return err(portError('refused', `ssh-keygen failed (exit ${made.exit ?? 'timeout'})`))
        return ok((await readFile(`${key}.pub`, 'utf8')).trim())
      } catch (error: unknown) {
        return err(portError('unreadable', `the ssh key could not be read or made: ${String(error)}`))
      }
    },
    async keep(machine, connection) {
      const { host, port } = connection
      try {
        await put('key-cert.pub', `${connection.certificate}\n`)
        await put('known_hosts', `@cert-authority [${host}]:${port} ${connection.hostTrust.publicKey}\n`)
        await put(
          'config',
          [
            '# written by the factory, renewed with its certificate',
            `Host ${input.alias}`,
            `  HostName ${host}`,
            `  Port ${port}`,
            `  User ${connection.username}`,
            `  IdentityFile ${key}`,
            `  CertificateFile ${join(dir, 'key-cert.pub')}`,
            `  UserKnownHostsFile ${join(dir, 'known_hosts')}`,
            '  IdentitiesOnly yes',
            '  IdentityAgent none',
            '',
          ].join('\n'),
        )
        await put('held.json', JSON.stringify({ machine, expiresAt: connection.expiresAt }))
        return ok(undefined)
      } catch (error: unknown) {
        return err(portError('refused', `the ssh certificate could not be written: ${String(error)}`))
      }
    },
  }
}
