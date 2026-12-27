import type { LimitCure, LimitNowReply } from '@software-factory/contract'
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { BuildNext } from '@/components/overview/build-next'
import { Part } from '@/components/overview/part'
import { cureSentence } from '@/lib/limit-room'
import type { Reading } from '@/lib/sealed'
import { useBuildNext, useFirstInLine } from '@/queries/now'

/**
 * One line under the head of the Overview: what the factory does about its limit, with Undo where it put the cure first.
 * Never amber: the factory handles it.
 */
export function CureLine({ reading }: { reading: Reading<LimitNowReply> }) {
  return (
    <div data-testid="overview-cure" className="min-w-0">
      {/* most limits have no line: a lone "read 14:10" under nothing would say nothing */}
      <Part name="cure" reading={reading} height={24} stamp={false}>
        {({ cure }, { old }) => <Line cure={cure} old={old} />}
      </Part>
    </div>
  )
}

function Line({ cure, old }: { cure: LimitNowReply['cure']; old: boolean }) {
  const sentence = cureSentence(cure, useNow(30_000))
  if (sentence === null || cure === null) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {cure !== 'none' && cure.undone && cure.state === 'waiting' ? (
        <TakenBack cure={cure} old={old} />
      ) : (
        <>
          <p>{sentence}</p>
          {cure !== 'none' && cure.state === 'next' && !old ? <Undo cure={cure} /> : null}
        </>
      )}
      <Button size="sm" variant="ghost" nativeButton={false} render={<Link to="/bottleneck" />}>
        Why
      </Button>
    </div>
  )
}

function Undo({ cure }: { cure: LimitCure }) {
  const { busy, undo } = useBuildNext(cure.issue, cure.title)
  return (
    <Button type="button" variant="ghost" size="sm" data-act disabled={busy} onClick={undo}>
      <ArrowCounterClockwiseIcon />
      Undo
    </Button>
  )
}

/** After Undo: what goes first now, and the way back. */
function TakenBack({ cure, old }: { cure: LimitCure; old: boolean }) {
  const first = useFirstInLine(cure.issue)
  return (
    <>
      <p>
        Its cure is not built next. {first === null ? 'The plan order goes first now.' : `${first} goes first now.`}
      </p>
      <BuildNext issue={cure.issue} title={cure.title} next={false} words="" old={old} />
    </>
  )
}
