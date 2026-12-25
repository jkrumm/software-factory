import { NEW_ISSUE_SPEC_TITLE_MAX } from '@software-factory/contract'
import type { BlobStore, CheckpointStore, PictureCopies } from '../domains/checkpoints/ports.ts'
import type { Clock } from '../kernel/clock.ts'
import type { IdSource, IssueId } from '../kernel/ids.ts'
import { type Key, key } from '../kernel/keys.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { keepPictures } from './picture-copies.ts'

/**
 * The key of the document a filer attached to an Issue (`issue new --spec`): one per Issue, and how the brief finds it
 * (`filedReportOf` matches `filed-spec:%`; the prefix is the one stored rows carry).
 */
const filedReportKey = (issue: IssueId): Key => key('filed-spec', issue)

/** The title of a filed document: the one given, else the first `# ` heading, else the Issue's title. */
function reportTitleOf(input: { content: string; given: string | undefined; fallback: string }): string {
  const heading = input.content.match(/^#[ \t]+(.+?)[ \t]*#*[ \t]*$/m)?.[1]?.trim()
  return (input.given?.trim() || heading || input.fallback).slice(0, NEW_ISSUE_SPEC_TITLE_MAX)
}

/** What `fileNewIssue` needs beside planning to store a document with the Issue. */
export interface FiledReportDeps {
  blobs: BlobStore
  /** copies the pictures a filed document links from listed hosts; absent, none is copied */
  copies?: PictureCopies | undefined
  clock: Clock
  ids: IdSource
}

/** A document's content once its blob is stored: the transaction that files the Issue only writes rows. */
export interface StoredReport {
  title: string
  blob: { path: string; sha256: string; bytes: number }
}

/** Puts the document in the blob store, outside any transaction. */
export async function storeReportBlob(
  deps: Pick<FiledReportDeps, 'blobs' | 'copies'>,
  input: { content: string; given: string | undefined; fallback: string },
): Promise<Result<StoredReport, PortError>> {
  await keepPictures(deps.copies, input.content)
  const blob = await deps.blobs.put(input.content)
  if (!blob.ok) return blob
  return ok({ title: reportTitleOf(input), blob: blob.value })
}

/**
 * Inside the filing transaction: the document as a Report of the new Issue (revision 1). Nothing waits on it: no verdict,
 * no page, no hold in the queue; the lead's brief names it.
 */
export async function attachReport(
  deps: FiledReportDeps,
  checkpoints: CheckpointStore,
  issue: IssueId,
  report: StoredReport,
): Promise<Result<null, { kind: 'refused'; detail: string }>> {
  const id = deps.ids.next('artifact')
  const at = deps.clock.now()
  const stored = await checkpoints.insertArtifact({
    id,
    key: filedReportKey(issue),
    issueId: issue,
    kind: 'report',
    title: report.title,
    format: 'markdown',
    author: 'factory',
    createdAt: at,
  })
  if (!stored) return err({ kind: 'refused', detail: `${issue} already has a filed document` })
  await checkpoints.insertRevision({
    artifactId: id,
    n: 1,
    key: key('revision', id, 1),
    blob: report.blob.path,
    sha256: report.blob.sha256,
    bytes: report.blob.bytes,
    note: null,
    createdAt: at,
  })
  return ok(null)
}
