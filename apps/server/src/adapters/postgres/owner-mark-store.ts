import type { SQL } from 'bun'

/** His marks that are one row each and nobody else's: a product pinned in the rail, a result called "not useful". */
export async function pinProduct(sql: SQL, product: string, at: Date | null): Promise<void> {
  if (at === null) await sql`DELETE FROM factory.product_pins WHERE product = ${product}`
  else
    await sql`INSERT INTO factory.product_pins (product, at) VALUES (${product}, ${at}) ON CONFLICT (product) DO NOTHING`
}

export async function pinnedProducts(sql: SQL): Promise<ReadonlySet<string>> {
  const rows = (await sql`SELECT product FROM factory.product_pins`) as { product: string }[]
  return new Set(rows.map((row) => row.product))
}

/** `at` null takes the mark back. */
export async function markNotUseful(sql: SQL, subject: string, at: Date | null): Promise<void> {
  if (at === null) await sql`DELETE FROM factory.not_useful WHERE subject = ${subject}`
  else
    await sql`INSERT INTO factory.not_useful (subject, at) VALUES (${subject}, ${at})
      ON CONFLICT (subject) DO UPDATE SET at = GREATEST(factory.not_useful.at, excluded.at)`
}
