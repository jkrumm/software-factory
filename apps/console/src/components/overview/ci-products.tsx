import { ArrowLeftIcon } from '@phosphor-icons/react'
import type { CiProductJob, CiProductsModel } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { RowList } from 'basalt-ui/cards'
import { EmptyState, Section } from 'basalt-ui/page'
import { col, DataTable, useDataTable } from 'basalt-ui/table'
import { Button } from 'basalt-ui/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { Part } from '@/components/overview/part'
import { type CiRow, ciLine, ciRows, dayPoints, opens, productName, stepWords } from '@/lib/ci-products'
import { machinesFilters } from '@/lib/filters'
import { useCiProductsReading, usePlaceNames } from '@/queries/now'

/** The line under the machines: the product whose CI got slowest, and the way to every product's. */
export function CiLine() {
  const reading = useCiProductsReading('')
  const [, setOpen] = useControl(machinesFilters.field.ci)
  return (
    <Part name="ci-line" reading={reading} height={32} className="flex flex-col items-start">
      {(model) => (
        <Button type="button" variant="link" onClick={() => setOpen('*')}>
          {ciLine(model)}
        </Button>
      )}
    </Part>
  )
}

/** The table of products, or one product's jobs and test steps. */
export function CiPanel() {
  const [open] = useControl(machinesFilters.field.ci)
  return (
    <Sheet state={machinesFilters.field.ci}>
      <SheetContent title={open === '*' || open === '' ? 'CI by product' : `CI of ${productName(open)}`}>
        {open === '' ? null : <PanelBody repo={open === '*' ? '' : open} />}
      </SheetContent>
    </Sheet>
  )
}

function PanelBody({ repo }: { repo: string }) {
  const reading = useCiProductsReading(repo)
  return (
    <div data-testid="ci-panel" className="flex min-w-0 flex-col gap-6">
      <Part name="ci-products" reading={reading} height={240}>
        {(model) => (repo === '' ? <Products model={model} /> : <Product model={model} />)}
      </Part>
    </div>
  )
}

const product = col<CiRow>()
const PRODUCTS = [
  product.entity('name', { header: 'Product' }),
  product.number('median', { header: 'Green run', unit: 'min', digits: 1, card: 'value' }),
  product.delta('change', { header: 'vs 3 days', unit: 'min', digits: 1, polarity: 'up-bad' }),
  product.text('job', { header: 'Slowest job', card: 'meta' }),
  product.number('redPct', { header: 'Failed runs', unit: '%' }),
  product.number('perShip', { header: 'Runner min a ship', digits: 0 }),
]

/** The products with a green run; the rest, which have no time to compare, fold behind one line. */
function Products({ model }: { model: CiProductsModel }) {
  const rows = ciRows(model.rows)
  const green = rows.filter((row) => row.median !== null)
  const quiet = rows.filter((row) => row.median === null)
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ProductTable
        id="ci-products"
        label="CI by product"
        rows={green}
        empty={quiet.length === 0 ? 'No CI run is stored for the last four days.' : 'No product had a green run today.'}
      />
      {quiet.length === 0 ? null : (
        <Collapsible>
          <CollapsibleTrigger variant="row">{quiet.length} without a green run today</CollapsibleTrigger>
          <CollapsibleContent>
            <ProductTable id="ci-products-quiet" label="No green run" rows={quiet} empty="" />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}

function ProductTable({ id, label, rows, empty }: { id: string; label: string; rows: CiRow[]; empty: string }) {
  const [, setOpen] = useControl(machinesFilters.field.ci)
  const table = useDataTable({
    id,
    label,
    columns: PRODUCTS,
    data: rows,
    getRowId: (row) => row.repo,
    mode: { kind: 'client' },
    // the sheet is narrow: every figure of a product stands on its own line rather than behind a tap
    phone: 'fields',
    cardsBelow: 'wide',
    empty: { cause: empty },
    onRowActivate: (row) => {
      if (opens(row.repo)) setOpen(row.repo)
    },
  })
  return <DataTable table={table} />
}

const job = col<CiProductJob>()
const JOBS = [
  job.entity('name', { header: 'Job', wrap: true }),
  job.spark('days', {
    header: '7 days',
    form: 'bars',
    card: 'meta',
    sentence: (row) => `${row.name}: median minutes on each of the last 7 days`,
    points: (row) => dayPoints(row.days),
  }),
  job.number('medianMinutes', { header: 'Median', unit: 'min', digits: 1, card: 'value' }),
]

function Product({ model }: { model: CiProductsModel }) {
  const [, setOpen] = useControl(machinesFilters.field.ci)
  const jobs = useDataTable({
    id: 'ci-jobs',
    label: 'Jobs, last 7 days',
    columns: JOBS,
    data: model.detail?.jobs ?? [],
    getRowId: (row) => row.name,
    mode: { kind: 'client' },
    empty: { cause: 'No job of a green run is stored yet.' },
  })
  const steps = model.detail?.steps ?? []
  const places = usePlaceNames()
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen('*')}>
          <ArrowLeftIcon aria-hidden />
          All products
        </Button>
      </div>
      <Section title="Jobs, last 7 days">
        <DataTable table={jobs} />
      </Section>
      <Section title="Test steps by machine, last 7 days">
        {steps.length === 0 ? (
          <EmptyState tier="line" cause="No test step ran green." />
        ) : (
          <RowList
            size={32}
            label="Test steps"
            // four machines do not fit one line on a phone, so the times wrap under the step
            items={steps.map((step) => ({
              key: step.step,
              label: step.step,
              below: <p className="pb-2 text-xs text-muted-foreground tabular-nums">{stepWords(step, places)}</p>,
            }))}
          />
        )}
      </Section>
    </div>
  )
}
