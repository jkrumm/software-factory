import * as z from 'zod'

// `GET /v1/accounts`: the accounts as `packages/accounts` judges them (`claude-account status --json`), plus what only the
// factory knows: the leads running on it. The fields of the first group are the package's
// and are named as it names them (snake_case); the second group keeps the names the Console's cards read today.

const nullableString = z.string().nullable()
const nullableNumber = z.number().nullable()

const MODE_KINDS = ['normal', 'drain', 'reserve', 'paused'] as const

/** The mode in force: its kind, where it came from (an override set at runtime or the registry) and when it ends. */
export const AccountMode = z
  .object({
    kind: z.enum(MODE_KINDS),
    for: nullableString,
    until: nullableString,
    until_at: nullableString,
    why: nullableString,
    source: z.enum(['override', 'registry']),
    set_at: nullableString,
    set_on: nullableString,
    /** an override record exists that is no longer in force (ended or cleared) */
    expired: z.boolean(),
  })
  .meta({ id: 'AccountMode' })
export type AccountMode = z.infer<typeof AccountMode>

export const AccountLane = z
  .object({
    open: z.boolean(),
    /** 1-based place in the lane's order, null when closed */
    position: nullableNumber,
    reason: nullableString,
    /** why it takes no work: one of the package's codes (`paused`, `session-max`, `weekly-ceiling`, ...), null when open */
    closed: nullableString,
    why: nullableString,
    opens_at: nullableString,
  })
  .meta({ id: 'AccountLane' })

export const AccountRow = z
  .object({
    id: z.string(),
    plan: z.string(),
    units: z.object({ session: z.number(), weekly: z.number() }),
    enabled: z.boolean(),
    auth_ok: z.boolean(),
    exhausted_until: nullableString,
    /** each limit with its percent, reset and the age of the sample: `session`, `weekly_all`, `weekly_scoped` */
    limits: z.array(z.record(z.string(), z.unknown())),
    mode: AccountMode,
    reserve: z
      .object({
        for: z.string(),
        known: z.boolean(),
        unused: nullableNumber,
        budget_left: nullableNumber,
        released: z.boolean(),
      })
      .nullable(),
    /** the first reason it takes no work in any lane; null when it is open */
    closed: z.object({ closed: z.string(), why: z.string(), opens_at: nullableString }).nullable(),
    /** per lane: whether it takes work, its place and why not */
    lanes: z.record(z.string(), AccountLane),
    forecast: z
      .object({
        method: z.string(),
        weekly_at_reset: z.number(),
        full_at: nullableString,
        full_at_week: nullableString,
        waste_percent: z.number(),
        waste_units: z.number(),
        burn_per_hour: z.number(),
        basis_hours: z.number(),
      })
      .nullable(),
    resets: z.array(
      z.object({
        at: z.string(),
        weekly: nullableNumber,
        scoped: nullableNumber,
        modes: z.array(z.string()),
        rule: nullableString,
        closed_hours: z.number(),
        manual: z.boolean(),
      }),
    ),
    /** the Issues whose leads run on it now (`issue_12`) */
    leads: z.array(z.string()),
    // the card fields, as the newest poll read them (`ReadAccountQuota`)
    account: z.string(),
    fiveHourUsed: nullableNumber,
    weeklyUsed: nullableNumber,
    fiveHourResetsAt: nullableString,
    weeklyResetsAt: nullableString,
    exhaustedUntil: nullableString,
    fresh: z.boolean(),
    /** 1-based place in the order new leads are given accounts (the bulk lane); null: closed, or the reading is stale */
    rank: z.number().int().nullable(),
    rankReason: nullableString,
  })
  .meta({ id: 'AccountRow' })
export type AccountRow = z.infer<typeof AccountRow>

/**
 * One row of `claude-account health`: a check of one account's login or quota on one machine, graded by the package
 * (`ok`, `warn`, `fail`). A login row carries when it ends and the days left; a row with `id` `-` is about the machine
 * (unreachable, or ssh to the peer failing run after run).
 */
export const AccountHealthRow = z
  .object({
    machine: z.string(),
    id: z.string(),
    check: z.enum(['reach', 'login', 'quota']),
    state: z.enum(['ok', 'warn', 'fail']),
    detail: z.string(),
    /** the shell command that repairs it, run on the MacBook; null when there is none */
    fix: nullableString,
    via: z.enum(['core', 'ssh']).optional(),
    ends_at: z.string().optional(),
    days_left: z.number().optional(),
    /** a reach row of the peer: when the run of failed calls began */
    since: z.string().optional(),
  })
  .meta({ id: 'AccountHealthRow' })
export type AccountHealthRow = z.infer<typeof AccountHealthRow>

/** The package's health rows of this machine and its peer, with when they were read; null before the first read. */
export const AccountsHealth = z
  .object({ at: z.string(), rows: z.array(AccountHealthRow) })
  .meta({ id: 'AccountsHealth' })
export type AccountsHealth = z.infer<typeof AccountsHealth>

const Band = z.object({ low: z.number(), usual: z.number(), high: z.number() })

/**
 * The package's forecast of the whole pool (accounts.md §Pool): what all accounts together have left per day, what expires
 * unused at each reset and when the pool runs dry, in units. It names an account by its id only.
 */
