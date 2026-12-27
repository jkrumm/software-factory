import { type ErrandList, plainText, type YoursModel } from '@software-factory/contract'
import { XIcon } from '@phosphor-icons/react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { cn, vars } from 'basalt-ui/core/cn'
import { useHotkey } from 'basalt-ui/shell'
import { Button } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { useEffect } from 'react'
import { checkErrand } from '@/lib/api'
import { OWNER_ROOTS } from '@/lib/needs'
import { endWords, goingWords, leftAs, progressWords, sitting, type SittingStep, withMatters } from '@/lib/sitting'
import { useEndedErrands } from '@/queries/needs'
import { MatterView } from './matter.tsx'
import { useOpenMatter } from './open.ts'

/** A matter that ended stands with its proof this long before the next comes. */
const PROOF_MS = 3_000
/** How often the open matter's check is asked to run. */
const CHECK_EVERY_MS = 20_000

/** One matter alone on the screen, above it one bar per matter as wide as its minutes. */
export function Sitting({ yours }: { yours: YoursModel }) {
  const [kept] = useControl(sitting)
  const now = useNow(30_000)
  const navigate = useNavigate()
  const state = withMatters(kept, yours.matters, now)
  useEffect(() => {
    if (state !== kept) sitting.set(state)
  }, [state, kept])

  const leave = () => {
    sitting.set(null)
    void navigate({ to: '/yours' })
  }
  useHotkey('Escape', leave)

  const current = state.steps.find((step) => step.left === undefined)
  return (
    <dialog
      open
      aria-modal="false"
      aria-label="At the MacBook"
      data-testid="sitting"
      className="fixed inset-0 z-overlay size-full max-h-none max-w-none bg-surface text-foreground"
    >
      <ScrollArea className="max-h-full">
        <div className="grid gap-6 p-4" data-shot="sitting">
          <div className="flex items-center gap-4">
            <div className="flex min-w-0 flex-1 gap-1" data-testid="sitting-bars">
              {state.steps.map((step) => (
                <span
                  key={step.id}
                  style={vars({ '--grow': `${step.minutes || 1}` })}
                  className={cn(
                    'h-1.5 grow-(--grow) rounded-full',
                    step.left === 'done' ? 'bg-muted-foreground' : step.id === current?.id ? 'bg-primary' : 'bg-muted',
                  )}
                />
              ))}
            </div>
            <Button variant="ghost" size="sm" shape="icon" aria-label="Leave" onClick={leave}>
              <XIcon />
            </Button>
          </div>
          <div className="mx-auto grid w-full max-w-3xl gap-4">
            {current ? (
              <SittingMatter key={current.id} step={current} steps={state.steps} />
            ) : (
              <End state={state} now={now} leave={leave} />
            )}
          </div>
        </div>
      </ScrollArea>
    </dialog>
  )
}

/** The words that prove a matter ended: the check's or the dialog's, where a person can read them. */
function proofWords(closed: ErrandList['errands']): string {
  if (closed.some((errand) => errand.closedKind === 'turned_back')) return 'The agent tries it itself.'
  if (endedAs(closed) === 'gone') return 'It is no longer on your list.'
  const said = closed.flatMap((errand) => plainText(errand.doneNote) ?? [])[0]
  return said ? `Done. ${said}` : 'Done.'
}

/** How an ended matter leaves: handed back, turned away or replaced is off the list and yet nothing he did. */
function endedAs(closed: ErrandList['errands']): 'done' | 'gone' {
  return closed.some((errand) => errand.closedKind === 'done' || errand.closedKind === 'not_needed') ? 'done' : 'gone'
}

function SittingMatter({ step, steps }: { step: SittingStep; steps: readonly SittingStep[] }) {
  // a step is over only when none of its Errands is in an open matter: one can end while the rest of the matter waits
  const { yours, matter, items } = useOpenMatter(step.id, step.ids)
  const client = useQueryClient()
  const later = matter !== undefined && yours.data?.later.some((one) => one.id === matter.id) === true
  const ended = yours.data !== undefined && (matter === undefined || later)

  const closed = useEndedErrands(step.ids, ended && !later)
  const how = later ? 'later' : closed && endedAs(closed)
  const leave = (left: NonNullable<SittingStep['left']>) => {
    const kept = sitting.get()
    if (kept) sitting.set(leftAs(kept, step.id, left, Date.now()))
  }

  useEffect(() => {
    if (!ended || how === undefined) return undefined
    const timer = setTimeout(() => {
      const kept = sitting.get()
      if (kept) sitting.set(leftAs(kept, step.id, how, Date.now()))
    }, PROOF_MS)
    return () => clearTimeout(timer)
  }, [ended, how, step.id])

  // the check of the open matter runs on: what is done leaves by itself
  const checked = !ended && matter !== undefined && matter.checks !== 'none' ? matter.ids.join(' ') : ''
  useEffect(() => {
    if (checked === '') return undefined
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async () => {
      for (const id of checked.split(' ')) {
        const reply = await checkErrand(id).catch(() => null)
        if (stopped) return
        if (reply?.errand.doneAt)
          await Promise.all(OWNER_ROOTS.map((root) => client.invalidateQueries({ queryKey: [root] })))
      }
      if (!stopped) timer = setTimeout(() => void look(), CHECK_EVERY_MS)
    }
    timer = setTimeout(() => void look(), CHECK_EVERY_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [checked, client])

  return (
    <>
      <p className="text-sm text-muted-foreground">{progressWords(steps, step.id)}</p>
      {ended ? (
        <output className="grid gap-1" data-testid="sitting-proof">
          <span className="text-2xl font-semibold tracking-tight text-balance">{step.act}</span>
          <span className="wrap-anywhere text-muted-foreground">
            {later ? 'It comes back later.' : closed && proofWords(closed)}
          </span>
        </output>
      ) : matter ? (
        <>
          <MatterView key={matter.id} matter={matter} items={items} sitting onDone={() => undefined} />
          <Button variant="ghost" size="sm" className="justify-self-start" onClick={() => leave('skipped')}>
            Skip
          </Button>
        </>
      ) : null}
    </>
  )
}

function End({ state, now, leave }: { state: ReturnType<typeof withMatters>; now: number; leave: () => void }) {
  const done = state.steps.filter((step) => step.left === 'done')
  return (
    <div className="grid gap-4" data-testid="sitting-end">
      <p className="text-2xl font-semibold tracking-tight text-balance">
        {state.steps.length === 0 ? 'Nothing waits at the MacBook.' : endWords(state, now)}
      </p>
      {done.length === 0 ? null : (
        <ul className="grid gap-1 text-muted-foreground">
          {done.map((step) => (
            <li key={step.id} className="wrap-anywhere">
              {[step.act, goingWords(step)].filter(Boolean).join(': ')}
            </li>
          ))}
        </ul>
      )}
      <Button variant="primary" className="justify-self-start" onClick={leave}>
        <XIcon />
        Back to Yours
      </Button>
    </div>
  )
}
