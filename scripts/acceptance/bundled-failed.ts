// Row 71's reading of an engine log: which plugin-MCP line says a server's listing failed. A worker that went during a listing and was listed
// again is the engine's own retry working (a plugin removed, reloaded or switched off by another row while its listing ran); it fails the row unless
// that server lists again before the judged turn (`turnAt`, the log's length when that turn's request arrived; the whole log when there is no turn),
// as the person's bot would otherwise start that turn without its tools. A listing that couldn't be made always fails.
const FAILED = /\[plugins\] plugin MCP ([^:\n]*): (its tools couldn't be listed|its plugin's worker went)[^\n]*/;

export function bundledFailure(log: string, turnAt?: number): string | undefined {
  const lines = log.split("\n");
  const at: number[] = [];
  let pos = 0;
  for (const l of lines) { at.push(pos); pos += l.length + 1; }
  for (let i = 0; i < lines.length; i++) {
    const m = FAILED.exec(lines[i]!);
    if (m === null || /acceptance crash:/.test(m[0])) continue;
    if (m[2] === "its plugin's worker went") {
      const listedAfter = lines.some((l, j) => j > i && (turnAt === undefined || at[j]! < turnAt) && l.includes(`[plugins] plugin MCP ${m[1]}: listed `));
      if (listedAfter) continue;
    }
    return m[0];
  }
  return undefined;
}
