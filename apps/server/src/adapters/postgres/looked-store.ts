import type { SQL } from 'bun'

/** `factory.looked`: one time per plan or ship, the latest look. */
export async function markLooked(sql: SQL, subject: string, at: Date): Promise<void> {
  await sql`
    INSERT INTO factory.looked (subject, at) VALUES (${subject}, ${at})
    ON CONFLICT (subject) DO UPDATE SET at = GREATEST(factory.looked.at, excluded.at)`
}
