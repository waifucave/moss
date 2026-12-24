// The pull requests an agent watches (`work/watches.ts`): what is told, once each, and what ends it.
import { expect, test } from "bun:test";
import type { SessionPullRequest, SessionWork } from "@waifucave/moss-protocol";
import type { DeliveredInput } from "../../contracts/session-host";
import { isWatched, PullWatches, type WatchedPr } from "../work/watches";

const URL = "https://github.com/acme/app/pull/7";
const pr = (more: Partial<SessionPullRequest> = {}): SessionPullRequest => ({ number: 7, repo: "acme/app", title: "Lamps", url: URL, state: "open", ...more });

function world(kept: WatchedPr[] = []) {
  const said: { text: string; deliveryId?: string }[] = [], box = { watched: kept as readonly WatchedPr[], away: false, archived: false, here: true, work: {} as SessionWork };
  let told: (c: { id: string; work: SessionWork }) => void = () => undefined;
  const watches = new PullWatches({
    host: {
      get: () => (box.archived ? { archived: true } : {}), keptHere: () => box.here, watchedPrs: () => box.watched, setWatchedPrs: (_id, w) => { box.watched = w; },
      deliver: async (_id, input: DeliveredInput) => { if (box.away) throw new Error("not now"); const i = input as Extract<DeliveredInput, { from: "task" }>; said.push({ text: i.text, ...(i.deliveryId === undefined ? {} : { deliveryId: i.deliveryId }) }); },
    },
    feed: { watch: (fn) => { told = fn; return () => { told = () => undefined; }; }, all: () => [{ id: "s", work: box.work }] },
  });
  const shows = async (more?: Partial<SessionPullRequest>) => { box.work = more === undefined ? {} : { prs: [pr(more)] }; told({ id: "s", work: box.work }); await Bun.sleep(1); return said.splice(0).map((m) => m.text); };
  return { watches, box, shows, said };
}

test("told once when the checks are over, again after they ran anew, and when it is merged, which ends it", async () => {
  const w = world();
  w.watches.watch("s", pr({ checks: "running" }));
  expect(await w.shows({ checks: "running" })).toEqual([]);
  expect(await w.shows({ checks: "failed", counts: { total: 9, done: 9, failed: 2 } })).toEqual([`Pull request acme/app#7 has failed checks (2 of 9): ${URL}`]);
  expect(await w.shows({ checks: "failed", added: 3 })).toEqual([]);
  expect(await w.shows()).toEqual([]);
  expect(await w.shows({ checks: "running" })).toEqual([]);
  expect(await w.shows({ checks: "passed" })).toEqual([`Pull request acme/app#7 has passed its checks: ${URL}`]);
  expect(await w.shows({ checks: "passed", state: "merged" })).toEqual([`Pull request acme/app#7 was merged: ${URL} You don't watch it any more.`]);
  expect(w.watches.of("s")).toEqual([]);
  expect(await w.shows({ state: "closed" })).toEqual([]);
});

test("what the agent was told when it began to watch isn't news; what it saw before a restart isn't either", async () => {
  const w = world();
  w.watches.watch("s", pr({ checks: "passed" }));
  expect(await w.shows({ checks: "passed" })).toEqual([]);
  expect(await world([...w.box.watched]).shows({ checks: "passed" })).toEqual([]);
  expect(await world([...w.box.watched]).shows({ checks: "failed" })).toHaveLength(1);
});

test("one that couldn't be told is told at the next change, by the same name; one in the archive or kept elsewhere is left alone; unwatched, nothing comes", async () => {
  const w = world();
  w.watches.watch("s", pr({ checks: "running" }));
  w.box.away = true;
  expect(await w.shows({ checks: "passed" })).toEqual([]);
  w.box.away = false;
  w.box.archived = true;
  expect(await w.shows({ checks: "passed" })).toEqual([]);
  w.box.archived = false; w.box.here = false;
  expect(await w.shows({ checks: "passed" })).toEqual([]);
  w.box.here = true;
  expect(await w.shows({ checks: "passed" })).toHaveLength(1);
  expect(w.box.watched).toEqual([{ url: URL, n: 1, told: "passed" }]);
  expect([w.watches.unwatch("s", URL), w.watches.unwatch("s", URL)]).toEqual([true, false]);
  expect(await w.shows({ state: "merged" })).toEqual([]);
  expect([{ url: URL, n: 1 }, { url: URL, n: 1, told: "merged" }, { url: 7, n: 1 }, null].map(isWatched)).toEqual([true, false, false, false]);
});
