import type { TranscriptLine } from '../../kernel/transcript-line.ts'
import type { FixedEvidence, FixRefs } from './fixed.ts'
import type { ProjectMember } from '@software-factory/contract/project'
import { DEFAULT_PROGRAM, type Effort, type Tier } from '@software-factory/contract'
import type { EventKind, SpoolLine } from '@software-factory/contract/spool'
import type { IssueId } from '../../kernel/ids.ts'
import type { ArchiveTidy } from '../../kernel/transcript-archive.ts'
import type { Result, PortError } from '../../kernel/result.ts'
import type { ResumeRules } from './apierror.ts'
import type { HookFact } from './session.ts'
import type { ReaperAttempt, ReaperProc } from './reaper.ts'
import type { MainCheckoutLook } from './checkout.ts'

// --- the world, behind ports ------------------------------------------------------------------------------------

/** One terminal of herdr-core as the leads read it. */
export interface TerminalInfo {
  address: string
  /** running; a finished terminal ended, whatever it was running */
  live: boolean
  /** what runs in it is the agent itself, not the shell the core put in its place */
  agent: boolean
  /** the agent in it reported (a status or a turn): it started */
  reported: boolean
  status: string | null
  turn: number
  exitCode: number | null
  tab: string | null
  /** the name the factory wants on the tab (label `factory.tab_name`); null for a terminal that carries none */
  tabName: string | null
  space: string | null
}

export interface StartTerminal {
  /** the spawn key: the terminal's label `factory.key`, the session's `FACTORY_SESSION` */
  key: string
  /** the lead's worktree */
  cwd: string
  /** the path whose space holds the tab: the repo's main checkout */
  space: string
  prompt: string
  /** a new conversation although the key's finished terminal did work: that one is replaced, as a resume replaces it */
  fresh?: true
  tier: Tier
  effort: Effort
  account: string
  /** the project's `env` (`project.yaml`): exported into the session; the factory's own variables win over it */
  env?: Readonly<Record<string, string>>
  /** the name the lead's tab gets in the app, once the app has adopted the tab */
  tabName: string
  /** the `LeadProgram` that runs the session (its `id`); unset is `DEFAULT_PROGRAM` */
  program?: string
  /** a team member's session instead of a lead's (row tm-member-runtime); only a chat's agent starts with a prompt */
  member?: MemberSession
  /** the tokens at which the program compacts a lead's context; unset: the owner's own setting */
  compactWindow?: number
  /**
   * The lead host it runs on, in a container; unset: the mini. `cwd` is then not used (the container starts in its own
   * checkout), and the lead commits as the git identity of `space`.
   */
  host?: string
}

/**
 * What sets a team member's session apart from a lead's: its charter as the system prompt, the tools it is refused, and the
 * token, usage lane and role its terminal runs under. A lost session starts fresh from the charter; a chat's agent is
 * resumed only to change its tier or effort.
 */
export interface MemberSession {
  /** the charter file (`team/<member>.md` of the factory's checkout), appended to the system prompt */
  charter: string
  /** the tools the session may not use (a member reads and calls `factory`, it never edits a file); empty: none is refused */
  disallowedTools: readonly string[]
  /** the session's `--settings`, a layer over the user's own */
  settings?: Readonly<Record<string, unknown>>
  /** its hooks keep a live file as a lead's do (`LiveFiles`): the agent of a chat, never a team member */
  live?: true
  /** it starts in a checkout, which a team member is refused: the agent of a chat reads and works where the code is */
  inCheckout?: true
  /** `FACTORY_TOKEN`: the member's derived token (`kernel/member-token.ts`) */
  token: string
  /** `USAGE_LANE`: how the usage record tells the member's sessions apart */
  usageLane: string
  /** `FACTORY_ROLE`: the role row it runs on */
  role: string
}

/** The program a lead runs when nothing names another, and the one a terminal without the label `factory.program` ran. */
export { DEFAULT_PROGRAM }

/**
 * The program a lead runs in its terminal, apart from the terminal itself: herdr-core places, runs, reads and types into
 * terminals for every program alike, and asks the profile for what only the program knows. Stop is the core's
 * `terminal.kill` for every program, so the profile names none.
 */
export interface LeadProgram {
  /** the terminal's label `factory.program` */
  id: string
  /**
   * the program and its arguments for a new session; the brief is the last argument, and an empty one is left out. `key` is
   * the spawn key: a program that names its own session derives the id from it. `member` is honoured only by a program
   * with `members`.
   */
  start(input: {
    key: string
    tier: Tier
    effort: Effort
    prompt: string
    member?: Pick<MemberSession, 'charter' | 'disallowedTools' | 'settings' | 'live'>
    compactWindow?: number
  }): string[]
  /** whether `start` puts a member's charter and refused tools in its arguments: a member never runs on a program that drops them */
  members?: boolean
  /**
   * The arguments that go on with `session`, the prompt its first message. `earlier` holds the arguments the key's earlier
   * terminals ran with: the model a session ran on is read from them, so a changed role table never switches a resumed lead.
   */
  resume(input: {
    key: string
    tier: Tier
    effort: Effort
    prompt: string
    session: string
    earlier: readonly (readonly string[])[]
    member?: Pick<MemberSession, 'charter' | 'disallowedTools' | 'settings' | 'live'>
    compactWindow?: number
  }): string[]
  /** the variables of a session on `account`; `refused` is an account it cannot run on, which no retry fixes */
  environment(account: string): Promise<Result<Record<string, string>>>
  /** runs before a start in `cwd` on `account` (Claude Code accepts the folder-trust dialog there); `refused` is a step no retry fixes */
  prepare(input: { cwd: string; account: string; timeoutMs: number }): Promise<Result<void>>
  /** whether a terminal's arguments run this program, not the shell the core put in its place */
  runs(argv: readonly string[]): boolean
  /**
   * Whether the screen shows the program at its input box, ready to take text (an empty box) or Enter (`pressOnly`: text
   * already in it). A dialog, a running turn and no box are not: when in doubt nothing is typed.
   */
  atPrompt(screen: string, options?: { pressOnly?: boolean }): boolean
  /**
   * How a turn that ended on an API error shows: `empty` (the error line above an empty prompt: a forced send continues it),
   * `draft` (the same with text in the box: `submitKeys` sends it), `none` (anything else).
   */
  apiErrorPrompt(screen: string): 'empty' | 'draft' | 'none'
  /** the API error line above the prompt, as the screen words it; null for none or a program that shows none (what kind of error it was is read from its words) */
  apiErrorLine?(screen: string): string | null
  /** the keys that submit what sits in the input box */
  submitKeys: readonly string[]
  /**
   * The text sitting in the input box, read off the screen. A program that has it is one whose paste may stay unsubmitted (a
   * send's Enter lost to the redraw): a delivery is counted only once the box is empty, and presses `submitKeys` until it is.
   * Absent: the program's send submits (Claude Code), and no delivery is read back.
   */
  inputText?(screen: string): string
  /** The box of a program that needs no read-back (Claude Code), for `holdsDraft`'s `owner` read only. */
  boxText?(screen: string): string
  /** The screen without what the program redraws by itself while nothing happens (Claude Code's status line). */
  withoutStatus?(screen: string): string
  /** the keys that answer a question the screen shows before the program runs (Claude Code's on a resume under another account); null: none, or none placed for sure */
  startAnswer(screen: string): string[] | null
  /**
   * The section of a lead's brief that says what this program lacks and how the orders read on it (a program with no
   * slash commands, say); absent: the orders hold as written, as for Claude Code.
   */
  brief?(input: { issue: number; worktree: string }): string
  /**
   * Executable names of the processes the program itself keeps directly below its own for as long as it runs: they are
   * no sign of a tool at work (`runsAChild`). Absent: none.
   */
  helpers?: readonly string[]
  /**
   * Every background task its hooks list is a process below the program's own (OpenCode's plugin lists shells only), so a
   * session that runs nothing below it waits on nothing: the work its last turn listed ended without waking it. Absent: a
   * task may run inside the program (Claude Code's subagents), and the process tree says nothing.
   */
  backgroundIsProcess?: boolean
  /** the event kinds its hooks report */
  events: readonly EventKind[]
  /** the directories its transcripts lie in */
  transcriptDirs(): Promise<string[]>
  /** the program inside a lead host's container, where nothing of the mini's paths holds; absent: it runs on the mini only */
  container?: Pick<LeadProgram, 'start' | 'resume' | 'environment' | 'runs'>
}

