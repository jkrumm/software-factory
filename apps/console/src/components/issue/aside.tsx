import type { ReadIssueDetail } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { Facts, Section as PageSection, Section } from 'basalt-ui/page'
import { infoOf } from '@/components/kit/info-hint'
import { Lozenge } from '@/components/kit/lozenge'
import { orNone } from '@/components/kit/or-none'
import { Skeleton } from '@/components/kit/skeleton'
import { issueNumber, lozengeOf } from '@/lib/chain'
import { originWords } from '@/lib/issue'
import { type ChainLink, chainAround, sizeLetter } from '@/lib/issue-page'
import { useChain } from '@/queries/work'
import { ProjectChip } from './project-chip'
import { LINK_CLASS, SourceLink } from './source-link'
import { workControls } from '@/lib/work-table'

type Issue = ReadIssueDetail

function WaitsBehind({ issue }: { issue: Issue }) {
  const chain = useChain()
  if (issue.heldBy === null) return null
  const title = chain.data?.nodes.find((node) => node.id === `issue_${issue.heldBy}`)?.title ?? 'Another Issue'
  return (
    <Link to="/issues/$id" params={{ id: String(issue.heldBy) }} className={LINK_CLASS}>
      {title}
    </Link>
  )
}

export function Properties({ issue }: { issue: Issue }) {
  const filed = issue.triage[0]
  const closed = issue.state === 'closed'
  return (
    <Section divided title="About">
      <Facts
        rows={[
          { label: 'Project', value: <ProjectChip name={issue.repoName} /> },
          { label: 'Kind', value: orNone(issue.kind ? <span className="capitalize">{issue.kind}</span> : null) },
          { label: 'Size', value: orNone(issue.size ? sizeLetter(issue.size) : null) },
          {
            label: 'Origin',
            value: orNone(
              filed ? (
                <span className="flex flex-wrap items-center gap-x-3">
                  {originWords(filed.origin)}
                  <SourceLink href={filed.link}>Source</SourceLink>
                </span>
              ) : null,
            ),
          },
          ...(issue.heldBy === null ? [] : [{ label: 'Waits behind', value: <WaitsBehind issue={issue} /> }]),
          ...(closed ? [{ label: 'Closed', value: issue.outcome?.replaceAll('_', ' ') ?? 'Closed' }] : []),
        ]}
      />
    </Section>
  )
}

function LinkRow({ link }: { link: ChainLink }) {
  const { node } = link
  const number = issueNumber(node)
  return (
    <li className="flex flex-col gap-1 py-2 not-first:border-t">
      <div className="flex items-start gap-2">
        {number ? (
          <Link to="/issues/$id" params={{ id: number }} className={`${LINK_CLASS} min-w-0 flex-1 font-medium`}>
            {node.title}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 font-medium">{node.title}</span>
        )}
        {link.closed ? <Lozenge tone="good">Done</Lozenge> : <Lozenge tone="warn">Blocking</Lozenge>}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {node.repo ? <ProjectChip name={node.repo} /> : null}
        <Lozenge state={lozengeOf(node).state} />
      </div>
    </li>
  )
}

function Group({ label, links }: { label: string; links: ChainLink[] }) {
  if (links.length === 0) return null
  return (
    <PageSection title={label} headingLevel={3}>
      <ul className="flex flex-col">
        {links.map((link) => (
          <LinkRow key={link.node.id} link={link} />
        ))}
      </ul>
    </PageSection>
  )
}

export function ChainAround({ issue }: { issue: Issue }) {
  const chain = useChain()
  const around = chain.data ? chainAround({ chain: chain.data, ref: issue.ref }) : null
  return (
    <Section divided title="Chain around" info={infoOf('chain')}>
      <div className="flex flex-col gap-4 text-sm">
        {chain.isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton height={36} />
            <Skeleton height={36} />
          </div>
        ) : null}
        {chain.isError ? (
          <p className="text-muted-foreground">The Chain did not load. Reload the page to try again.</p>
        ) : null}
        {around && around.blockedBy.length === 0 && around.blocks.length === 0 ? (
          <p className="text-muted-foreground">This Issue waits on nothing and nothing waits on it.</p>
        ) : null}
        {around ? (
          <>
            <Group label="Waits on" links={around.blockedBy} />
            <Group label="Blocks" links={around.blocks} />
          </>
        ) : null}
        <Link
          to="/work"
          search={workControls.field.as.link('chain').search}
          className={`${LINK_CLASS} inline-flex min-h-6 items-center self-start pointer-coarse:min-h-11`}
        >
          Open Work
        </Link>
      </div>
    </Section>
  )
}
