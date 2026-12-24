// Row 71's reading of an engine log: which plugin-MCP line says a server's listing failed. A worker that went during a listing and was listed
// again is the engine's own retry working (a plugin removed, reloaded or switched off by another row while its listing ran); it fails the row unless
// that server lists again before the judged turn (`turnAt`, the log's length when that turn's request arrived; the whole log when there is no turn),
// as the person's bot would otherwise start that turn without its tools. A went line written after that turn is forgiven by a listing at any later point; with none at all it fails. A plugin the run removed or switched off before that turn (`ends`: its
// id and the engine log's length when the run asked; the engine writes no line of its own for it) has no server left to list, so its line is
// forgiven too: on a slow worker the host marks it stopped later than the engine's wait for it. A listing that couldn't be made always fails.
const FAILED = /\[plugins\] plugin MCP ([^:\n]*): (its tools couldn't be listed|its plugin's worker went|its program ended)[^\n]*/;

/** A plugin the run removed or switched off, and the engine log's length when it asked. */
export interface PluginEnd { id: string; at: number }

export function bundledFailure(log: string, turnAt?: number, ends: readonly PluginEnd[] = []): string | undefined {
  const lines = log.split("\n");
  const at: number[] = [];
  let pos = 0;
  for (const l of lines) { at.push(pos); pos += l.length + 1; }
  for (let i = 0; i < lines.length; i++) {
    const m = FAILED.exec(lines[i]!);
    if (m === null || /acceptance crash:/.test(m[0])) continue;
    if (m[2] !== "its tools couldn't be listed") {
      // A line written after the judged turn belongs to the events of later rows: it didn't touch that turn, so the server's listing again at any
      // later point in the log forgives it. One before the turn must list again before the turn.
      const afterTurn = turnAt !== undefined && at[i]! >= turnAt;
      const listedAfter = lines.some((l, j) => j > i && (afterTurn || turnAt === undefined || at[j]! < turnAt) && l.includes(`[plugins] plugin MCP ${m[1]}: listed `));
      if (listedAfter) continue;
      if (ends.some((e) => (m[1] === e.id || m[1]!.startsWith(`${e.id}/`)) && (turnAt === undefined || e.at < turnAt))) continue;
    }
    return m[0];
  }
  return undefined;
}
