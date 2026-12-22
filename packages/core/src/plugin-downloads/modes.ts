// A placed file's mode, as its archive records it: the permission bits only, so a program in a download keeps its
// execute bits and nothing gets setuid, setgid or sticky; 0644 when the archive records none.
export function fileMode(recorded: number | undefined): number {
  return recorded === undefined || (recorded & 0o777) === 0 ? 0o644 : recorded & 0o777;
}
