/**
 * The step host's own retention (issue 2035). `factory-steps` on the VPS holds one worktree per project and slot (with
 * its `node_modules`, 1.6 GB for basalt-ui) and the bun cache every install shares; nothing else ever removes either, and
 * the host's disk alert pages at 85 %. One ssh of this script, at most every `TRIM_EVERY_MS`, keeps both bounded:
 *
 * - a scratch directory `~/exp<issue>` (a lead's experiment on the VPS, which nothing else ever removes) in which no
 *   file or directory changed for `EXP_IDLE_DAYS` is removed. This part needs neither the step directory nor docker; files a
 *   container left root-owned are removed by a container (the step image, else any local image) when docker answers.
 * - a slot copy (`<project>/<n>` and `<project>/<n>.run`) whose `.run` directory, rewritten by every step of the slot, has
 *   not changed for `COPY_IDLE_DAYS` (`PRESSURE_IDLE_DAYS` while the disk is over `DISK_TRIM_PCT` percent used) is removed,
 *   then its worktree record in the project's bare repository. The bare repository (50 to 140 MB) stays, so the next
 *   snapshot pushes only what is new.
 * - last, while the step directory is still over `ROOT_CAP_GIB`, slot copies go least recently used first, never one whose
 *   `.run` changed in the last `SETUP_MINUTES` (a step checking out has no container yet).
 * - what is older than `TMP_IDLE_MINUTES` in the cache's `.tmp` (an install's unpack directory that was never renamed into
 *   the cache) is removed.
 * - under `mac-native/` (native steps of a MacBook), what a crash left of a copy goes after `COPY_IDLE_DAYS`, and one bare
 *   repository a pass is packed by the same rule. Only beside a pinned bare repository: other folders there stay.
 * - at the end, one bare repository over `GC_PACKS` packs or `GC_MIB` is packed with `git gc` (`gcLines`).
 * - a bun cache entry (a whole `<name>@<version>@@@1` directory, never a part of one: bun takes a half entry for a whole
 *   one) no install has read for `CACHE_IDLE_DAYS` is removed; while the cache is still over `CACHE_CAP_GIB` the age
 *   tightens to 7, 3 and then 1 day. The mount is `relatime`, so a read marks a file's access time within a day.
 *
 * On a host that keeps `node_modules` and the bun cache in docker volumes (`volumes`, the MacBook), the cache is trimmed
 * inside a container, the volume of a removed copy is removed with it, and what the mounted folder held of either before
 * is removed.
 *
 * Docker's own disk (`docker_disk`, the steps VM's on a runner-mode host, the home's on the VPS) is trimmed in the same
 * pass. Images and volumes are only of what carries the factory's label: a step image of an older `STEP_IMAGE_REVISION`, one of this revision
 * no step used for `STEP_IMAGE_IDLE_DAYS` and a repo's own image none used for `REPO_IMAGE_IDLE_DAYS` (docker keeps no
 * last use: each run touches `<root>/.images/<tag>`, and an image without one is first seen now); the build cache over
 * `BUILD_CACHE_GB`, least recently used first, and that is docker's whole build cache (unlabelled: every project's, the VPS's
 * included, as the factory's own cache is its share); and a `node_modules` volume of a platform its copy no longer has.
 * Over `STEP_IMAGES_CAP_GIB` of step images the longest idle go sooner. Over
 * `DISK_TRIM_PCT` percent of that disk the image ages drop to a day and the cache's ceiling to `PRESSURE_BUILD_CACHE_GB`.
 *
 * The closed-Issue sweep (`scratchScript`, `sweepScript`) comes before this script: the host's `~/vps/scripts/exp-sweep.sh`
 * removes the `~/exp<issue>` and `~/agw<issue>` directories of the Issues the factory says are closed (any age, as root, so
 * a container's files go too); the VPS has no factory CLI, so the probe lists the directories and passes the closed ids.
 *
 * On a host with volumes a copy's `node_modules` volume counts into its size and into the total held against the cap, goes
 * with the copy (first: a volume a container holds keeps its copy), and both size rules keep the most recently used copy of
 * each project. Over `DISK_TRIM_PCT`, after the images and the build cache, copies go least recently used first whatever
 * their age until the disk is under the line.
 *
 * Both scripts flush before their ssh session ends (`FLUSH_ON_EXIT`): what they removed and read is dirty in its cgroup.
 *
 * The slot and cache parts do nothing when docker does not answer. While a step container or a box's run is there, a
 * host folder's copies still go by age alone, the images and the build cache are trimmed (docker keeps what is in use), and
 * the bun cache (an install may read it), the bare repositories and the size rule are left; a host with volumes is trimmed
 * beside its steps only over `DISK_TRIM_PCT`. A running step's copy is kept by its fresh `.run` (and its mounted volume).
 * The VPS's warm boxes are never all idle, so a trim that waited for that never held its budget (issue 13816). The exp part
 * runs regardless of a running step or an unanswering docker, and uses docker only for the root-owned fallback. A step that
 * starts mid-trim and meets a removed copy fails as a host failure and runs on the mini.
 */
