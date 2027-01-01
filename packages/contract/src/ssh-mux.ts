/** macOS gives a unix socket 8 KiB to send (the system's unix stream send space). */
const MUX_BUFFER = 8192
/** More than ssh's request adds to the command (framing, TERM, LANG and LC_*) plus what the descriptors need. */
const MUX_ROOM = 1024

/**
 * An ssh remote command, kept off the lengths a shared connection cannot carry. The mux client writes the command to the
 * master and then passes its descriptors over the same socket: where the command ends just under a multiple of 8 KiB and
 * the master has not read it yet, macOS answers EMSGSIZE ("mm_send_fd: ... Message too long", "send fds failed"), ssh
 * exits 255 and the command never starts (seen at 8036 to 8085 bytes). Such a command is padded with spaces past it.
 */
export function offMuxEdge(command: string): string {
  const left = MUX_BUFFER - (new TextEncoder().encode(command).length % MUX_BUFFER)
  return left > MUX_ROOM ? command : command + ' '.repeat(left + 1)
}
