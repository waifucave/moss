// How long the app's window takes to come back once it is opened again: until the shell is drawn and until its start page has left, and
// the longest its main process kept a question waiting from then to the end of the row (a person feels that as a frozen app), beside the
// longest this process itself was held, so the two are never taken for one another.
export function reopening(o: { gone: () => Promise<boolean>; ask: () => Promise<unknown> }) {
  const began = Date.now();
  let late = 0, last = began, shellAt = 0, goneAt = 0, slowest = 0, slowestAt = 0, asked: number | undefined;
  const slow = (now: number) => { if (asked !== undefined && now - asked > slowest) { slowest = now - asked; slowestAt = asked; } };
  const timer = setInterval(() => {
    const now = Date.now();
    late = Math.max(late, now - last - 100);
    last = now;
    slow(now);
    if (asked !== undefined) return;
    asked = now;
    void o.ask().catch(() => undefined).then(() => { slow(Date.now()); asked = undefined; });
  }, 100);
  timer.unref?.();
  const s = (ms: number) => (ms / 1000).toFixed(1);
  return {
    shell() { shellAt = Date.now(); },
    async gone(): Promise<true | undefined> {
      if (!(await o.gone())) return undefined;
      goneAt = Date.now();
      return true;
    },
    end(): string {
      clearInterval(timer);
      return `reopening: the shell drawn after ${s(shellAt - began)} s, the start page gone after ${s(goneAt - began)} s; the app's main process kept a question waiting ${s(slowest)} s at most (asked ${s(slowestAt - began)} s after the opening), this process was held ${s(late)} s at most`;
    },
  };
}