export const AccountsPool = z
  .object({
    method: z.string(),
    units: z.number(),
    accounts: z.number(),
    basis_days: z.number(),
    per_day: z.object({ quiet: z.number(), usual: z.number(), busy: z.number() }),
    week_percent: z.number(),
    left_now: z.number(),
    past: z.array(z.object({ at: z.string(), left: z.number() })),
    changes: z.array(z.object({ at: z.string(), factor: z.number() })),
    each: z.array(
      z.object({
        id: z.string(),
        units: z.number(),
        used: z.number(),
        reset: nullableString,
        unused: z.number(),
        full_at: nullableString,
      }),
    ),
    days: z.array(z.object({ at: z.string(), factor: z.number(), left: Band })),
    expiring: z.array(Band.extend({ at: z.string() })),
    runs_out: z.object({ usual: nullableString, busy: nullableString }),
    warning: nullableString,
    /** the factory's own: worth a look on a card, because they run short, a third goes unused while plans are open, or only his hands help */
    speaks: z.boolean(),
  })
  .meta({ id: 'AccountsPool' })
export type AccountsPool = z.infer<typeof AccountsPool>

/** One offer of the provider that runs now (accounts.md §Offers); `used` and `maybe_used` name accounts of this view. */
export const AccountOffer = z
  .object({
    id: z.string(),
    kind: z.enum(['reset', 'price']),
    from: z.string(),
    to: z.string(),
    accounts: z.union([z.number().int(), z.literal('all')]),
    /** a reset of one model's usage only; null: a full reset or a price */
    model: nullableString,
    note: z.string(),
    /** the offer in one line for a person; null or absent: the offers file has none */
    words: nullableString.optional(),
    source: z.string(),
    used: z.array(z.string()),
    maybe_used: z.array(z.string()),
  })
  .meta({ id: 'AccountOffer' })
export type AccountOffer = z.infer<typeof AccountOffer>

const PurposeName = z.enum(['research', 'building', 'you'])

/** The order for short weeks and what it holds now (accounts.md §The order for short weeks). */
export const ShortOrderView = z
  .object({
    on: z.boolean(),
    /** who stops first, second and last */
    order: z.array(PurposeName),
    /** the used percent of all accounts at which each place stops while the week is short */
    ceilings: z.array(z.number()),
    /** on, and the pool is forecast to run out before the next reset */
    active: z.boolean(),
    used_percent: z.number().nullable(),
    runs_out: z.string().nullable(),
    ends_at: z.string().nullable(),
    held: z.array(PurposeName),
    /** the first time it ever stopped something; null when it never did */
    first_stop: z
      .object({ at: z.string(), held: z.array(PurposeName) })
      .nullable()
      .optional(),
  })
  .meta({ id: 'ShortOrderView' })
export type ShortOrderView = z.infer<typeof ShortOrderView>

const AccountResetAt = z.object({ at: z.string(), before: z.number() })

/**
 * `GET /v1/accounts/lines`: the weekly percent used by the hour, 14 days back and 14 ahead at the usual pace, of each
 * account and of the pool together. Its own read, so `GET /v1/accounts` does not grow with it.
 */
export const AccountLines = z
  .object({
    at: z.string(),
    /** the time of the first value of every `used`; each next one is `step_h` hours later */
    start: z.string(),
    step_h: z.number(),
    /** the place of `at` in every `used`; the values after it are the forecast */
    now: z.number().int(),
    accounts: z.array(
      z.object({
        id: z.string(),
        /** null: not known then. An account outside the forecast ends at `now` */
        used: z.array(z.number().nullable()),
        /** the falls to zero at their exact time, with the value before each */
        resets: z.array(AccountResetAt),
      }),
    ),
    /** the accounts of the pool together; null: no account takes work */
    all: z
      .object({
        used: z.array(z.number().nullable()),
        resets: z.array(AccountResetAt.extend({ after: z.number() })),
      })
      .nullable(),
    /** why nothing is forecast, null when it is */
    reason: z.string().nullable(),
  })
  .meta({ id: 'AccountLines' })
export type AccountLines = z.infer<typeof AccountLines>

/** `POST /v1/accounts/short-order`: turn the order on or off, or store a new one; what is left out stays. */
export const ShortOrderBody = z
  .object({
    on: z.boolean().optional(),
    order: z
      .array(PurposeName)
      .refine((order) => order.length === 3 && new Set(order).size === 3, 'name each purpose once')
      .optional(),
  })
  .meta({ id: 'ShortOrderBody' })
export type ShortOrderBody = z.infer<typeof ShortOrderBody>

export const AccountsView = z
  .object({
    schema: z.number().int(),
    at: z.string(),
    machine: z.string(),
    /** the picker's rule version */
    rule: z.string(),
    default_account: z.string(),
    lanes: z.array(z.string()),
    accounts: z.array(AccountRow),
    /** the logins' health per machine as the package last read it (`claude-account health`, the keepalive) */
    health: AccountsHealth.nullable(),
    pool: AccountsPool.nullable(),
    /** why there is no pool forecast */
    pool_reason: nullableString,
    offers: z.array(AccountOffer).optional(),
    short_order: ShortOrderView.optional(),
  })
  .meta({ id: 'AccountsView' })
export type AccountsView = z.infer<typeof AccountsView>

/** `POST /v1/accounts/:id/mode`: a mode override; `until` is an ISO time or `reset` (drain without one lasts to the reset). */
export const AccountModeBody = z
  .object({
    mode: z.enum(MODE_KINDS),
    /** reserve only: the model whose unused allowance the account holds */
    for: z.string().min(1).optional(),
    until: z.string().min(1).optional(),
    why: z.string().min(1).optional(),
  })
  .meta({ id: 'AccountModeBody' })
export type AccountModeBody = z.infer<typeof AccountModeBody>

export const AccountModeAnswer = z.object({ account: z.string(), mode: AccountMode }).meta({ id: 'AccountModeAnswer' })
export type AccountModeAnswer = z.infer<typeof AccountModeAnswer>