import {
  BOX_DIR_LABEL,
  BOX_LABEL,
  FLUSH_ON_EXIT,
  offMuxEdge,
  STEP_CACHE_VOLUME,
  STEP_COPY_LABEL,
  STEP_IMAGE_REVISION,
  stepGitEnv,
} from '@software-factory/contract'
import {
  BUILD_CACHE_GB,
  CACHE_CAP_GIB,
  CACHE_IDLE_DAYS,
  COPY_IDLE_DAYS,
  DISK_TRIM_PCT,
  EXP_IDLE_DAYS,
  GC_EVERY_DAYS,
  GC_MIB,
  GC_PACKS,
  PRESSURE_BUILD_CACHE_GB,
  PRESSURE_IDLE_DAYS,
  REPO_IMAGE_IDLE_DAYS,
  ROOT_CAP_GIB,
  STEP_IMAGE_IDLE_DAYS,
  STEP_IMAGE_SETTLE_MINUTES,
  STEP_IMAGES_CAP_GIB,
} from '../../domains/capacity/remote.ts'
import { NATIVE_DIR } from '../../kernel/step-hosts.ts'

const KIB_PER_GIB = 1024 * 1024

/** Under a MacBook's step directory: written by each trim that ran beside no step, so it left nothing out. */
export const TRIM_STAMP = '.trimmed'

/**
 * A MacBook's trim ends by handing the blocks its steps VM freed back to the Mac: the disk file grows with every write and
 * shrinks only on a discard, which the VM's own timer runs weekly and only if it is up then (95 GiB on the Mac for 52 GB
 * held, 31 Dec 2026). On exit, so a trim that left early for a running step gives back too; fstrim is safe beside steps.
 */
const GIVE_BACK_ON_EXIT = `trap 'sync; colima ssh -p steps -- sudo -n fstrim /var/lib/docker </dev/null || echo "trim: the steps VM did not give its freed blocks back"' EXIT`

/** The longest one `git gc` runs (where the host has `timeout`), inside the trim's own process timeout. */
const GC_SECONDS = 900

/** A start whose lock is older than this is a caller that died (`LOCK_STALE_MINUTES` of the CLI). */
const LOCK_MINUTES = 30

/** `busy <dir>`: a caller is setting the box up, or the agent has a run that has not ended. */
export const BUSY_FUNCTION = [
  'busy() {',
  `  [ -z "$(find "$1.lock" -maxdepth 0 -mmin -${LOCK_MINUTES} 2>/dev/null)" ] || return 0`,
  '  [ "$2" = running ] || return 1',
  '  for run in "$1".run/state/runs/*/; do',
  '    [ ! -f "$run/running" ] || return 0',
  '  done',
  '  return 1',
  '}',
].join('\n')

/**
 * `unregister <bare> <copy>` removes the removed copy's own record, the entry whose `gitdir` names it. Never
 * `git worktree prune`: `git worktree add` makes `worktrees/<n>` before it locks it, and a prune deletes an entry that
 * has neither lock nor `gitdir` yet, a sibling's being added.
 */
export const UNREGISTER_FUNCTION = [
  'unregister() {',
  '  for entry in "$1"/worktrees/*/; do',
  '    [ -f "$entry/gitdir" ] || continue',
  `    case "$(cat "$entry/gitdir")" in */"\${2#/}"/.git) rm -rf "$entry" ;; esac`,
  '  done',
  '}',
].join('\n')

/** A script as one `sh -c` word: a MacBook's login shell is zsh, which reads a glob that matches nothing as an error. */
export const viaSh = (script: string): string => offMuxEdge(`sh -c ${shq(script)}`)

/** A copy a step is setting up has a `.run` written within this: the size rule leaves it. */
const SETUP_MINUTES = 15

/**
 * What a killed or raced install left in the cache's `.tmp`, older than this, is removed: no install runs that long. On
 * the VPS it held 44 GiB and most of the disk's used inodes (issue 6927).
 */
const TMP_IDLE_MINUTES = 60

/** The sweep script of the `vps` repo's checkout in the remote user's home. */
const SWEEP_SCRIPT = 'vps/scripts/exp-sweep.sh'

/** The shell script that prints `scratch <issue>` for each `~/exp<issue>` and `~/agw<issue>` directory (a symlink is skipped). */
export function scratchScript(): string {
  return [
    'cd "$HOME" || exit 0',
    'for dir in exp[0-9]* agw[0-9]*; do',
    '  [ -d "$dir" ] && [ ! -L "$dir" ] || continue',
    `  id="\${dir#exp}"; id="\${id#agw}"`,
    '  case "$id" in ""|*[!0-9]*) continue ;; esac',
    '  echo "scratch $id"',
    'done',
  ].join('\n')
}

/** The issue numbers `scratchScript` printed, in order and without a repeat (an `exp7` and an `agw7` are one Issue). */
export function parseScratch(stdout: string): number[] {
  const ids = stdout.split('\n').flatMap((line) => {
    const match = /^scratch (\d{1,9})$/.exec(line.trim())
    // an Issue number starts at 1: an `exp0` is not an Issue's directory
    const id = Number(match?.[1])
    return id >= 1 ? [id] : []
  })
  return [...new Set(ids)]
}

/**
 * The shell script that has the host's sweep remove the scratch directories of these closed Issues, as root (`sudo -n`:
 * never a password prompt). A host without the script or without passwordless sudo says so in a `trim:` line and exits 0.
 */
export function sweepScript(closed: readonly number[]): string {
  const ids = closed.filter((id) => Number.isSafeInteger(id) && id > 0).join(' ')
  return [
    'cd "$HOME" || exit 0',
    FLUSH_ON_EXIT,
    `[ -x ${SWEEP_SCRIPT} ] || { echo "trim: no ${SWEEP_SCRIPT} on the step host, closed Issues' scratch directories stay"; exit 0; }`,
    `sudo -n "$HOME/${SWEEP_SCRIPT}" --closed ${ids} 2>&1 || echo "trim: exp-sweep.sh did not finish cleanly"`,
  ].join('\n')
}

