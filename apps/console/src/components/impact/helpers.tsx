import { Section } from 'basalt-ui/page'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { StaticTable } from 'basalt-ui/ui/table'
import { count, type Helpers } from '@/lib/impact'

/** What the factory's helpers moved, in one sentence that opens to each loop. */
export function HelpersSection({ helpers }: { helpers: Helpers }) {
  return (
    <Section
      title="Helpers"
      info="A helper is one of the factory's own loops, such as hygiene or self-watch: it looks for faults and files them as changes."
    >
      <div data-testid="impact-helpers" className="grid min-w-0 gap-2">
        <p className="text-sm">{helpers.sentence}</p>
        {helpers.loops.length === 0 ? null : (
          <Collapsible>
            <CollapsibleTrigger variant="row">What each loop moved</CollapsibleTrigger>
            <CollapsibleContent>
              <StaticTable
                size="sm"
                aria-label="What each loop moved"
                head={['Loop', 'Filed', 'Moved', 'Worse', 'Unmeasured']}
                numericColumns={[1, 2, 3, 4]}
                rows={helpers.loops.map((loop) => [
                  loop.loop,
                  count(loop.filed),
                  `${count(loop.moved)} of ${count(loop.measured)}`,
                  count(loop.worse),
                  count(loop.unmeasured),
                ])}
              />
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </Section>
  )
}
