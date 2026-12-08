// oxlint-disable-next-line basalt/import-boundary -- the Console binds G sequences and shows chords with the hotkeys library; moves to defineCommands with the palette
import { useFormatForDisplay } from '@tanstack/react-hotkeys'
import { Dialog, DialogContent } from 'basalt-ui/ui/dialog'
import { SHORTCUT_GROUPS, type ShortcutKeys } from '@/lib/shortcuts'

/** One binding as its keys: a chord is one cap, a sequence one cap per step, in the platform's own symbols. */
function Keys({ keys }: { keys: ShortcutKeys }) {
  const format = useFormatForDisplay()
  const steps = typeof keys === 'string' ? [keys] : keys
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {steps.map((step, i) => (
        <kbd
          key={`${step}-${i}`}
          className="min-w-6 rounded-sm bg-muted px-1.5 py-0.5 text-center font-mono text-xs text-foreground"
        >
          {format(step as never)}
        </kbd>
      ))}
    </span>
  )
}

/** The help overlay: every key the Console binds, by group (`SHORTCUT_GROUPS`). */
export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        title="Keyboard shortcuts"
        description="Keys work anywhere outside a text field."
        data-testid="shortcuts"
      >
        <div className="@container">
          <div className="grid gap-x-8 gap-y-5 @regular:grid-cols-2">
            {SHORTCUT_GROUPS.map((group) => (
              <section key={group.title} aria-label={group.title} className="flex flex-col gap-1">
                <h3 className="pb-1 text-xs font-medium text-muted-foreground">{group.title}</h3>
                <ul className="flex flex-col">
                  {group.items.map((item) => (
                    // oxlint-disable-next-line basalt/primitive-bypass -- a label and its key caps, parted by a hairline; RowList's figure is text in a titled card and holds no key caps; upstream:5791
                    <li
                      key={item.label}
                      data-shortcut={typeof item.keys === 'string' ? item.keys : item.keys.join(' ')}
                      className="flex min-h-8 items-center justify-between gap-3 border-b border-border text-sm last:border-b-0"
                    >
                      <span className="min-w-0">{item.label}</span>
                      <Keys keys={item.keys} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