/** A file of a lead's tree that differs from where its branch left the default branch. */
export interface ChangedFile {
  path: string
  /** lines; null for a binary file and for one git does not track yet */
  added: number | null
  removed: number | null
  untracked: boolean
  /** its unified diff; null where `withheld` says why, and for an untracked file */
  text: string | null
  /** why there is no text: its name says secret, it is binary, or it did not fit */
  withheld: 'secret' | 'binary' | 'cut' | null
}

/** What a worktree holds beside its base, read only; `more`: files past the most one answer names. */
export interface WorktreeChanges {
  read(worktree: string): Promise<Result<{ kind: 'gone' } | { kind: 'read'; files: ChangedFile[]; more: number }>>
}

/**
 * herdr-core. Every call has a process timeout; `start` looks before it acts, so a replay never starts a second terminal.
 * A lead on a lead host is unknown while its host cannot be asked: a call about it is an error, never "no terminal".
 */
export interface Terminals {
  /** every terminal that carries the key, live or finished */
  find(key: string): Promise<Result<TerminalInfo[]>>
  /**
   * What runs in the container of a lead on a lead host, each process tagged with `key`; asked over the host's link. Unset,
   * no lead on a lead host is dormant or held at the wall.
   */
  contained?(key: string): Promise<Result<QuiesceProcess[]>>
  /** has the lead on a lead host save its worktree now, as the end of a turn does */
  save?(key: string): Promise<Result<void>>
  /** the same look for many keys in one herdr-core call: each asked key maps to its terminals (empty when it has none) and is left out while its host cannot be asked; a failed look fails for all of them */
  findMany(keys: readonly string[]): Promise<Result<Map<string, TerminalInfo[]>>>
  /** the key's running agent if there is one, else a new terminal with the prompt as the program's last argument */
  start(input: StartTerminal): Promise<Result<TerminalInfo>>
  /**
   * `busy` unless the agent waits at its prompt; `force` also types into a working agent, which queues it for its next turn.
   * An agent whose turn ended on an API error is blocked as far as herdr-core can tell (it takes "Please run /login" for a
   * dialog), yet it sits at an empty prompt: the screen shows that, and then the text is typed with the core's own override.
   * `idle`: the lead's own hooks say its turn ended and none began since, for a while. The core's status can disagree with
   * that for good (a resumed session read `working` or `blocked` for a day while it sat at its prompt), so a screen that
   * shows an empty input box, no dialog and no running turn is taken over the status and the text is typed with the override.
   */
  type(input: {
    terminal: string
    text: string
    force: boolean
    idle?: boolean
    /** how long the core may hold the text for a draft the owner is typing (its `draft_wait`) before it answers */
    holdMs?: number
  }): Promise<Result<'typed' | 'busy'>>
  /** whether an agent in the terminal would hear typed text, by the check `type` makes; the error says why not. Types nothing */
  hears(terminal: string): Promise<Result<void>>
  /**
   * What the terminal's screen shows now, without Claude Code's status line: a change says the agent did something.
   * `whole` keeps the status line, which counts what runs in the background.
   */
  screen(terminal: string, options?: { whole?: boolean }): Promise<Result<string>>
  /**
   * Presses the terminal's stop key (`hc interrupt`); `still_working`: the program went on, as far as it saw in `watchMs`
   * (10 s unless given).
   */
  interrupt(terminal: string, options?: { watchMs?: number }): Promise<Result<'stopped' | 'still_working'>>
  /** sends a file beside the terminal (`hc put`): the path it landed at, as the terminal's machine sees it */
  put(input: { terminal: string; name: string; text: string }): Promise<Result<string>>
  /**
   * Gets an agent whose turn ended on an API error going again. The screen is looked at first: the API error line above an
   * empty prompt is what permits a forced send. A draft in the prompt box is submitted (`draft`: it is what the agent was
   * about to run, and a send would append to it); a screen that is not that state (a dialog, a running turn, no error line)
   * is `busy` and nothing is typed.
   */
  resume(input: { terminal: string; text: string }): Promise<Result<'continued' | 'draft' | 'busy'>>
  /**
   * Whether the key's live agent shows text waiting in its input box, for a program that reads its box (`LeadProgram.inputText`):
   * the factory's own note typed and never submitted. False for a program that does not, and for a terminal that is gone.
   * `owner`: any text in the box, read with `boxText` too: what the owner typed and has not sent. `ours`: a box that is
   * all of this (its white space folded, since a long line wraps) is the factory's own line and no draft.
   */
  holdsDraft(key: string, options?: { owner?: boolean; ours?: RegExp }): Promise<Result<boolean>>
  /** answers the question the program asks before it runs, when the live agent's screen shows one; true when keys were pressed */
  answerStart(key: string): Promise<Result<boolean>>
  /**
   * The names of the owner's own plan sessions (live terminals named `plan-*`) whose screen shows an API error above the
   * prompt. They are counted in an edge incident's friction row; only a lost line resumes them (`resumePlan`).
   */
  planErrors(): Promise<Result<string[]>>
  /**
   * One `continue` into a plan session the screen shows at an API error above an empty prompt: the line was lost and is back.
   * `busy` (nothing typed) for a screen that is anything else, a draft of the owner's too: his text is never submitted.
   */
  resumePlan(input: { name: string; text: string }): Promise<Result<'continued' | 'busy'>>
  /**
   * Ends the key's running agent and keeps its finished terminal: the lead is dormant, its worktree and session stay. Ending
   * twice, or a key with nothing running, is the same as once.
   */
  quiesce(key: string): Promise<Result<void>>
  /**
   * Starts a dormant lead's session again, `claude --resume <session>` with the prompt as its first message, under the same
   * key and tab. The model and effort it ran on are read from the finished terminal's argv; `tier` and `effort` are only
   * for a core that no longer has it. A live agent under the key is the lead already running: nothing is started, the
   * prompt reached nobody, and `wasRunning` says so.
   */
  revive(input: StartTerminal & { session: string }): Promise<Result<TerminalInfo & { wasRunning: boolean }>>
  /** ends the key's terminals and takes them away; none left is what was asked for */
  /** `host`: the lead host of an attempt that is not listed as placed there any more */
  close(key: string, host?: string): Promise<Result<void>>
  /**
   * Best effort, never throws: names the tab only if the app's entry for it exists and has no name yet. A tab already
   * named (by the factory or the owner) is never overwritten.
   */
  nameTab(input: { tab: string; name: string }): Promise<void>
}

