import { CaretDownIcon, CheckIcon, MagnifyingGlassIcon, PackageIcon, PlusIcon, StackIcon } from '@phosphor-icons/react'
import type { NowModel } from '@software-factory/contract'
import { ControlHome } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { useSizeClass } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Input } from 'basalt-ui/ui/input'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { Sheet, SheetContent, SheetTrigger } from 'basalt-ui/ui/sheet'
import { Status } from 'basalt-ui/ui/status'
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ProductIcon } from '@/components/talk/product-icon'
import { forGroups, forWords, newNameOf, stateOf, type ForProduct } from '@/lib/for-picker'

// The one part that asks for a product: a button with its icon and name, and a searchable list in groups (the list alone
// in a chat's "Move"). Under 840 px
// the list is a sheet from below. basalt-ui's Combobox has no button with its search in the list, so the list is our own.

export interface ForPickerProps {
  /** the products that may be chosen, in the order of their groups */
  on: readonly ForProduct[]
  /** at most four, the newest first */
  used: readonly ForProduct[]
  /** the names of new products in open chats */
  fresh: readonly string[]
  /** the state of each product; undefined while not read */
  now: NowModel['products'] | undefined
  /** the slugs chosen; none or several: a chat over several products. A new product stands alone (`newChoice`) */
  value: readonly string[]
  onValueChange: (value: string[]) => void
}

function Row({
  id,
  active,
  selected,
  sheet,
  onPick,
  onPoint,
  children,
}: {
  id: string
  active: boolean
  selected: boolean
  sheet: boolean
  onPick: () => void
  onPoint: () => void
  children: ReactNode
}) {
  return (
    // the keys are the search field's, which keeps the focus and names the row it stands on
    <div
      id={id}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a row with an icon and a word of state, under a search field that keeps the focus
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      className={cn(
        'scroll-mb-8 flex w-full cursor-default items-center gap-3 rounded-chip px-3 text-sm select-none',
        sheet ? 'min-h-12 text-base' : 'min-h-ctl pointer-coarse:min-h-12',
        active && 'bg-accent',
      )}
      onClick={onPick}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onPick()
      }}
      onPointerMove={onPoint}
      // a mouse press must not take the focus off the search field
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse') event.preventDefault()
      }}
    >
      {children}
    </div>
  )
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <p aria-hidden="true" className="px-3 pt-2 pb-1 text-xs text-muted-foreground">
      {children}
    </p>
  )
}

