// What both halves say when MOSS's files refuse a write.
/** A refusal said plainly; anything else keeps its own words. The engine marks a refusal that waits on the person's
 *  answer with `detail.needsAnswer` (and `detail.computer`); the text is never matched. When the detail names no
 *  computer it is named from the tree path (`home/<computer>/…`). */
export function writeFailure(err: unknown, path = ""): Error {
  const text = err instanceof Error ? err.message : String(err);
  const d = (err as { detail?: { needsAnswer?: unknown; computer?: unknown } } | null)?.detail;
  if (d?.needsAnswer === true) {
    const name = typeof d.computer === "string" && d.computer !== "" ? d.computer : /^(?:home|computers)\/([^/]+)\//.exec(path)?.[1];
    return new Error(`Saving to ${name ?? "that environment"} needs your OK first, and it can't be asked for here. Save it on this environment, or change the permission mode.`);
  }
  return err instanceof Error ? err : new Error(text);
}