/** One attempt's checkout on a lead host. `repo` is the located path on the mini: it never comes from a host's answer. */
export interface LeadCheckout {
  host: string
  repo: string
  issue: number
  attempt: number
  branch: string
}

export type LeadCheckoutRemoval =
  | { removed: true }
  /** why the clone and its out repo stayed */
  | { kept: string }

/** Whether a repo may lie on a lead host for every lead to read; `unknown`: GitHub could not say. */
export type RepoVisibility = 'public' | 'private' | 'unknown'

/** The reference checkouts of a lead host (`docs/plan/lh/plan.md` "Layout"): the other repos, read-only to a lead. */
export interface LeadRefs {
  /**
   * Makes the host's `ref/` what the list says: a public repo at its default branch, else a folder with a note; one not
   * listed goes. An `unknown` one keeps what is there. `problems`: the repos that could not be done.
   */
  sync(
    host: string,
    repos: readonly { repo: string; visibility: RepoVisibility }[],
  ): Promise<Result<{ problems: string[] }>>
}

/**
 * The checkout of a lead that runs on a lead host, and its twin: a worktree of the attempt's branch on the mini, where
 * review and landing run. Every call is idempotent.
 */
export interface LeadCheckouts {
  /**
   * Fills the repo's hub on the host and makes the attempt's out repo and clone; the branch is cut at `start`, else at the
   * default branch, here and in the clone. `save`: an earlier attempt's save, applied uncommitted on a clone made now.
   */
  open(checkout: LeadCheckout & { start?: string; save?: string }): Promise<Result<Worktree>>
  /**
   * Brings what the lead pushed into the mini's repo and moves the branch and an existing twin to it; while a land or
   * deploy request of the attempt runs neither moves. `sha` null: nothing was pushed.
   */
  fetchBranch(checkout: LeadCheckout): Promise<Result<{ sha: string | null }>>
  /** the attempt's step copy on the mini goes, without asking the host */
  dropStepTwin(checkout: LeadCheckout): Promise<Result<void>>
  /** the twin's path, made of the mini's branch where there is none: nothing is fetched, moved or installed */
  twinThere(checkout: LeadCheckout): Promise<Result<string>>
  /** fetches, then makes the twin if there is none and installs it where its lockfile changed */
  twin(checkout: LeadCheckout): Promise<Result<{ path: string; head: string }>>
  /**
   * Gives the mini's branch and default branch back through the repo's hub: `ref` in the hub names `sha`. It writes
   * nothing to the out repo, whose hooks and config are the lead's.
   */
  giveBack(checkout: LeadCheckout): Promise<Result<{ ref: string; sha: string }>>
  /** drops everything of the attempt on both sides, work too: only for a checkout made to check a host */
  discard(checkout: LeadCheckout): Promise<Result<void>>
  /** removes the clone and the out repo, only once the mini holds every commit of them */
  remove(checkout: LeadCheckout): Promise<Result<LeadCheckoutRemoval>>
}

/**
 * What a lead on a lead host leaves at its turn ends, brought to the mini: its unsent hook lines, its save ref and its
 * transcripts. Every call is idempotent.
 */
export interface LeadSaves {
  /** since when the host's link has been up; null: it is down */
  upSince(host: string): Date | null
  /** the lines its hooks spooled on the host, those the mini has stored already too */
  spooled(checkout: LeadCheckout, session: string): Promise<Result<SpoolLine[]>>
  /** the attempt's save ref, fetched into the mini's repo under the same name; `sha` null: nothing was saved */
  fetchSave(checkout: LeadCheckout): Promise<Result<{ sha: string | null }>>
  /** the host's save as the attempt's late ref where it is not the one the mini holds; `sha` null: nothing newer */
  lateSave(checkout: LeadCheckout): Promise<Result<{ sha: string | null }>>
  /** copies these project folders of the host's transcripts into `into`, regular files and folders alone */
  copyTranscripts(checkout: LeadCheckout, projects: readonly string[], into: string): Promise<Result<void>>
  /** removes the save and step refs of the Issue's attempts from the mini's repo: a closed Issue goes on from none */
  forget(input: { repo: string; issue: number; attempts: number }): Promise<Result<void>>
}

/**
 * The second twin of an attempt on a lead host, kept for check steps so a step and a land do not wait for each other: a
 * detached worktree at the snapshot the lead pushed.
 */
