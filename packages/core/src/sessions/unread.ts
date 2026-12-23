// A coding session of the person's that ended a turn is unread until they have it open (`session.read`) or write in it.
import type { SessionView } from "@waifucave/moss-protocol";
import type { DurableSessionHost } from "./durable-host";

/** Work goes on: a turn runs. */
const RUNS: ReadonlySet<SessionView["status"]> = new Set(["prompting"]);

export function markUnread(host: Pick<DurableSessionHost, "get" | "watch" | "keptHere" | "setOwn">): () => void {
  const ran = new Set<string>();
  // After every other watcher has heard the change it follows, so none hears the older view last.
  const mark = (id: string, unread: boolean): void => queueMicrotask(() => { if (host.get(id) !== undefined) host.setOwn(id, { unread }); });
  return host.watch((v) => {
    if (v.kind !== "coding" || (v.startedBy !== undefined && v.startedBy.kind !== "user")) return;
    if (RUNS.has(v.status)) {
      if (ran.has(v.id)) return;
      ran.add(v.id);
      if (v.unread === true) mark(v.id, false);
    } else if (ran.delete(v.id) && v.archived !== true && host.keptHere(v.id)) mark(v.id, true);
  });
}