/** One word for a POSIX shell: single-quoted, a quote inside closed and escaped. */
export const shq = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/**
 * The cache trim of a host with volumes, inside any step image there (none: no step ran yet, nothing to trim), and the
 * removal of what the mounted folder holds from before the volumes: its cache, and files under a copy's mountpoint.
 */
function volumeCacheLines(cacheLoop: readonly string[], root: string): string[] {
  const inside = ['entries=0', 'cache=/cache/bun', ...cacheLoop, 'echo "$entries"'].join('\n')
  return [
    `rm -rf ${root}/.cache`,
    `for modules in ${root}/*/[0-9]*/node_modules; do`,
    '  [ -d "$modules" ] && [ -n "$(ls -A "$modules")" ] && rm -rf "$modules"',
    'done',
    'img=$(docker images -q --filter label=factory.image=step 2>/dev/null | head -n 1)',
    'if [ -n "$img" ]; then',
    `  entries=$(docker run --rm --network none --user "$(id -u):$(id -g)" -v ${STEP_CACHE_VOLUME}:/cache --entrypoint sh "$img" -c ${shq(inside)}) || echo "trim: the bun cache volume was not trimmed"`,
    '  [ -n "$entries" ] || entries=0',
    'fi',
  ]
}

/** The docker disk's use in percent as `df` says it: the steps VM's own where docker runs in one, else the home's. */
const dfLine = (volumes: boolean): string =>
  `used=$(${volumes ? 'colima ssh -p steps -- df -Pk /var/lib/docker 2>/dev/null' : 'df -Pk .'} | awk 'NR==2 { sub("%", "", $5); print $5 }')`

/** An awk program that sums docker's sizes (`1.366GB`, decimal units), one a line in the first field, as KiB. */
const SIZES_KIB = [
  '{',
  '  unit = $1; sub(/^[-0-9.]+/, "", unit)',
  '  times = unit == "kB" ? 1e3 : unit == "MB" ? 1e6 : unit == "GB" ? 1e9 : unit == "TB" ? 1e12 : 1',
  '  if ($1 + 0 > 0) sum += ($1 + 0) * times / 1024',
  '}',
  'END { printf "%d", sum }',
].join('\n')

/** Over the ceiling of the step images, those idle the longest go, one in use or used lately never (`rmi` refuses the first). */
function imageCapLines(root: string, capGib: number): string[] {
  return [
    `listed=$(docker images --filter label=factory.image=step --format '{{.Size}}') || { listed=; echo "trim: step image sizes not read, none removed for the ceiling"; }`,
    `imgkib=$(printf '%s\\n' "$listed" | awk ${shq(SIZES_KIB)})`,
    `for tag in $(ls -tr ${root}/.images); do`,
    `  [ "$imgkib" -gt ${capGib * KIB_PER_GIB} ] || break`,
    `  [ -z "$(find "${root}/.images/$tag" -mmin -${STEP_IMAGE_SETTLE_MINUTES})" ] || continue`,
    `  size=$(docker images --format '{{.Size}}' "factory-step:$tag" | awk ${shq(SIZES_KIB)})`,
    '  [ "$size" -gt 0 ] || continue',
    '  docker rmi "factory-step:$tag" >/dev/null 2>&1 || continue',
    `  rm -f "${root}/.images/$tag"; images=$((images + 1)); imgkib=$((imgkib - size))`,
    'done',
  ]
}

/**
 * Adds what each slot copy's `node_modules` volumes take to `$sizes`, under the copy's path, and their sum to `$volkib`
 * (empty: not readable).
 * A warm box's volume is not a copy's: the box reaper ends it.
 */
function volumeSizeLines(root: string): string[] {
  const format = `{{range .Volumes}}{{.Label "${STEP_COPY_LABEL}"}} {{.Size}}{{println}}{{end}}`
  // docker says `1.366GB` (decimal units), and `-1B` for a volume it could not measure
  const toKib = [
    '$1 ~ /^[^\\/]+\\/[0-9]+$/ {',
    '  unit = $2; sub(/^[-0-9.]+/, "", unit)',
    '  times = unit == "kB" ? 1e3 : unit == "MB" ? 1e6 : unit == "GB" ? 1e9 : unit == "TB" ? 1e12 : 1',
    '  if ($2 + 0 > 0) printf "%d\\t%s/%s\\n", ($2 + 0) * times / 1024, root, $1',
    '}',
  ].join('\n')
  return [
    `if listed=$(docker system df -v --format ${shq(format)}); then`,
    `  shares=$(printf '%s\\n' "$listed" | awk -v root=${shq(root)} ${shq(toKib)})`,
    `  sizes=$(printf '%s\\n%s\\n' "$sizes" "$shares")`,
    `  volkib=$(printf '%s\\n' "$shares" | awk '{ sum += $1 } END { print sum + 0 }')`,
    'else',
    '  echo "trim: the volume sizes were not readable, the cap counts the folder alone"',
    '  shares=; volkib=',
    'fi',
  ]
}

/** `forget <run>` takes a removed copy out of what the host holds, and its volumes out of their share. */
function forgetLines(volumes: boolean): string[] {
  const of = (sizes: string): string =>
    `$(printf '%s\\n' "${sizes}" | awk -F '\\t' -v copy="\${1%.run}" -v run="$1" '$2 == copy || $2 == run { sum += $1 } END { print sum + 0 }')`
  return [
    'forget() {',
    `  held=$((held - ${of('$sizes')}))`,
    ...(volumes ? [`  [ -z "$volkib" ] || volkib=$((volkib - ${of('$shares')}))`] : []),
    '}',
  ]
}