export interface LeadStepTwins {
  /** fetches the pushed snapshot, puts the step twin on it, rid of an earlier run's files, and installs it */
  stepTwin: (checkout: LeadCheckout, sha: string) => Promise<Result<{ path: string }>>
  /** the files under `returns` in the step twin, given back through the repo's hub as a commit of them alone */
  stepReturns: (checkout: LeadCheckout, returns: readonly string[]) => Promise<Result<{ ref: string; sha: string }>>
}

/** What a step request is built from: the step twins, and the steps of the project in force (the default branch's). */
export interface LeadSteps extends LeadStepTwins {
  declared(
    repo: string,
  ): Promise<
    Result<
      Readonly<
        Record<
          string,
          { make?: string | undefined; vars?: readonly string[] | undefined; returns?: readonly string[] | undefined }
        >
      >
    >
  >
}

/** A land, deploy, verify or step a lead on another machine asked the mini for, as its folder under the data directory holds it. */
export interface LeadRequestRecord {
  id: string
  kind: 'land' | 'deploy' | 'step' | 'verify'
  flags: string[]
  /** the commit the twin stood at when the land started; null for a deploy and a step */
  head: string | null
  /** what a step request asked for; null for a land and a deploy */
  step: { name: string; vars: Record<string, string>; tree: string; returns: string[] } | null
  checkout: LeadCheckout
  startedAt: string
  /** the command ended and what it gives back (a land's branches, a step's files) was written, or was given up on */
  settled: boolean
  notice: string | null
  /** where the hub holds the branch after the land, or the step's files, and the commit; null: nothing was given back */
  written: { ref: string; sha: string } | null
  /** times the branches could not be written back, and when the next try is due */
  tries: number
  retryAt: string | null
}

/** The folders of those requests: the record, the command's output and its exit code, one per attempt and kind. */
export interface LeadRequestFiles {
  keys(): Promise<Result<string[]>>
  read(key: string): Promise<Result<LeadRequestRecord | null>>
  write(key: string, record: LeadRequestRecord): Promise<Result<void>>
  /** removes output and exit code of an earlier request, before the next one starts */
  clear(key: string): Promise<Result<void>>
  paths(key: string): { log: string; exit: string }
  /** null: the command has written none */
  exit(key: string): Promise<Result<number | null>>
  /** ends a command that left none: the line goes to the output, then the code */
  giveUp(key: string, line: string, code: number): Promise<Result<void>>
  /** the output from `offset`, at most `max` bytes, and its size now */
  output(key: string, offset: number, max: number): Promise<Result<{ data: Uint8Array; size: number }>>
}

/** The terminals the requests run in: a server restart ends none of them. */
export interface RequestTerminals {
  run(input: { key: string; argv: string[]; cwd: string; env: Record<string, string> }): Promise<Result<void>>
  live(key: string): Promise<Result<boolean>>
}

/** An attempt that runs on a lead host. */
export interface RemoteAttempt {
  issueId: IssueId
  attempt: number
  host: string
  /** the Issue's project name */
  repo: string
  branch: string
}

/**
 * The lines of the leads on lead hosts: per attempt a socket on the mini that takes its hooks and API calls, and the
 * forward of its host that leads there. A restart of the server closes them all.
 */
export interface LeadLines {
  /** opens the attempt's line where it is not open; an error while its host cannot be reached, the socket then standing already */
  open(lead: RemoteAttempt): Promise<Result<void>>
  /** opens the line of every one of these and closes any other; answers what did not open and was not said before */
  keep(live: readonly RemoteAttempt[]): Promise<string[]>
  /** closes the attempt's line and removes its folder on the host */
  close(lead: Pick<RemoteAttempt, 'issueId' | 'attempt' | 'host'>): Promise<Result<void>>
}

/** An earlier attempt's work the next one goes on from. */
export interface SavedWork {
  attempt: number
  branch: string
  /** the commit its branch ends at, or the one its save sits on */
  tip: string
  /** the commit that attempt's branch was cut from: the new attempt's too, so its ship counts the earlier commits */
  cut: string
  /** `refs/factory/saves/<issue>-<attempt>`: its uncommitted and untracked files as one commit on `tip`; null: none */
  save: string | null
}

export interface Worktree {
  path: string
  /** `origin/<default>` */
  base: string
  /** the commit it was cut from */
  sha: string
}

export type WorktreeRemoval =
  | { removed: true }
  /** `unlanded`: nothing but commits that are not on the base keeps it, so it stays while no tip moves */
  | { kept: string; path: string | null; unlanded?: true }

export interface WorktreeRemovalInput {
  repo: string
  branch: string
  /** where the attempt's worktree was made: found by it first, because a lead may have detached or renamed the branch */
  path: string | null
  /** the commits the attempt shipped: with one on the base, a tree whose other commits are all among them has landed */
  shipped: readonly string[]
  /** whose worktree it is: its untracked files are archived under this Issue and attempt before the tree goes */
  issue: number
  attempt: number
  /** the caller just fetched the repo (`refresh`): no second fetch */
  fetched?: boolean
}

/**
 * git on the host. `create` is idempotent per branch. `remove` takes the worktree away only when nothing would be lost: the
 * untracked files a lead left (scratch, replies) are copied to the archive first, a tracked change or a commit that is not
 * on the base keeps it. Whatever the outcome, the build output in it (`target/` beside a `Cargo.toml`, `node_modules`) goes.
 */
export interface Worktrees {
  /** `from`: the branch starts at that work's tip, with its save applied uncommitted, instead of at the base */
  create(input: { repo: string; branch: string; from?: SavedWork }): Promise<Result<Worktree>>
  /**
   * The newest of these attempts that left a save ref or commits beyond the base; null when none did. Commits that landed
   * (`shipped` vouches for a squash) are not left work: a save on them starts from the base. A read that fails is an error,
   * never "nothing".
   */
  savedWork(input: {
    repo: string
    issue: number
    attempts: readonly { attempt: number; branch: string; baseSha: string | null }[]
    shipped: readonly string[]
  }): Promise<Result<SavedWork | null>>
  /** The save applied uncommitted on a tree that has nothing uncommitted; a dirty one holds its work already. */
  applySave(input: { path: string; save: string }): Promise<Result<void>>
  remove(input: WorktreeRemovalInput): Promise<Result<WorktreeRemoval>>
  /** Fetches the repo's remote and answers the commit its default branch then stands at, null with none. */
  refresh(repo: string): Promise<Result<string | null>>
  /** The worktree's HEAD and the branch's tip, null when either cannot be read. */
  tips(input: { path: string; branch: string }): Promise<Result<string | null>>
  /**
   * A dormant lead's worktree at the path it had: untouched when it is there, made again on its branch when something
   * removed it while the lead waited (`restored`). A tree a killed add left half made is made again too: its
   * uncommitted files are gone, its branch kept. Never replaces a directory that is no worktree.
   */
  restore(input: { repo: string; branch: string; path: string }): Promise<Result<{ restored: boolean }>>
}

