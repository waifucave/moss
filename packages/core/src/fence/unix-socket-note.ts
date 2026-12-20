// The note a command gets when the sandbox refused its Unix socket and it failed: which path, what the rule is, what to do.
// One wording for the fence's own runs (`fenced-process.ts`) and for the inner shim inside the agent runtime's sandbox.

export function unixSocketNoteText(refusals: readonly { op: "bind" | "connect" | "move"; path: string }[], roots: readonly string[]): string | null {
  if (refusals.length === 0) return null;
  const where = roots[0] ?? "its own folder";
  const lines = refusals.slice(0, 4).map((x) => `moss: this command's sandbox refused to ${x.op === "bind" ? "make the Unix socket" : x.op === "connect" ? "connect to the Unix socket" : "move or link the Unix socket"} ${x.path}: a command connects only to Unix sockets it made itself; this one was made by something else (a socket the person made inside this folder is refused too). A program can't reach another program's socket on this environment (an agent, docker, a display, a service, tmux) or put its own anywhere else. Its own sockets stay inside its own folders (${where}). Keep a program's own socket and profile in ${where} (a browser: --user-data-dir there), or ask the person to run this one outside the sandbox.`);
  return `${lines.join("\n")}\n`;
}
