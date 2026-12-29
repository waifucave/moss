import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { waitFor } from "../../agents/tests/world";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { observeNamedSteps } from "../../loop-watch";
import { DurableSessionHost } from "../durable-host";

const base = { kind: "coding" as const, computer: "Studio", backend: "fake", project: { id: "lead", name: "Store" } };
const member = (id: string) => ({ ...base, id, startedBy: { kind: "session" as const, session: "lead" } });

test("simultaneous project reports stay durable without holding the loop for five seconds", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-burst-"));
  const host = new DurableSessionHost({ home, clock: new FakeClock() });
  const lead = new FakeSessionDriver({ canFold: false });
  const workers = Array.from({ length: 24 }, () => new FakeSessionDriver({ canFold: false }));
  try {
    host.open({ ...base, id: "lead" }, lead);
    for (const [i, d] of workers.entries()) {
      host.open(member("m" + i), d);
      await host.deliver("m" + i, { from: "session", session: "lead", text: "Check " + i });
    }
    await flush();
    const seen: string[] = [];
    const off = host.subscribe("lead", (r) => {
      if (r.type === "input" && r.input.from === "task-notification") seen.push(r.input.agent);
    });
    let flushes = 0, commits = 0, ticks = 0;
    const unwatch = observeNamedSteps((name) => { if (name === "file flush to disk") flushes++; if (name === "project: finish turn and deliver report") commits++; });
    const start = performance.now();
    let last = start, peak = 0;
    try {
      for (const [i, d] of workers.entries()) d.end({ text: "Report " + i });
      do {
        await new Promise<void>((done) => setTimeout(done, 0));
        ticks++;
        const now = performance.now();
        peak = Math.max(peak, now - last);
        last = now;
      } while (seen.length < workers.length && last - start < 15_000);
    } finally { unwatch(); off(); }
    console.log(`[projects] ${seen.length} simultaneous reports, ${flushes} disk flushes, ${Math.round(last - start)} ms total, longest loop gap ${Math.round(peak)} ms`);
    expect(peak).toBeLessThan(5_000);
    expect(ticks).toBeGreaterThan(1);
    expect(commits).toBe(workers.length);
    expect(seen.sort()).toEqual(workers.map((_, i) => "m" + i).sort());
    for (const [i] of workers.entries()) expect(host.projectReport("lead", "m" + i)?.text).toBe("Report " + i);
  } finally { await host.close(); rmSync(home, { recursive: true, force: true }); }
}, 30_000);

test("a report names the files shown since the one before, each with the library's id", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-files-")), host = new DurableSessionHost({ home, clock: new FakeClock() });
  const d = new FakeSessionDriver({ canFold: false }), id = (c: string) => `file_${c.repeat(32)}`;
  const show = (...names: string[]) => host.recordReplyFiles("m1", names.map((c, i) => ({ n: i + 1, name: `${c}.pdf`, kind: "file" as const, state: "ok" as const, file: id(c) })));
  try {
    host.open({ ...base, id: "lead" }, new FakeSessionDriver({ canFold: false }));
    host.open(member("m1"), d);
    await host.deliver("m1", { from: "session", session: "lead", text: "Write it" });
    await flush();
    await show("a", "b");
    d.end({ text: `Done, a.pdf is ${id("a")}.` });
    await waitFor(() => host.projectReport("lead", "m1") !== undefined, "the report");
    expect(host.projectReport("lead", "m1")?.text).toBe(`Done, a.pdf is ${id("a")}.\n\nFiles it showed: b.pdf (${id("b")})`);
    await host.deliver("m1", { from: "session", session: "lead", text: "And one more" });
    await flush();
    await show("c");
    d.end({ text: "There." });
    await waitFor(() => host.projectReport("lead", "m1")?.text.startsWith("There.") === true, "the next one");
    expect(host.projectReport("lead", "m1")?.text).toBe(`There.\n\nFiles it showed: c.pdf (${id("c")})`);
  } finally { await host.close(); rmSync(home, { recursive: true, force: true }); }
});