/** How the Issue ended, as far as its branches care: a dropped or cancelled one has no work worth keeping. */
export type BranchClosure = 'dropped' | 'cancelled' | 'other'

export interface BranchCleaning {
  /** the `factory/<n>-<attempt>` branches gone, local and on the remote */
  deleted: string[]
  kept: { branch: string; why: string }[]
}

/**
 * The branches a closed Issue's leads left, `factory/<issue>-*` and no other number. A branch goes when the Issue was
 * dropped or cancelled, or all of it is on the remote default (by ancestry, an empty merge, shipped commits that cover
 * it, or a merged pull request whose head holds it); any failure on a branch keeps it and says why. Deleting twice is the same as once.
 */
export interface LeadBranches {
  clean(input: {
    repo: string
    issue: number
    closed: BranchClosure
    shipped: readonly string[]
  }): Promise<Result<BranchCleaning>>
}

/** The trust boundary: a repo is a directory strictly inside an allowed root, after `realpath`. */
export interface Repos {
  locate(repo: string): Promise<Result<string>>
}

/** The project's check tiers (`project.yaml` `checks:`), as the brief states them. */
export interface CheckTiers {
  /** `fast` and `full` take their own test slots, so a lead runs them bare */
  ownSlots?: boolean | undefined
  fast: string
  full: string
  /** CI runs `full` on the pull request head, so the lead relies on that run */
  ci: boolean
}

/** The way a project tests and releases, as its brief says it: the ways only, the figures stay in the landing read. */
export type ShippingWay = 'together' | 'each' | 'stated' | 'open' | 'none'
export interface ShippingWays {
  tests: ShippingWay
  releases: ShippingWay
}

/** What a lead's start reads of the stored project a repo belongs to (the one in force, not a worktree's copy). */
export interface Checks {
  /** the check tiers; `null` for a project with none: the brief states no check tiers, and the gate is whatever the repo's AGENTS.md names */
  of(repo: string): Promise<Result<CheckTiers | null>>
  /** the project's `env`: variables exported into every lead of the repo; empty for a repo with no project */
  env(repo: string): Promise<Result<Readonly<Record<string, string>>>>
  /** who merges the repo's changes and where its rules are; `null` where the project file states neither a `merge` nor `rules` */
  merge(repo: string): Promise<Result<MergePolicy | null>>
  /** how often the factory releases the project (`deploy.cadence`, as the file says it); null: its leads deploy */
  cadence?(repo: string): Promise<Result<string | null>>
  /** how the project tests and releases, its ways (`shippingOf`); null for a work repo or a repo no project names. A read that fails is a port error the brief does without. */
  shipping?(repo: string): Promise<Result<ShippingWays | null>>
  /** whether the repo is a work project (no `project.yaml` of its own, or `work: true`); a repo no project names is one: it fails closed */
  work(repo: string): Promise<Result<boolean>>
}

/** The project's `merge` (as the contract resolves it) and `rules` paths, for the brief. */
export interface MergePolicy {
  /** what the project file's own `merge` says; absent where it names none, so the brief says nothing of who merges */
  merger?: 'factory' | 'person'
  rules: readonly string[]
  /** the member repos of a home project (`members`): where each is cloned under the checkout and who merges there */
  members?: readonly ProjectMember[]
}

/** Whether the lead's worktree has a `make merge-guard` target, so the brief says so and the lead does not look; null: unreadable. */
export interface MergeGuard {
  has(worktree: string): Promise<boolean | null>
}

/** The design skill a basalt-ui install names to its lead: `basalt-site` for a site-only install, else `basalt-design`. */
export type BasaltSkill = 'basalt-design' | 'basalt-site'

/** The skill the worktree's basalt-ui hook names for a UI edit; null: no basalt-ui hook there, or its install record does not read (the brief says nothing). */
export interface BasaltUi {
  skill(worktree: string): Promise<BasaltSkill | null>
}

/** The role table, as it is when asked: the `lead` row when a lead starts, any row when an Issue is filed with a seat. */
export interface Roles {
  lead(): Promise<Result<{ tier: Tier; effort: Effort; program?: string }>>
  /**
   * A named row, with the profile id of its program when it names one; `refused` for a role the table lacks or one whose
   * program no profile has, `unreadable` for a table that cannot be read
   */
  role(name: string): Promise<Result<{ tier: Tier; effort: Effort; program?: string }>>
}

/** Capacity's: the account a lead runs on, the repo claim it holds, the window that can run out. Package 3 brings the real ones. */
export interface Seats {
  seat(input: { issue: IssueId; attempt: number }): Promise<Result<{ account: string }>>
  /**
   * Gives a walled attempt (its Issue waits as a `wall` stall) to another account that is open and has room, and its claim
   * with it. Null: it does not wait on a wall, or no other account takes it. `leaveHost`: its lead host has no open account
   * and another place has one, so the attempt must end (`moved_host`). The lead's session moves when the caller's wake
   * is delivered: its terminal is then started again on `seat`'s account.
   */
  move(input: {
    issue: IssueId
    attempt: number
  }): Promise<Result<{ from: string; to: string } | { leaveHost: string } | null>>
  /**
   * The same move for an attempt whose account is at its own limit (`Windows.spent`), asked before its session is woken or
   * started again. Null: the account is not spent (one closed by the factory's ceiling keeps its leads), or no other takes it.
   */
  moveSpent(input: { issue: IssueId; attempt: number }): Promise<Result<{ from: string; to: string } | null>>
}

export interface Claims {
  /** gives back the repo claim of the attempt; giving back twice is the same as once */
  release(input: { issue: IssueId; attempt: number }): Promise<Result<void>>
  /**
   * takes the repo claim back for a lead whose wait ended, before it is told so; `refused` while the repo is full (the
   * outbox tries again). Holding one already is the same as taking one. `closed`: the Issue is closed, there is nothing to
   * take. Any error is a failure to retry, never a closed Issue.
   */
  resume(input: { issue: IssueId; attempt: number }): Promise<Result<'claimed' | 'closed'>>
  /** whether a quiet window holds this Issue's lead: its turn may end with nothing reported. Absent or unreadable: no */
  quiet?(issue: IssueId): Promise<boolean>
}

