/** The end of a transcript: when its last conversation line was written, and whether a tool call of this turn has no result. */
export interface TranscriptLine {
  at: Date
  callOpen: boolean
}

/** A remote lead's `TranscriptLine` as of its copy: what it wrote after `copiedAt` is not known here. */
export interface RemoteLine extends TranscriptLine {
  copiedAt: Date
}
