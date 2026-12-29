import { PackageIcon, PlusIcon, StackIcon } from '@phosphor-icons/react'
import type { NowModel } from '@software-factory/contract'
import { ControlHome } from 'basalt-ui/controls'
import { Combobox } from 'basalt-ui/ui/combobox'
import { Status } from 'basalt-ui/ui/status'
import { useRef, useState, useEffect } from 'react'
import { ProductIcon, productIcon } from '@/components/talk/product-icon'
import { forGroups, forWords, newChoice, newNameOf, stateOf, type ForProduct } from '@/lib/for-picker'

// The one part that asks for a product: basalt-ui's Combobox behind a button, its list in groups with a search field on
// top. The groups and the search over them are ours (`lib/for-picker`), so the Combobox ranks nothing.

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

/** The row that asks for the name of a new product, before one is typed. */
const UNNAMED = newChoice('')

const asListed = <T,>(_query: string, rows: readonly T[]): readonly T[] => rows

/** What Base UI gives as the reason when the words in the search field are his. */
const TYPED = new Set(['input-change', 'input-paste', 'input-clear'])

export function ForPicker({
  single = false,
  startOpen = false,
  on,
  used,
  fresh,
  now,
  value,
  onValueChange,
  onDone,
}: ForPickerProps & {
  /** one product or all of them: a pick ends it, and the row under the list is the choice of none */
  single?: boolean
  /** the list is what he asked for: it opens at once */
  startOpen?: boolean
  onDone?: () => void
}) {
  const [open, setOpen] = useState(false)
  // a combobox told to be open on its first render does not open: it is asked to once it stands
  useEffect(() => {
    if (!startOpen) return
    const frame = requestAnimationFrame(() => setOpen(true))
    return () => cancelAnimationFrame(frame)
  }, [startOpen])
  const [query, setQuery] = useState('')
  // unset until he says so: the choice may still be on its way when the list opens
  const [asked, setSeveral] = useState<boolean | null>(null)
  const several = !single && (asked ?? value.length > 1)
  // he asked for a new product with no name typed: the field takes it
  const [naming, setNaming] = useState(false)
  // the pick that is on its way leaves the list open
  const stays = useRef(false)

  // a move takes a product that exists: no new name is offered there
  const groups = single
    ? forGroups(on, used, query)
        .map((group) => ({ ...group, products: group.products.filter((one) => newNameOf(one.product) === null) }))
        .filter((group) => group.products.length > 0)
    : forGroups(on, used, query, fresh)
  const options = groups.map((group) => ({
    label: group.label,
    options: group.products.map((product) => ({
      value: product.product,
      label: naming && product.product === UNNAMED ? 'Type its name in the search' : product.name,
      icon: newNameOf(product.product) === null ? productIcon(product.product) : PlusIcon,
    })),
  }))

  const change = (next: boolean) => {
    // each opening starts with an empty search and as the choice stands
    if (next) {
      setQuery('')
      setNaming(false)
      setSeveral(null)
    }
    setOpen(next)
    if (!next) onDone?.()
  }

  const pick = (next: string | string[] | null) => {
    const picked = next === null ? [] : [next].flat()
    if (picked.includes(UNNAMED)) {
      stays.current = true
      setNaming(true)
      return
    }
    // a new product is one alone, whatever was checked
    const begun = picked.find((one) => newNameOf(one) !== null && !value.includes(one))
    if (begun !== undefined) {
      onValueChange([begun])
      change(false)
      return
    }
    // stays several while he unchecks down to one
    if (several) setSeveral(true)
    onValueChange(picked.filter((one) => newNameOf(one) === null))
  }

  const words = forWords(value, on)
  const one = value.length === 1 ? on.find((product) => product.product === value[0]) : undefined
  const face = (
    <>
      {one ? (
        <ProductIcon slug={one.product} className="size-icon shrink-0 text-muted-foreground" />
      ) : value.length === 1 && newNameOf(value[0] ?? '') !== null ? (
        <PlusIcon aria-hidden="true" className="size-icon shrink-0 text-muted-foreground" />
      ) : value.length === 0 ? (
        <StackIcon aria-hidden="true" className="size-icon shrink-0 text-muted-foreground" />
      ) : (
        <PackageIcon aria-hidden="true" className="size-icon shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 truncate">{words}</span>
    </>
  )

  return (
    <ControlHome home="picker">
      <Combobox<string, boolean>
        trigger="button"
        aria-label={`For: ${words}`}
        className="max-w-90"
        disabled={on.length === 0}
        multiple={several}
        value={several ? [...value] : (value[0] ?? null)}
        onValueChange={pick}
        options={options}
        rank={asListed}
        empty="No product by that name"
        open={open}
        onOpenChange={(next) => {
          if (!next && stays.current) {
            stays.current = false
            return
          }
          change(next)
        }}
        inputValue={query}
        onInputValueChange={(text, details) => {
          if (TYPED.has(details.reason)) setQuery(text)
        }}
        renderValue={() => face}
        trailing={(option) => {
          const name = newNameOf(option.value)
          // a name he began before has no repo: the row says so, and is no offer to create
          const begun = name !== null && fresh.includes(name)
          const state = name === null ? stateOf(on.find((p) => p.product === option.value)?.name ?? '', now) : null
          return (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {begun ? 'no repo yet' : state?.atWork ? <Status tone="good">{state.words}</Status> : state?.words}
            </span>
          )
        }}
        footer={{
          label: single ? 'Several products' : several ? 'One product only' : 'Choose several',
          icon: StackIcon,
          onSelect: () => {
            if (single) {
              onValueChange([])
              change(false)
              return
            }
            setSeveral(!several)
            if (several) onValueChange(value.slice(0, 1))
          },
        }}
      />
    </ControlHome>
  )
}