export interface Windows {
  /**
   * when the account's window opens again, if capacity knows. `since` is when the lead hit the wall: a reading sampled
   * before it that shows the account open has not caught up with the wall, so the wait is for the window nearest its
   * limit to reset; a reading sampled after it that shows the account open means it is open.
   */
  wall(account: string, since?: Date): Promise<Result<{ resetAt: Date | null }>>
  /**
   * whether the account's own limit is reached (a window at 100 % or a rate limit it hit), not only the ceiling the factory
   * keeps below it: Claude Code accepts a prompt up to the first, so a closed account that is not spent still works.
   */
  spent(account: string): Promise<Result<boolean>>
  /**
   * a session of the account hit its limit: the account is marked limit-hit until the reset of the window it ran into, and
   * that is the answer. `at` is when the stop happened: one older than ten minutes when it is recorded (a spool replay, a
   * server that was down) marks nothing. Null: no window to blame (a throttle) or a stale stop, nothing is marked.
   */
  hit(account: string, at: Date): Promise<Result<{ until: Date | null }>>
}

/** What the end of a session's transcript says of its last turn when that turn ended on an API error. */
export interface TranscriptApiError {
  at: Date
  /** Claude Code's `error` type, when the line has one */
  error: string | null
  /** Claude Code's `apiErrorStatus`, when it has one */
  status: number | null
  /** the rendered error text */
  text: string
}

/**
 * The end of a lead's transcript. A turn that ends on an API error fires no `Stop`; Claude Code only writes the error as the
 * assistant's last line, so this is how a session whose `StopFailure` hook never ran (or is not installed) is found.
 */
export interface TranscriptTails {
  /** null when the path is not a transcript or holds no dated line */
  lastLine(path: string): Promise<Result<TranscriptLine | null>>
  /** the error the transcript ends on, or null when its last message is not one (or the file says nothing) */
  apiError(path: string): Promise<Result<TranscriptApiError | null>>
  /** the session's last assistant words, newest last, at most `max` characters; null when it said nothing readable */
  lastWords(path: string, max: number): Promise<Result<string | null>>
  /** the context of the session's last model call: its input, cache read and cache creation tokens; null when none reads */
  contextTokens(path: string): Promise<Result<number | null>>
  /** when the session last wrote its transcript (an OpenCode database: or its write-ahead log); null when the path is not one */
  lastWrite(path: string): Promise<Result<Date | null>>
}

/** An account's login mark: capacity reads an open one as "not signed in". */
export interface AuthMarkRow {
  account: string
  markedAt: Date
  clearedAt: Date | null
  errandKey: string
  label: string
}

/** The Errand "log in account X" and whether it is still open, on the checkpoints' side. */
export interface LoginErrands {
  /** raises it once per key: the same words are the same Errand */
  raise(input: { account: string; key: string; label: string }): Promise<Result<void>>
  /** the request keys of the open Errands of this kind */
  open(): Promise<Result<ReadonlySet<string>>>
}

/** What the API-error path needs beyond the leads' own ports. */
export interface ApiErrorPorts {
  tails: TranscriptTails
  errands: LoginErrands
  rules: ResumeRules
  /** a session whose open turn has been silent this long has the end of its transcript read for an API error */
  detectAfterMs: number
  /** a session's transcript is read at most this often */
  probeEveryMs: number
  /**
   * Whether the host has its line (linewatch on the same host): false while an outage is on, null when it cannot say. An
   * offline incident (ENOTFOUND, EAI_AGAIN) is resumed once this is not false, never while it is.
   */
  online?: () => Promise<boolean | null>
}

/** One process of the host as quiescing reads it: a lead's tree is the processes that carry its `FACTORY_SESSION` and what runs below them. */
export interface QuiesceProcess {
  pid: number
  ppid: number
  /** the executable's basename */
  comm: string
  session: string | null
}

/** What quiescing needs of the host, beyond the leads' own ports. */
export interface QuiescePorts {
  /** a lead whose Issue has waited this long, quiet, is dormant */
  afterMs: number
  /** the host's process table; null when `ps` could not answer (nothing is dormant on a guess) */
  processes(): Promise<QuiesceProcess[] | null>
  /** the working directories of the slots granted now: a slot held from a lead's worktree keeps it running */
  slotCwds(): Promise<Result<string[]>>
  /** failed resumes after which the dormant lead is called gone */
  maxReviveTries: number
}

/**
 * Keeps the attempt's transcripts, compressed, where they outlive Claude Code's own cleanup: once an archive copy reads
 * back equal, the Claude copy goes (and the worktree's project directory with it).
 */
export interface Transcripts {
  archive(input: {
    issue: IssueId
    attempt: number
    account: string | null
    sessions: readonly { claudeSession: string; transcriptPath: string }[]
  }): Promise<Result<{ archived: number }>>
  /** Where a session's transcript can be read now: its reported path, or the archive's copy once that path is gone. */
  resolve(input: { issue: IssueId; attempt: number; path: string }): Promise<string>
  /**
   * One pass over the archive: attempts past the retention are deleted, a crash's `.partial` files and the project
   * directories of finished worktrees are removed, and the size bound is kept. null: a pass was already running.
   */
  tidy(): Promise<Result<ArchiveTidy | null>>
}

// --- the domain's own tables, inside one transaction ----------------------------------------------------------------

/** A lead's attempt as its tables hold it: filled in step by step, each step a fact that a replay finds again. */
export interface LeadAttempt {
  issueId: IssueId
  attempt: number
  branch: string
  account: string | null
  /** the account a start that is not yet known to run left; null: none */
  movedFrom: string | null
  /** the lead host the attempt runs on, by its name; null: the mini */
  host: string | null
  repoPath: string | null
  worktreePath: string | null
  baseSha: string | null
  terminal: string | null
  tab: string | null
  space: string | null
  firstTryAt: Date
  tries: number
  startedAt: Date | null
  goneAt: Date | null
  /** the lead's `claude` was ended while its Issue waited; the wake starts the session again */
  dormantAt: Date | null
  /** resumes of the dormant session that failed since it was dormant */
  reviveTries: number
  /** the `LeadProgram` it started on; null: `DEFAULT_PROGRAM` */
  program: string | null
  /** set while the attempt that a silent lead host outlived still has its late collection ahead */
  outlivedAt: Date | null
  /** the seat the lead ran on, set when it started (null: started before the column, or its event carried none) */
  seat: { tier: Tier; effort: Effort } | null
}