test("a report waits while the lead is archived and arrives once when restored", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-archive-"));
  const host = new DurableSessionHost({ home, clock: new FakeClock() });
  try {
    const d = new FakeSessionDriver();
    host.open({ ...base, id: "lead" }, new FakeSessionDriver());
    host.open(member("api"), d);
    await host.deliver("api", { from: "session", session: "lead", text: "Check" });
    host.organize("lead", { archived: true });
    d.end({ text: "Catalog ready." });
    await host.settled("api");
    await flush();
    const reports = () => host.history("lead").filter((r) => r.type === "input" && r.input.from === "task-notification");
    expect(reports()).toHaveLength(0);
    await expect(host.deliver("lead", { from: "session", session: "api", text: "Hello" })).rejects.toThrow(/archived/);
    host.organize("lead", { archived: false });
    await flush();
    expect(host.projectReport("lead", "api")?.text).toBe("Catalog ready.");
    host.organize("lead", { archived: true });
    host.organize("lead", { archived: false });
    await flush();
    expect(reports()).toHaveLength(1);
  } finally { await host.close(); rmSync(home, { recursive: true, force: true }); }
});

test("notices and command completions wait through archive and restart, with no duplicate delivery", async () => {
  const home = mkdtempSync(join(tmpdir(), "archive-tasks-")), clock = new FakeClock();
  let host = new DurableSessionHost({ home, clock });
  try {
    const meta = { ...base, id: "lead" };
    host.open(meta, new FakeSessionDriver());
    host.organize("lead", { archived: true });
    const answer = { from: "task" as const, task: "build", status: "completed" as const, text: "Ready", deliveryId: "build-done" };
    await host.deliver("lead", answer);
    await host.deliver("lead", answer);
    await host.deliver("lead", { from: "notice", label: "Connection", text: "Connected" });
    await host.close();
    host = new DurableSessionHost({ home, clock });
    host.open(meta, new FakeSessionDriver());
    await flush();
    const heard = () => host.history("lead").flatMap((r) => r.type === "input" ? [r.input.from] : []);
    expect(heard()).toEqual([]);
    host.organize("lead", { archived: false });
    await flush();
    expect(heard()).toEqual(["task", "notice"]);
    await host.deliver("lead", answer);
    expect(heard()).toEqual(["task", "notice"]);
  } finally { await host.close(); rmSync(home, { recursive: true, force: true }); }
});

test("restoring from another environment releases the waiting command once", async () => {
  const home = mkdtempSync(join(tmpdir(), "archive-elsewhere-")), clock = new FakeClock();
  const host = new DurableSessionHost({ home, clock, computer: "Studio" });
  try {
    host.open({ ...base, id: "lead" }, new FakeSessionDriver());
    host.keepHere("lead", "start");
    host.organize("lead", { archived: true });
    await host.deliver("lead", { from: "task", task: "check", status: "completed", text: "Done" });
    const restore = { id: "lead", archived: false, at: { archived: clock.now() + 1 } };
    host.hearTold(restore, "Laptop");
    host.hearTold(restore, "Laptop");
    await flush();
    expect(host.history("lead").filter((r) => r.type === "input" && r.input.from === "task")).toHaveLength(1);
  } finally { await host.close(); rmSync(home, { recursive: true, force: true }); }
});

