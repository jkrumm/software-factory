import type { ArtifactDetail, ArtifactPlanLine } from '@software-factory/contract'
import { DotsThreeIcon } from '@phosphor-icons/react'
import { useNavigate } from '@tanstack/react-router'
import { actionMenuItems } from 'basalt-ui/core/action-menu-items'
import { Button } from 'basalt-ui/ui/button'
import { Dialog, DialogContent } from 'basalt-ui/ui/dialog'
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuTrigger,
} from 'basalt-ui/ui/menu'
import { useState } from 'react'
import { asActions } from '@/components/acts/as-actions'
import { useActs } from '@/components/acts/context'
import { AboutDocument } from '@/components/library/live-line'
import { documentActs } from '@/lib/acts'
import type { TocItem } from '@/lib/artifact'
import { issueNumber } from '@/lib/policy'
import { projectOfPlan } from '@/lib/plan-roadmap'
import { READING_LABEL, READING_SIZES, type ReadingSize, setReadingSize } from '@/lib/reading'

export interface DocumentMenuProps {
  detail: ArtifactDetail
  plans: ArtifactPlanLine[]
  reading: ReadingSize
  /** the headings, where no contents column stands beside the text */
  toc: readonly TocItem[]
  onJump: (id: string) => void
  compare: number | undefined
  onPick: (next: { revision?: number; compare?: number | undefined }) => void
  /** in a chat the address is the chat's: no revision is set beside another, and no way leads back to that chat */
  beside: boolean
  onGeneral: () => void
  /** an HTML page of its own can take the window */
  onFill: (() => void) | undefined
}

/** The one "..." of a document: what can be done with it, how it reads, and where it belongs. */
export function DocumentMenu({
  detail,
  plans,
  reading,
  toc,
  onJump,
  compare,
  onPick,
  beside,
  onGeneral,
  onFill,
}: DocumentMenuProps) {
  const acts = useActs()
  const navigate = useNavigate()
  const [about, setAbout] = useState(false)
  const [open, setOpen] = useState(false)
  const { artifact, revision } = detail
  const revisions = artifact.revisions.map((one) => one.n)
  const owner = artifact.issueId ? issueNumber(artifact.issueId) : null
  const linked = artifact.links.flatMap((ref) => issueNumber(ref) ?? [])
  const issues = [...new Set([...(owner === null ? [] : [owner]), ...linked])]
  const chat = beside ? undefined : detail.chat
  // the page is open: it is read, and open
  const list = documentActs({
    id: artifact.id,
    title: artifact.title,
    revision,
    installed: window.matchMedia('(display-mode: standalone)').matches,
  }).filter((act) => act.id !== 'open' && act.id !== 'mark-read')
  const thing = { kind: 'document', id: artifact.id } as const
  const draw = (more: boolean) =>
    actionMenuItems(
      asActions(
        list.filter((act) => Boolean(act.more) === more),
        (action) => {
          const act = list.find((one) => one.id === action.id)
          if (act) acts.run(act, thing)
        },
      ),
      undefined,
      { after: () => setOpen(false) },
    )
  return (
    <>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              shape="icon"
              aria-label="What you can do"
              data-basalt-hit=""
            />
          }
        >
          <DotsThreeIcon />
        </MenuTrigger>
        <MenuContent>
          {draw(false)}
          <MenuItem onClick={onGeneral}>Comment on the whole document</MenuItem>
          <MenuSeparator />
          {toc.length > 0 ? (
            <MenuSub label="Contents">
              {toc.map((item) => (
                <MenuItem key={item.id} onClick={() => onJump(item.id)}>
                  {item.text}
                </MenuItem>
              ))}
            </MenuSub>
          ) : null}
          {revisions.length > 1 ? (
            <MenuSub label="Versions">
              <MenuRadioGroup value={String(revision)} onValueChange={(value) => onPick({ revision: Number(value) })}>
                {revisions.map((n) => (
                  <MenuRadioItem key={n} value={String(n)}>
                    Version {n}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuSub>
          ) : null}
          {revisions.length > 1 && !beside ? (
            <MenuSub label="Compare with">
              <MenuRadioGroup
                value={compare === undefined ? 'none' : String(compare)}
                onValueChange={(value) => onPick({ compare: value === 'none' ? undefined : Number(value) })}
              >
                <MenuRadioItem value="none">None</MenuRadioItem>
                {revisions
                  .filter((n) => n !== revision)
                  .map((n) => (
                    <MenuRadioItem key={n} value={String(n)}>
                      Version {n}
                    </MenuRadioItem>
                  ))}
              </MenuRadioGroup>
            </MenuSub>
          ) : null}
          <MenuSub label="Text size">
            <MenuRadioGroup value={reading} onValueChange={(value) => setReadingSize(value as ReadingSize)}>
              {READING_SIZES.map((size) => (
                <MenuRadioItem key={size} value={size}>
                  {READING_LABEL[size]}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSub>
          {onFill ? <MenuItem onClick={onFill}>Fill the window</MenuItem> : null}
          <MenuSeparator />
          {chat ? (
            <MenuItem
              onClick={() =>
                void navigate({
                  to: '/chats/$id',
                  params: { id: String(chat.thread) },
                  // oxlint-disable-next-line basalt/router-search -- the chat route's own fields, written from another page; no basalt-ui gap
                  search: { tab: 'docs', doc: artifact.id },
                })
              }
            >
              Open its chat
            </MenuItem>
          ) : null}
          {plans.map((plan) => (
            <MenuItem
              key={plan.plan}
              onClick={() => void navigate({ to: '/projects/$name/plan', params: { name: projectOfPlan(plan.plan) } })}
            >
              Open plan {plan.name}
            </MenuItem>
          ))}
          {issues.map((number) => (
            <MenuItem key={number} onClick={() => void navigate({ to: '/issues/$id', params: { id: String(number) } })}>
              Open Issue {number}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onClick={() => setAbout(true)}>About this page</MenuItem>
          <MenuSub label="More">{draw(true)}</MenuSub>
        </MenuContent>
      </Menu>
      <Dialog open={about} onOpenChange={setAbout}>
        <DialogContent title="About this page" size="sm">
          <AboutDocument detail={detail} plans={plans} />
        </DialogContent>
      </Dialog>
    </>
  )
}