/** Over the disk line, copies go least recently used first whatever their age, one of each project kept, until under it. */
function pressureLines(input: { root: string; diskPct: number }): string[] {
  return [
    'pressed=0',
    // what the rules above removed counts first
    dfLine(true),
    `for run in $(ls -dtr ${input.root}/*/[0-9]*.run 2>/dev/null); do`,
    `  [ -n "$used" ] && [ "$used" -gt ${input.diskPct} ] || break`,
    '  spare "$run" || continue',
    '  drop "$run" || continue',
    '  forget "$run"',
    '  pressed=$((pressed + 1))',
    `  ${dfLine(true)}`,
    '  [ -n "$used" ] || echo "trim: the docker disk\'s use was not readable, no further copy removed"',
    'done',
    `[ "$pressed" -eq 0 ] || echo "trim: removed $pressed copies for the disk line, the disk is at \${used:-an unread} percent"`,
  ]
}

/** The step images no step will use again, or none lately; only the factory's own names under its own label. */
function imageLines(root: string, cache: { gb: number; pressureGb: number; imagesCapGib: number }): string[] {
  const day = 24 * 60
  return [
    'images=0',
    `mkdir -p ${root}/.images`,
    `for line in $(docker images --filter label=factory.image=step --format '{{.ID}}|{{.Repository}}|{{.Tag}}'); do`,
    `  id=\${line%%|*}; rest=\${line#*|}; repo=\${rest%%|*}; tag=\${rest#*|}`,
    // a rebuild under the same tag leaves the older image without one
    '  if [ "$tag" = "<none>" ]; then docker rmi "$id" >/dev/null 2>&1 && images=$((images + 1)); continue; fi',
    '  [ "$repo" = factory-step ] || continue',
    '  old=0',
    '  case "$tag" in',
    `    bun-*-r[0-9]*) rev=\${tag##*-r}; [ "\${rev%%-*}" -ge ${STEP_IMAGE_REVISION} ] || old=1; idle=${STEP_IMAGE_IDLE_DAYS * day} ;;`,
    `    repo-*) idle=${REPO_IMAGE_IDLE_DAYS * day} ;;`,
    '    *) continue ;;',
    '  esac',
    `  [ "$tight" = 0 ] || idle=${day}`,
    `  seen="${root}/.images/$tag"`,
    '  if [ "$old" = 0 ]; then',
    '    [ -e "$seen" ] || { touch "$seen"; continue; }',
    '    [ -z "$(find "$seen" -mmin -"$idle")" ] || continue',
    '  fi',
    '  if docker rmi "$repo:$tag" >/dev/null 2>&1; then images=$((images + 1)); rm -f "$seen"; else echo "trim: image $repo:$tag was not removed"; fi',
    'done',
    ...imageCapLines(root, cache.imagesCapGib),
    '[ "$images" -eq 0 ] || echo "trim: removed $images step images"',
    `limit=${cache.gb}gb; [ "$tight" = 0 ] || limit=${cache.pressureGb}gb`,
    'if pruned=$(docker builder prune -af --max-used-space "$limit" 2>/dev/null); then',
    "  pruned=$(printf '%s\\n' \"$pruned\" | awk '/^Total/ { print $NF }')",
    '  [ -z "$pruned" ] || [ "$pruned" = 0B ] || echo "trim: removed $pruned of build cache"',
    'else',
    '  echo "trim: the build cache was not pruned"',
    'fi',
  ]
}

/**
 * A `node_modules` volume whose copy is gone (this pass's removals, or one an earlier pass could not remove), or has
 * another platform now (the slot's `factory-platform-<n>` in the bare repository names it), is removed; one a container
 * holds is left, since docker refuses it (a warm box's was tried and counted as a failure). One line per pass
 * for those docker would not remove: each line is an error record, and a slow VM fails every volume at once.
 */
function orphanVolumeLines(root: string): string[] {
  return [
    'lost=0; lostone=',
    `for volume in $(docker volume ls -q --filter label=${STEP_COPY_LABEL}); do`,
    `  copy=$(docker volume inspect -f '{{index .Labels "${STEP_COPY_LABEL}"}}' "$volume") || continue`,
    '  keep=1',
    `  [ -d "${root}/$copy.run" ] || keep=0`,
    `  marker="${root}/\${copy%/*}.git/factory-platform-\${copy##*/}"`,
    '  if [ "$keep" = 1 ] && [ -f "$marker" ]; then',
    '    has=$(tr / - < "$marker")',
    `    [ "\${volume##*.}" = "\${has:-native}" ] || keep=0`,
    '  fi',
    '  [ "$keep" = 1 ] || [ -n "$(docker ps -aq --filter volume="$volume")" ] || docker volume rm "$volume" >/dev/null 2>&1 || { lost=$((lost + 1)); lostone=$volume; }',
    'done',
    '[ "$lost" -eq 0 ] || echo "trim: $lost node_modules volumes were not removed, the next pass tries again, one is $lostone"',
  ]
}

/**
 * The first bare repository over `GC_PACKS` packs or `GC_MIB` that was not tried lately is packed, what is unreachable
 * and older than a day dropped, at the lowest CPU and disk priority the host has. The marker is set before the run, so a
 * repository whose gc fails or stays large never holds back the others.
 */