test("a stopped lead keeps a member working and receives its report once after a restart and an explicit resume", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-resume-"));
  const clock = new FakeClock();
  let host = new DurableSessionHost({ home, clock });
  try {
    const d = new FakeSessionDriver();
    host.open({ ...base, id: "lead" }, new FakeSessionDriver());
    host.open(member("api"), d);
    await host.deliver("api", { from: "session", session: "lead", text: "Check" });
    await host.stop("lead", "stopped");
    expect(d.running).toBe(true);
    d.end({ text: "Catalog ready." });
    await flush();
    expect(host.get("lead")?.status).toBe("stopped");
    expect(host.get("api")?.status).toBe("idle");
    await host.close();
    host = new DurableSessionHost({ home, clock });
    const lead = new FakeSessionDriver({ canFold: false });
    host.setResumer(async (view) => { host.reopenStopped(view.id, lead); return true; });
    await host.sendUser("lead", { device: "studio", clientMessageId: "resume", text: "Continue", sentAt: clock.now() });
    await flush();
    expect(host.projectReport("lead", "api")?.text).toBe("Catalog ready.");
    expect(host.history("lead").filter((r) => r.type === "input" && r.input.from === "task-notification")).toHaveLength(1);
    expect(lead.turns[0]?.input).toMatchObject({ from: "task-notification", text: "Catalog ready." });
    await host.close();
    host = new DurableSessionHost({ home, clock });
    expect(host.projectReport("lead", "api")?.text).toBe("Catalog ready.");
    expect(host.history("lead").filter((r) => r.type === "input" && r.input.from === "task-notification")).toHaveLength(1);
  } finally { await host.close(); rmSync(home, { recursive: true, force: true }); }
});

test("finishing an idle project keeps working members and their conversations, without further reports", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-end-"));
  const clock = new FakeClock();
  let host = new DurableSessionHost({ home, clock });
  try {
    const d = new FakeSessionDriver();
    host.open({ ...base, id: "lead" }, new FakeSessionDriver());
    host.open(member("api"), d);
    await host.deliver("api", { from: "session", session: "lead", text: "Check" });
    await host.finishProject("lead");
    expect(d.running).toBe(true);
    d.end({ text: "Done." });
    await flush();
    expect(host.get("api")?.project).toBeUndefined();
    expect(host.get("lead")?.status).toBe("stopped");
    await host.close();
    host = new DurableSessionHost({ home, clock });
    for (const id of ["api", "lead"]) {
      expect(host.get(id)?.kind).toBe("coding");
      expect(host.get(id)?.project).toBeUndefined();
    }
    expect(host.history("api").some((r) => r.type === "turn_ended" && r.end.text === "Done.")).toBe(true);
    expect(host.projectReport("lead", "api")).toBeUndefined();
  } finally { await host.close(); rmSync(home, { recursive: true, force: true }); }
});

test("the lead hears approval, failure and stop while only the member owns its card", async () => {
  const home = mkdtempSync(join(tmpdir(), "project-card-"));
  const clock = new FakeClock();
  const approvals = new FakeApprovalBroker({ clock });
  const host = new DurableSessionHost({ home, clock, approvals });
  const lead = new FakeSessionDriver({ canFold: false });
  const d = new FakeSessionDriver();
  try {
    host.open({ ...base, id: "lead" }, lead);
    host.open({ ...member("api"), title: "Catalog" }, d);
    await host.deliver("api", { from: "session", session: "lead", text: "Check" });
    await flush();
    const card = approvals.request({ kind: "tool", session: "api", origin: "agent", computers: ["Studio"], effect: "delete", fields: {} });
    await flush();
    expect(host.get("api")?.needsYou?.cards).toBe(1);
    expect(host.get("lead")?.needsYou?.cards).toBe(0);
    expect(lead.turns[0]?.input).toMatchObject({ from: "notice", label: "Approval needed", text: expect.stringContaining("Catalog (api)") });
    expect(approvals.pending().map((c) => c.session)).toEqual(["api"]);
    lead.end({ text: "Catalog needs your approval." });
    d.end({ reason: "failed", failure: "crashed", text: "The agent exited." });
    await card;
    await waitFor(() => lead.turns.length === 2, "the failed report");
    expect(host.get("api")).toMatchObject({ status: "idle", failure: "crashed", needsYou: { cards: 0 } });
    expect(lead.turns[1]?.input).toMatchObject({ from: "task-notification", agent: "api", stopReason: "crashed", text: "The agent exited." });
    lead.end({ text: "Catalog crashed." });
    await host.stop("api");
    await waitFor(() => lead.turns.length === 3, "the stopped report");
    expect(lead.turns[2]?.input).toMatchObject({ from: "task-notification", agent: "api", stopReason: "stopped" });
    expect(host.get("api")?.status).toBe("stopped");
  } finally { await host.close(); rmSync(home, { recursive: true, force: true }); }
});