export interface Delivery {
  /** the effect's key, or the brief's */
  key: string
  issueId: IssueId
  attempt: number
  kind: 'brief' | 'note' | 'resume'
  text: string
  claimedAt: Date
  /** a note: when the last call that may have reached the lead began; null when none did */
  sentAt: Date | null
  typedAt: Date | null
  forced: boolean
}

export const FINALIZE_STEPS = ['claim', 'terminals', 'transcripts', 'worktree'] as const
export type FinalizeStep = (typeof FINALIZE_STEPS)[number]

export interface Finalization {
  issueId: IssueId
  attempt: number
  steps: Partial<Record<FinalizeStep, Date>>
  archived: number
  worktreeKept: string | null
  worktreePath: string | null
  doneAt: Date | null
}

/** A signal an Issue was filed from, as the brief shows it: read-only, from intake's table (the leads never import intake). */
export interface BriefSignal {
  source: string
  title: string
  text: string
  /** the alert's facts (the source's numbers), or null for a signal with none */
  facts: unknown
  /** the source's address of what it found, read for a fix already made and never printed */
  link?: string | null
  at: Date
}

/** What a finding's text names as its fix, looked up in the repo's `origin` (`fixed.ts`); a failed read proves nothing. */
export interface FixedBefore {
  look(repo: string, refs: FixRefs): Promise<readonly FixedEvidence[]>
}

/** The document a filer attached to an Issue (`issue new --spec`), as the brief names it: read-only, from the checkpoints' tables. */
export interface BriefReport {
  artifact: string
  title: string
}

/** What the light seat's rule reads about where an Issue came from. */
export interface SeatOrigin {
  hygieneKey: string | null
  unroutedMonitor: boolean
  /** the titles and texts of the signals the Issue was filed from and, while nobody amended it, its first note (what `issue new` and a plan row file their facts as), joined; empty when it had none */
  text: string
  /** the latest amend's facts, which replace that first note and overlay the signals' key by key; empty while nobody amended */
  amended: string
}

/** A finalized attempt of a closed Issue (within 90 days) with a worktree path: the sweep looks at it again when the directory is still there. */
export interface KeptWorktree {
  issue: IssueId
  attempt: number
  repo: string
  path: string
  /** the branch of the attempt's row: an attempt that took over a landing runs on an earlier one's */
  branch: string
  /** the reason stored with it (may also carry branch notes) */
  kept: string | null
  /** what the sweep saw when only unlanded commits kept it: unchanged, it is not looked at again */
  look: string | null
}

/** The whole lines of a live file from a byte on. */
export interface LivePiece {
  /** which file it is: a file made anew under the same name is another one, read from its start */
  file: string
  from: number
  to: number
  text: string
  /** when the file was last written */
  writtenAt: number
  /** whole or broken, there is more behind `to` that was there when it was read */
  more: boolean
}

/** The files the hooks of a lead or a chat's agent append what it says and does to (`live.ts`, `story.ts`), one a session. */
export interface LiveFiles {
  /** the lines written since `after`, about `bytes` of them (a longer line whole); null when the session has no file */
  piece(
    session: string,
    after: { file: string; readTo: number } | null,
    bytes: number,
  ): Promise<Result<LivePiece | null, PortError>>
  /** the whole lines within the last `bytes` of a session's file; empty when it has none */
  tail(session: string, bytes: number): Promise<Result<string, PortError>>
  /** the sessions that have a file */
  sessions(): Promise<Result<string[], PortError>>
  remove(session: string): Promise<Result<void, PortError>>
}

export interface LeadStore {
  /** the worktree paths of closed Issues' finalized attempts, newest Issue first */
  keptWorktrees(): Promise<KeptWorktree[]>
  markLook(issue: IssueId, attempt: number, look: string | null): Promise<void>
  /** the signals an Issue was filed from or joined, oldest first, at most `limit` */
  signalsOf(issue: IssueId, limit: number): Promise<BriefSignal[]>
  /** the document the Issue was filed with, or null */
  filedReportOf(issue: IssueId): Promise<BriefReport | null>
  /** what the light seat's rule reads beyond the Issue: the hygiene finding that filed it, an unrouted monitor filed home, the text of its signals */
  originOf(issue: IssueId): Promise<SeatOrigin>

  attempt(issue: IssueId, attempt: number): Promise<LeadAttempt | null>
  /** one more call of `program` the relay refused a lead on another machine: what such leads miss, by program */
  relayMissed(issue: IssueId, attempt: number, program: string): Promise<void>
  /** the attempt's row, made on the first try; every later try counts */
  tried(issue: IssueId, attempt: number, branch: string, at: Date): Promise<LeadAttempt>
  saveWorktree(
    issue: IssueId,
    attempt: number,
    input: { account: string; repoPath: string; worktreePath: string; baseSha: string },
  ): Promise<void>
  saveStarted(
    issue: IssueId,
    attempt: number,
    input: {
      terminal: string
      tab: string | null
      space: string | null
      at: Date
      /** `program`: the profile id the lead runs on, absent for Claude Code */
      seat: { tier: Tier; effort: Effort; program?: string }
    },
  ): Promise<void>
  markGone(issue: IssueId, attempt: number, at: Date): Promise<void>
  /** the gone attempts that are still their `working` Issue's attempt: nothing runs the Issue and no look follows them */
  orphaned(): Promise<LeadAttempt[]>
  /** the lead is dormant (marking twice keeps the first time) */
  markDormant(issue: IssueId, attempt: number, at: Date): Promise<void>
  /** the account the attempt's session is started on and the one it moved from (`LeadAttempt.movedFrom`), and nothing else */
  saveAccount(issue: IssueId, attempt: number, account: string, movedFrom: string | null): Promise<void>
  /** the dormant lead runs again: the mark and the failed resumes are cleared */
  markRevived(
    issue: IssueId,
    attempt: number,
    terminal?: { address: string; tab: string | null; space: string | null; account?: string },
  ): Promise<void>
  /** a resume of the dormant session failed; the count of failures including this one */
  reviveFailed(issue: IssueId, attempt: number): Promise<number>
  /** attempts with a terminal that are not marked gone, of Issues that are not closed: the ones to look at */
  followed(): Promise<LeadAttempt[]>
  /** the attempts on lead hosts whose terminals are not closed for good, of closed Issues too */
  remote(): Promise<RemoteAttempt[]>
  /** the attempts a silent host outlived, whose finalize is done and whose late collection is still to do */
  outlived(): Promise<RemoteAttempt[]>
  /** sets or (null) clears the mark that the attempt ended under a silent host */
  markOutlived(issue: IssueId, attempt: number, at: Date | null): Promise<void>
  /** the lead's terminal runs no agent: a loss is opened (one open at a time, a second call keeps the first) */
  markAgentLost(issue: IssueId, attempt: number, at: Date): Promise<void>
  /** the lead's agent runs again: the open loss, if any, is closed */
  markAgentFound(issue: IssueId, attempt: number, at: Date): Promise<void>
  /** the attempts whose loss is open */
  openLosses(): Promise<{ issueId: IssueId; attempt: number }[]>
  /** leads running on a program now (started, not gone, not dormant, the current attempt of an Issue neither queued nor closed), apart from the attempt asked for: the open seat's cap */
  runningOn(program: string, apart: { issue: IssueId; attempt: number } | null): Promise<number>