function gcLines(root: string, native: string): string[] {
  return [
    'packs() {',
    '  set -- "$1"/objects/pack/*.pack',
    '  [ -e "$1" ] && echo $# || echo 0',
    '}',
    'kib() { du -sk "$1" | cut -f1; }',
    'low="nice -n 19"',
    'command -v ionice >/dev/null 2>&1 && low="$low ionice -c 3"',
    `command -v timeout >/dev/null 2>&1 && low="$low timeout ${GC_SECONDS}"`,
    `for repo in ${root}/*.git ${native}/*.git; do`,
    '  [ -d "$repo" ] || continue',
    // under the native folder only what a step's prepare made
    `  case "$repo" in ${native}/*) pinned "$repo" || continue ;; esac`,
    `  [ -z "$(find "$repo/factory-gc" -mmin -${GC_EVERY_DAYS * 24 * 60} 2>/dev/null)" ] || continue`,
    '  before=$(packs "$repo"); size=$(kib "$repo")',
    `  [ "$before" -gt ${GC_PACKS} ] || [ "$size" -gt ${GC_MIB * 1024} ] || continue`,
    '  touch "$repo/factory-gc"',
    `  if said=$(${stepGitEnv('"$repo"')} $low git -C "$repo" -c pack.threads=1 -c pack.windowMemory=100m gc --quiet --prune=1.day.ago 2>&1); then`,
    `    echo "trim: removed garbage from \${repo##*/}: $before to $(packs "$repo") packs, $size KiB to $(kib "$repo") KiB"`,
    '  else',
    `    echo "trim: git gc of \${repo##*/} failed: $(printf '%s' "$said" | tail -n 1)"`,
    '  fi',
    '  break',
    'done',
  ]
}

/** Whether a directory is a bare repository a step's prepare made: it pins `commondir` to itself (`pinLine`). */
const PINNED_FUNCTION = 'pinned() { [ -f "$1/commondir" ] && [ "$(cat "$1/commondir")" = . ]; }'

/**
 * What a crash left of a native step (`<project>/<n>`, `<n>.run`, `<n>.done`) once all of it is `days` old, then the
 * record of the copy. Only beside a pinned bare repository: the native folder also holds what no step made. No docker and
 * no look for a running step: a run writes its `.run` anew.
 */
function nativeCopyLines(native: string, days: number): string[] {
  return [
    PINNED_FUNCTION,
    'natives=0',
    `for bare in ${native}/*.git; do`,
    '  pinned "$bare" || continue',
    `  proj=\${bare%.git}`,
    '  for left in "$proj"/[0-9]*; do',
    `    n=\${left##*/}; n=\${n%.run}; n=\${n%.done}`,
    '    case "$n" in *[!0-9]*) continue ;; esac',
    '    set --',
    '    for part in "$proj/$n" "$proj/$n.run" "$proj/$n.done"; do [ ! -e "$part" ] || set -- "$@" "$part"; done',
    // empty: an earlier name of this slot removed it
    '    [ $# -gt 0 ] || continue',
    `    [ -z "$(find "$@" -maxdepth 0 -mtime -${days})" ] || continue`,
    '    rm -rf "$@" || { echo "trim: $proj/$n was not removed"; continue; }',
    '    unregister "$bare" "$proj/$n"',
    '    natives=$((natives + 1))',
    '  done',
    '  [ ! -d "$proj" ] || [ -n "$(ls -A "$proj")" ] || rmdir "$proj"',
    'done',
    '[ "$natives" -eq 0 ] || echo "trim: removed $natives idle native copies"',
  ]
}

/**
 * The lead checkouts on a lead host (`<root>/work/<key>`, `kernel/lead-layout.ts`), in two passes around the mini's fetch.
 * `save`: a clone whose attempt has ended (`ended`), with no container holding it, is saved as `<root>/late/<key>/save.bundle`:
 * its HEAD, its uncommitted files and every ref it holds, verified. `remove`: a clone of `keys` (those the mini holds the
 * save of), no container holds and no file changed for `minutes` in (the object store aside: a save freshens it), is removed. A save that fails and a submodule keep it.
 * Its out repository stays. Docker not answering removes none; a checkout git cannot read stays, and the line says so.
 */
export type LeadPass =
  | { root: string; minutes: number; phase: 'save'; ended: readonly string[] }
  | { root: string; minutes: number; phase: 'remove'; keys: readonly string[] }