export function ForList({
  single = false,
  on,
  used,
  fresh,
  now,
  value,
  onValueChange,
  sheet,
  onDone,
  frame,
}: ForPickerProps & {
  /** one product or all of them: a pick ends it, and the last row is the choice of none */
  single?: boolean
  sheet: boolean
  onDone: () => void
  /** Places the list and the row that stays in view below it. */
  frame: (list: ReactNode, severalRow: ReactNode) => ReactNode
}) {
  const list = useId()
  const [query, setQuery] = useState('')
  // unset until he says so: the choice may still be on its way when the list opens
  const [asked, setSeveral] = useState<boolean | null>(null)
  const several = !single && (asked ?? value.length > 1)
  // a move takes a product that exists: no new name is offered there
  const groups = single
    ? forGroups(on, used, query)
        .map((group) => ({ ...group, products: group.products.filter((one) => newNameOf(one.product) === null) }))
        .filter((group) => group.products.length > 0)
    : forGroups(on, used, query, fresh)
  // he asked for a new product with no name typed: the field takes it
  const [naming, setNaming] = useState(false)
  const field = useRef<HTMLDivElement>(null)
  const rows = groups.flatMap((group) => group.products.map((product) => ({ group: group.label, product })))
  // where each group's first row stands among all of them
  const starts = groups.map((_, g) => groups.slice(0, g).reduce((sum, group) => sum + group.products.length, 0))
  // the last row turns one choice into several and back
  const toggleAt = rows.length
  const [active, setActive] = useState(() => {
    const chosen = rows.findIndex((row) => row.product.product === value[0])
    return Math.max(0, chosen)
  })
  const at = Math.min(active, toggleAt)
  const rowId = (index: number) => `${list}-${index}`

  const pick = (index: number) => {
    const row = rows[index]
    if (!row) {
      if (single) {
        onValueChange([])
        onDone()
        return
      }
      setSeveral(!several)
      if (several) onValueChange(value.slice(0, 1))
      return
    }
    const slug = row.product.product
    const name = newNameOf(slug)
    if (name === '') {
      setNaming(true)
      field.current?.querySelector('input')?.focus()
      return
    }
    // a new product is one alone, whatever was checked
    if (several && name === null) {
      // stays several while he unchecks down to one
      setSeveral(true)
      const held = value.filter((one) => newNameOf(one) === null)
      onValueChange(held.includes(slug) ? held.filter((one) => one !== slug) : [...held, slug])
      return
    }
    onValueChange([slug])
    onDone()
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: toggleAt }[event.key]
    if (to !== undefined) {
      event.preventDefault()
      const next = Math.max(0, Math.min(toggleAt, to))
      setActive(next)
      document.getElementById(rowId(next))?.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      // a query that names no product picks nothing
      if (rows.length > 0 || query.trim() === '') pick(at)
    }
  }

  const groupsList = (
    <>
      {groups.map((group, g) => (
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a group of options in a listbox is no fieldset
        <div key={group.label} role="group" aria-label={group.label}>
          <GroupLabel>{group.label}</GroupLabel>
          {group.products.map((product, p) => {
            const own = (starts[g] ?? 0) + p
            const state = stateOf(product.name, now)
            // a name he began before has no repo: the row says so, and is no offer to create
            const begun = fresh.includes(newNameOf(product.product) ?? '')
            const chosen = value.includes(product.product)
            return (
              <Row
                key={product.product}
                id={rowId(own)}
                active={own === at}
                selected={chosen}
                sheet={sheet}
                onPick={() => pick(own)}
                onPoint={() => setActive(own)}
              >
                {newNameOf(product.product) === null ? (
                  <ProductIcon slug={product.product} className="size-icon shrink-0 text-muted-foreground" />
                ) : (
                  <PlusIcon aria-hidden="true" className="size-icon shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">{product.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {begun ? 'no repo yet' : state?.atWork ? <Status tone="good">{state.words}</Status> : state?.words}
                </span>
                <CheckIcon aria-hidden="true" className={cn('size-icon shrink-0', chosen ? undefined : 'invisible')} />
              </Row>
            )
          })}
        </div>
      ))}
      {rows.length === 0 ? <p className="px-3 py-2 text-sm text-muted-foreground">No product by that name</p> : null}
    </>
  )
  const severalRow = (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- it stays in view below the list, so it is its own box
    <div id={`${list}-several`} role="listbox" aria-label="Several products" className="w-full">
      {single ? null : <GroupLabel>Several products</GroupLabel>}
      <Row
        id={rowId(toggleAt)}
        active={at === toggleAt}
        selected={false}
        sheet={sheet}
        onPick={() => pick(toggleAt)}
        onPoint={() => setActive(toggleAt)}
      >
        <StackIcon aria-hidden="true" className="size-icon shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          {single ? 'Several products' : several ? 'One product only' : 'Choose several'}
        </span>
      </Row>
    </div>
  )

  const listbox = (
    <div
      id={list}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a list with icons under a search field: no select
      role="listbox"
      aria-label="Products"
      aria-multiselectable={several}
      className={sheet ? undefined : 'pb-6'}
    >
      {groupsList}
    </div>
  )

  return frame(
    <div className="flex min-h-0 flex-col gap-1" data-testid="for-list">
      <div ref={field} className={cn('pb-1', sheet && 'sticky top-0 z-1 bg-popover')}>
        <ControlHome home="picker">
          <Input
            role="combobox"
            aria-expanded="true"
            aria-controls={`${list} ${list}-several`}
            aria-activedescendant={rowId(at)}
            aria-label="Find a product"
            placeholder={naming ? 'Type its name' : 'Find a product'}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onValueChange={(text) => {
              setQuery(text)
              setActive(0)
            }}
            onKeyDown={onKeyDown}
            start={MagnifyingGlassIcon}
          />
        </ControlHome>
      </div>
      {/* as tall as the window leaves room for under the button; a sheet scrolls by itself */}
      {sheet ? (
        listbox
      ) : (
        <div className="relative">
          {/* oxlint-disable-next-line shadcn/no-arbitrary-values -- what the window leaves under the button, upstream:12070 */}
          <ScrollArea fit="wrap" className="max-h-[calc(100dvh-20rem)]">
            {listbox}
          </ScrollArea>
          {/* the cut may fall under a group's name, which then reads as an empty group */}
          <div
            aria-hidden="true"
            // oxlint-disable-next-line basalt/tw-off-law -- a fade into the popover's surface, upstream:12070
            className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-popover to-transparent"
          />
        </div>
      )}
    </div>,
    severalRow,
  )
}

export function ForPicker(props: ForPickerProps) {
  const [open, setOpen] = useState(false)
  // each opening starts with an empty search, also one that comes before the last list has faded out
  const [turn, setTurn] = useState(0)
  const change = (next: boolean) => {
    if (next) setTurn((n) => n + 1)
    setOpen(next)
  }
  const sheet = useSizeClass() === 'compact'
  const { on, value } = props
  const one = value.length === 1 ? on.find((product) => product.product === value[0]) : undefined
  const isNew = value.length === 1 && newNameOf(value[0] ?? '') !== null
  const words = forWords(value, on)
  const button = <Button variant="secondary" aria-label={`For: ${words}`} disabled={on.length === 0} />
  const face = (
    <>
      {one ? (
        <ProductIcon slug={one.product} />
      ) : isNew ? (
        <PlusIcon />
      ) : value.length === 0 ? (
        <StackIcon />
      ) : (
        <PackageIcon />
      )}
      <span className="min-w-0 truncate">{words}</span>
      <CaretDownIcon />
    </>
  )
  const list = (frame: (rows: ReactNode, severalRow: ReactNode) => ReactNode) => (
    <ForList key={turn} {...props} sheet={sheet} onDone={() => setOpen(false)} frame={frame} />
  )
  if (sheet)
    return (
      <Sheet open={open} onOpenChange={change} present="bottom" fill>
        <SheetTrigger render={button}>{face}</SheetTrigger>
        {list((rows, severalRow) => (
          <SheetContent title="For whom?" className="mx-auto max-w-160" footer={severalRow}>
            {rows}
          </SheetContent>
        ))}
      </Sheet>
    )
  return (
    <Popover open={open} onOpenChange={change} present="popup">
      <PopoverTrigger render={button}>{face}</PopoverTrigger>
      <PopoverContent aria-label="For whom?" align="start" className="w-90">
        {list((rows, severalRow) => (
          <>
            {rows}
            <div className="border-t border-border">{severalRow}</div>
          </>
        ))}
      </PopoverContent>
    </Popover>
  )
}