  /** false when the key is stored already: a replay */
  appendHook(input: {
    issue: IssueId
    attempt: number
    session: string
    fact: Omit<HookFact, 'seq'>
    receivedAt: Date
  }): Promise<boolean>
  hookFacts(session: string): Promise<HookFact[]>
  /** the keys of the hook events stored for these sessions: one read, for the spool's first pass after a start */
  hookKeys(sessions: string[]): Promise<Set<string>>

  /** the `continue` deliveries of an attempt, oldest first */
  resumesOf(issue: IssueId, attempt: number): Promise<Delivery[]>
  /** the note deliveries of an attempt, oldest first */
  notesOf(issue: IssueId, attempt: number): Promise<Delivery[]>
  authMarks(): Promise<AuthMarkRow[]>
  /** marks the account (or marks it again after the owner cleared it) */
  markAuth(input: { account: string; at: Date; errandKey: string; label: string }): Promise<void>
  /** takes back a `continue` or note claim that typed nothing (an untyped claim only), so the next pass tries again */
  unclaimDelivery(key: string): Promise<void>
  clearAuth(account: string, at: Date): Promise<void>
  /**
   * one row per edge incident, its leads and window kept at the largest seen; a burst that starts within the incident gap
   * of an earlier row's end is the same outage (the same leads failing again) and grows that row
   */
  recordEdge(input: { key: string; firstAt: Date; lastAt: Date; leads: number; plans: number; at: Date }): Promise<void>

  delivery(key: string): Promise<Delivery | null>
  /** false when the key is claimed already */
  claimDelivery(delivery: Omit<Delivery, 'sentAt' | 'typedAt' | 'forced'>): Promise<boolean>
  /**
   * set before a call that may reach the lead, set back to what it was when it answered that nothing did; `text`
   * replaces the delivery's words when the call says more than they did
   */
  markSent(key: string, at: Date | null, text?: string): Promise<void>
  markTyped(key: string, at: Date, forced: boolean): Promise<void>
  /** the typing times of an attempt's deliveries: what tells a turn the factory started from one the owner did */
  typedAt(issue: IssueId, attempt: number): Promise<Date[]>
  /** a delivery sent after `since` and never confirmed typed: a call that may have reached the lead */
  sentUntyped(issue: IssueId, attempt: number, since: Date): Promise<boolean>

  /** false when this turn was sent back already */
  recordSendBack(input: { key: string; issue: IssueId; attempt: number; turn: number; at: Date }): Promise<boolean>
  sentBack(key: string): Promise<boolean>

  finalization(issue: IssueId, attempt: number): Promise<Finalization | null>
  markStep(
    issue: IssueId,
    attempt: number,
    step: FinalizeStep,
    at: Date,
    detail?: { archived?: number; kept?: string | null; path?: string | null },
  ): Promise<void>
  markFinalized(issue: IssueId, attempt: number, at: Date): Promise<void>
}

/** A signal the reaper sent to a process of a closed attempt (`dry`: the rows of the retired dry-run mode, kept until they age out). */
export interface ReapedRow {
  at: Date
  pid: number
  session: string
  worktree: string | null
  comm: string
  signal: 'SIGTERM' | 'SIGKILL' | 'dry'
  reason: 'session' | 'worktree'
  ageS: number
}

/** The host's processes with their lead session and directory; null when `ps` or `lsof` could not answer (never an error). */
export interface ReaperProcesses {
  read(): Promise<ReaperProc[] | null>
}

/** Ends a process. False when it was not signalled: gone already, or no longer the process that was decided on. */
export interface ProcessKiller {
  signal(target: { pid: number; ageS: number }, signal: 'SIGTERM' | 'SIGKILL'): Promise<boolean>
}

/** A watch whose last checks were all blocked, the newest with a failing `checkout` check: the checkout could not be moved to the shipped commit. */
export interface BlockedWatch {
  issue: IssueId
  watch: number
  attempt: number
  checks: number
  since: Date
  detail: string
}

/** The main checkout of a repo, read now (called outside any transaction). `null`: not locatable, not ours to look at. */
export interface MainCheckouts {
  look(repo: string): Promise<Result<MainCheckoutLook | null, PortError>>
}

/** The reaper's tables: the attempts it weighs and the signals it sent. */
export interface ReaperStore {
  /** the attempts the reaper weighs: those not finalized, and those finalized since `since` */
  reaperAttempts(since: Date): Promise<ReaperAttempt[]>
  /** the SIGTERMs recorded since `since`, oldest first */
  termedSince(since: Date): Promise<{ pid: number; ageS: number }[]>
  recordReaped(rows: readonly ReapedRow[]): Promise<void>
  /** drops the rows older than `before`; how many */
  pruneReaped(before: Date): Promise<number>
}

/** Read-only SQL on other domains' tables for the steward's look at the live leads' repos and their watches (`docs/architecture.md`: cross-domain SQL lives in `read/`). */
export interface LeadLoopReads {
  /** watching Issues whose open watch has had at least `streak` checks in a row, all blocked, and whose newest run has a failing `checkout` check */
  blockedCheckouts(streak: number, limit: number): Promise<BlockedWatch[]>
  /** the repos with a live lead (Issues `working` or `watching`) and those Issues, ordered by repo and id */
  liveRepos(limit: number): Promise<{ repo: string; issues: IssueId[] }[]>
}