function leadCheckoutLines(input: LeadPass): string[] {
  const keys = input.phase === 'save' ? input.ended : input.keys
  for (const key of keys) if (!/^\d+-\d+$/.test(key)) throw new Error(`not a lead key: ${key}`)
  const late = `${input.root}/late`
  const common = [
    'leads=0',
    // a git of ours over the clone's objects and refs: no config of its own, so nothing a lead wrote in one runs here
    'lateSave() {',
    '  k=$1; c=$2; late=$3',
    '  mkdir -p "$late" 2>/dev/null && t=$(mktemp -d "$late/.tmp.XXXXXX" 2>/dev/null) || { echo "trim: $c kept, no late save directory"; return 1; }',
    '  g="$t/g"; b="$t/b"; x="$t/index"',
    '  git init -q --bare "$g" && { echo "$c/.git/objects"; [ ! -f "$c/.git/objects/info/alternates" ] || cat "$c/.git/objects/info/alternates"; } > "$g/objects/info/alternates" || { rm -rf "$t"; echo "trim: $c kept, not saved"; return 1; }',
    '  head=$(git --git-dir="$c/.git" rev-parse --verify -q HEAD) && git --git-dir="$c/.git" for-each-ref --format="update %(refname) %(objectname)" > "$t/refs" && git --git-dir="$g" update-ref --stdin < "$t/refs" || { rm -rf "$t"; echo "trim: $c kept, its refs are not read"; return 1; }',
    '  if git --git-dir="$c/.git" rev-parse -q --verify refs/stash > /dev/null; then',
    '    [ -f "$c/.git/logs/refs/stash" ] && [ ! -L "$c/.git/logs/refs/stash" ] && awk \'$2 !~ /^0+$/ { print $2 }\' "$c/.git/logs/refs/stash" > "$t/stash" || { rm -rf "$t"; echo "trim: $c kept, its stash is not read"; return 1; }',
    '    i=0; while read -r s; do i=$((i + 1)); echo "update refs/late-stash/$k/$i $s"; done < "$t/stash" > "$t/stashrefs"',
    '    git --git-dir="$g" update-ref --stdin < "$t/stashrefs" || { rm -rf "$t"; echo "trim: $c kept, its stash is not saved"; return 1; }',
    '  fi',
    '  GIT_INDEX_FILE="$x" git --git-dir="$g" --work-tree="$c" read-tree "$head" || { rm -rf "$t"; echo "trim: $c kept, its files are not read"; return 1; }',
    '  links=$(GIT_INDEX_FILE="$x" git --git-dir="$g" ls-files --stage) || { rm -rf "$t"; echo "trim: $c kept, its index is not read"; return 1; }',
    '  case "$links" in *"160000 "*) rm -rf "$t"; echo "trim: $c holds a submodule, kept"; return 1 ;; esac',
    '  GIT_INDEX_FILE="$x" git --git-dir="$g" --work-tree="$c" add -A || { rm -rf "$t"; echo "trim: $c kept, its files are not read"; return 1; }',
    '  links=$(GIT_INDEX_FILE="$x" git --git-dir="$g" ls-files --stage) || { rm -rf "$t"; echo "trim: $c kept, its index is not read"; return 1; }',
    '  case "$links" in *"160000 "*) rm -rf "$t"; echo "trim: $c holds a submodule, kept"; return 1 ;; esac',
    '  tree=$(GIT_INDEX_FILE="$x" git --git-dir="$g" write-tree) && snap=$(GIT_AUTHOR_NAME=factory GIT_AUTHOR_EMAIL=factory@localhost GIT_COMMITTER_NAME=factory GIT_COMMITTER_EMAIL=factory@localhost git --git-dir="$g" commit-tree "$tree" -p "$head" -m "factory late save $k") && git --git-dir="$g" update-ref "refs/factory/late/$k" "$snap" && git --git-dir="$g" bundle create "$b" --all && git --git-dir="$g" bundle verify "$b" > /dev/null && mkdir -p "$late/$k" && mv "$b" "$late/$k/save.bundle" || { rm -rf "$t"; echo "trim: $c kept, not saved"; return 1; }',
    '  rm -rf "$t"',
    '}',
    `listed=' ${keys.join(' ')} '`,
    "if names=$(docker ps -a --format '{{.Names}}'); then",
    `  for dir in ${input.root}/work/*; do`,
    '    [ -d "$dir" ] && [ ! -L "$dir" ] || continue',
    `    key=\${dir##*/}`,
    '    case " $listed " in *" $key "*) ;; *) continue ;; esac',
    '    printf \'%s\\n\' "$names" | grep -qx "factory-lead-$key" && continue',
  ]
  if (input.phase === 'save') {
    return [
      ...common,
      `    lateSave "$key" "$PWD/$dir" "$PWD/${late}" || continue`,
      '    echo "saved $key"',
      '  done',
      'else',
      '  echo "trim: docker did not answer, no lead checkout saved"',
      'fi',
    ]
  }
  return [
    ...common,
    `    [ -z "$(find "$dir" -path "$dir/.git/objects" -prune -o -mmin -${input.minutes} -print -quit)" ] || continue`,
    `    [ -f "$PWD/${late}/$key/save.bundle" ] || { echo "trim: $dir kept, no saved copy"; continue; }`,
    `    if rm -rf "$dir"; then leads=$((leads + 1)); rm -rf "${late}/$key" || echo "trim: ${late}/$key was not removed"; else echo "trim: $dir was not removed"; fi`,
    '  done',
    `  [ "$leads" -eq 0 ] || echo "trim: removed $leads lead checkouts idle ${input.minutes} minutes"`,
    'else',
    '  echo "trim: docker did not answer, no lead checkout removed"',
    'fi',
  ]
}

/** The lead host's two passes as a script of their own: `save` before the mini fetches, `remove` after it holds the save. */
export function leadPassScript(pass: LeadPass, docker = ''): string {
  return docker + ['cd "$HOME" || exit 0', FLUSH_ON_EXIT, ...leadCheckoutLines(pass)].join('\n')
}

/** The lead checkouts' keys a lead host's trim may remove: one listed by `leadKeysScript` and named in `ended`. */
export function leadKeysScript(root: string): string {
  return [`if [ -d "$HOME"/${root}/work ]; then`, `  ls -1 "$HOME"/${root}/work`, 'fi'].join('\n')
}

/** The shell script the step host runs (POSIX sh, run from the remote user's home); it prints a `trim:` line per kind of removal, and the probe logs each one. */
export function trimScript(input: {
  /** the label every step container carries: one running means nothing is removed */
  stepLabel: string
  copyDays?: number
  cacheDays?: number
  cacheCapGib?: number
  rootCapGib?: number
  diskPct?: number
  buildCacheGb?: number
  pressureBuildCacheGb?: number
  imagesCapGib?: number
  /** the host keeps `node_modules` and the bun cache in docker volumes (a grant's `volumes`) */
  volumes?: boolean
  expDays?: number
  root?: string
  /** false: leave the home's `exp<n>` directories alone (a personal machine's home is not the factory's to sweep) */
  scratch?: boolean
}): string {
  const copyDays = input.copyDays ?? COPY_IDLE_DAYS
  const expDays = input.expDays ?? EXP_IDLE_DAYS
  const cacheDays = input.cacheDays ?? CACHE_IDLE_DAYS
  const capKib = Math.round((input.cacheCapGib ?? CACHE_CAP_GIB) * KIB_PER_GIB)
  const root = input.root ?? 'factory-steps'
  const native = `${root}/${NATIVE_DIR}`
  const rootCapKib = Math.round((input.rootCapGib ?? ROOT_CAP_GIB) * KIB_PER_GIB)
  const diskPct = input.diskPct ?? DISK_TRIM_PCT
  const volumes = input.volumes === true
  // the age the cache is trimmed at, then the tighter ones that apply only while it is over its ceiling
  const ages = [cacheDays, ...[7, 3, 1].filter((days) => days < cacheDays)]
  const scratch =
    input.scratch === false
      ? []
      : [
          // `exp` and digits only: anything else in the home is not ours; a symlink is skipped, never followed
          'exps=0',
          'for dir in exp[0-9]*; do',
          '  [ -d "$dir" ] && [ ! -L "$dir" ] || continue',
          `  case "\${dir#exp}" in *[!0-9]*) continue ;; esac`,
          `  [ -z "$(find "$dir" -mtime -${expDays} -print -quit)" ] || continue`,
          '  rm -rf "$dir" 2>/dev/null',
          // a container leaves root-owned files (cargo's target, bun's cache): rm cannot remove them, a container can
          '  if [ -d "$dir" ]; then',
          '    img=$(docker images -q --filter label=factory.image=step 2>/dev/null | head -n 1)',
          '    [ -n "$img" ] || img=$(docker images -q 2>/dev/null | head -n 1)',
          `    [ -z "$img" ] || docker run --rm --entrypoint sh -v "$PWD/$dir:/x" "$img" -c 'rm -rf /x/* /x/.[!.]* /x/..?*' >/dev/null 2>&1`,
          '    rm -rf "$dir" 2>/dev/null',
          '  fi',
          '  [ -d "$dir" ] || exps=$((exps + 1))',
          'done',
          '[ "$exps" -eq 0 ] || echo "trim: removed $exps idle exp dirs"',
        ]
  // `$cache` is the cache's directory, on the host or in the container that has its volume mounted
  const cacheLoop = [
    'if [ -d "$cache" ]; then',
    // never an entry the loop below would see, so it is removed by age alone, before the cache is measured
    `  [ ! -d "$cache/.tmp" ] || find "$cache/.tmp" -mindepth 1 -maxdepth 1 -mmin +${TMP_IDLE_MINUTES} -exec rm -rf {} +`,
    `  for days in ${ages.join(' ')}; do`,
    `    [ "$days" = ${cacheDays} ] || [ "$(du -sk "$cache" | cut -f1)" -gt ${capKib} ] || break`,
    '    for entry in "$cache"/*@*@@@* "$cache"/@*/*@@@*; do',
    '      [ -d "$entry" ] || continue',
    '      [ -z "$(find "$entry" -type f -atime -"$days" -print -quit)" ] || continue',
    '      rm -rf "$entry" && entries=$((entries + 1))',
    '    done',
    '    rmdir "$cache"/@* 2>/dev/null',
    '  done',
    'fi',
  ]
  const sizeLines = [
    // One walk gives the total and each copy's share: every further walk of the tree takes minutes on a busy host. A
    // copy's `node_modules` hardlinks the cache, which stays; du counts a file once per call, so the cache first and then
    // the copies, newest first, gives each copy what its removal frees once the older ones are gone.
    `set -- ${root}/.cache`,
    `for run in $(ls -dt ${root}/*/[0-9]*.run 2>/dev/null); do set -- "$@" "\${run%.run}" "$run"; done`,
    // a copy whose `.run` is gone is never removed here, and still counts
    `for dir in ${root}/*/[0-9]*; do case "$dir" in *.run) ;; *) [ -d "$dir.run" ] || set -- "$@" "$dir" ;; esac; done`,
    `sizes=$(du -sk "$@" ${root}/*.git 2>/dev/null)`,
    ...(volumes ? volumeSizeLines(root) : []),
    `held=$(printf '%s\\n' "$sizes" | awk '{ sum += $1 } END { print sum + 0 }')`,
    ...forgetLines(volumes),
    // oldest first; the paths are `<root>/<project>/<n>.run`, without a space
    `for run in $(ls -dtr ${root}/*/[0-9]*.run 2>/dev/null); do`,
    `  [ "$held" -gt ${rootCapKib} ] || break`,
    '  spare "$run" || continue',
    '  drop "$run" || continue',
    '  forget "$run"',
    'done',
  ]
  const summary = `echo "trim: removed $copies idle slot copies and $entries bun cache entries, the step host holds $held KiB of ${rootCapKib} KiB${volumes ? ', $shared' : ''}"`
  return [
    'cd "$HOME" || exit 0',
    volumes ? GIVE_BACK_ON_EXIT : FLUSH_ON_EXIT,
    ...scratch,
    `[ -d ${root} ] || exit 0`,
    // before anything is removed: whether the disk is over its line decides what a running step stops
    // native steps run beside docker, on the host's own disk: their rules wait for neither
    UNREGISTER_FUNCTION,
    ...nativeCopyLines(native, copyDays),
    dfLine(volumes),
    'tight=0',
    `[ -z "$used" ] || [ "$used" -le ${diskPct} ] || tight=1`,
    // docker not answering reads as "a step may be running": fail closed
    `running=$(docker ps -q --filter label=${input.stepLabel}) || { echo "trim: docker did not answer, no slot copy or cache entry removed"; exit 0; }`,
    // a warm box with a run is a running step too: its install reads the cache and its checkout the bare repository
    BUSY_FUNCTION,
    `for box in $(docker ps --filter label=${BOX_LABEL} --format '{{.Label "${BOX_DIR_LABEL}"}}'); do`,
    '  ! busy "$box" running || running=$box',
    'done',
    `for lock in ${root}/*/box-*.lock; do [ ! -d "$lock" ] || ! busy "\${lock%.lock}" none || running=$lock; done`,
    'beside=0',
    ...(volumes
      ? [
          'if [ -n "$running" ]; then',
          '  [ "$tight" = 1 ] || { echo "trim: a step is running, no slot copy or cache entry removed"; exit 0; }',
          '  beside=1',
          '  echo "trim: a step is running, the bun cache and the bare repositories are left"',
          'fi',
        ]
      : [
          '[ -z "$running" ] || { beside=1; echo "trim: a step is running, copies go by age alone, the bun cache and the bare repositories are left"; }',
        ]),
    'copies=0; entries=0',
    // the copy of a `.run` directory: the worktree beside it, then the bare repository's record of it. The `.run` goes only
    // after its copy is gone: without it no later pass would find the copy
    'drop() {',
    '  proj=$(dirname "$1")',
    '  copy="$proj/$(basename "$1" .run)"',
    ...(volumes
      ? [
          // the volume first: one a container still holds keeps its copy
          `  for volume in $(docker volume ls -q --filter label=${STEP_COPY_LABEL}="\${copy#${root}/}"); do`,
          '    [ -z "$(docker ps -aq --filter volume="$volume")" ] || return 1',
          '    docker volume rm "$volume" >/dev/null 2>&1 || { echo "trim: volume $volume was not removed"; return 1; }',
          '  done',
        ]
      : []),
    '  rm -rf "$copy"',
    '  [ ! -e "$copy" ] || { echo "trim: $copy was not removed"; return 1; }',
    '  rm -rf "$1" && copies=$((copies + 1))',
    '  unregister "$proj.git" "$copy"',
    '  rmdir "$proj" 2>/dev/null',
    // `rmdir` fails while the project has another slot; the copy is gone all the same
    '  return 0',
    '}',
    // a copy the size rules may take: none a step is setting up, and with volumes never a project's last
    'spare() {',
    `  [ -z "$(find "$1" -maxdepth 0 -mmin -${SETUP_MINUTES})" ] || return 1`,
    ...(volumes ? ['  set -- "$(dirname "$1")"/[0-9]*.run', '  [ $# -gt 1 ]'] : []),
    '}',
    `age=${copyDays}`,
    `[ "$tight" = 0 ] || age=${Math.min(PRESSURE_IDLE_DAYS, copyDays)}`,
    `for run in ${root}/*/[0-9]*.run; do`,
    '  [ -d "$run" ] || continue',
    '  [ -z "$(find "$run" -maxdepth 0 -mtime -"$age")" ] || continue',
    '  drop "$run"',
    'done',
    ...(volumes
      ? ['if [ "$beside" = 0 ]; then', ...volumeCacheLines(cacheLoop, root), 'fi', ...orphanVolumeLines(root)]
      : [`cache=${root}/.cache/bun`, 'if [ "$beside" = 0 ]; then', ...cacheLoop, 'fi']),
    // the size rule's 15 minutes do not protect a long step's copy in a host folder: it waits for a quiet host
    ...(volumes ? sizeLines : ['if [ "$beside" = 0 ]; then', ...sizeLines, 'fi']),
    ...imageLines(root, {
      gb: input.buildCacheGb ?? BUILD_CACHE_GB,
      pressureGb: input.pressureBuildCacheGb ?? PRESSURE_BUILD_CACHE_GB,
      imagesCapGib: input.imagesCapGib ?? STEP_IMAGES_CAP_GIB,
    }),
    ...(volumes ? pressureLines({ root, diskPct }) : []),
    ...(volumes
      ? [`shared="\${volkib:+$volkib KiB of it in copy volumes}"; shared="\${shared:-its copy volumes not counted}"`]
      : []),
    ...(volumes
      ? [summary]
      : [
          'if [ "$beside" = 0 ]; then',
          summary,
          'else',
          '  echo "trim: removed $copies idle slot copies, what the step host holds is not read while a step runs"',
          'fi',
        ]),
    // last: the longest part, and nothing above depends on it. A running step reads the packs
    'if [ "$beside" = 0 ]; then',
    ...gcLines(root, native),
    ...(volumes ? [`touch ${root}/${TRIM_STAMP}`] : []),
    'fi',
  ].join('\n')
}
