// How a session's calls pick their computer, as recorded for it (`SessionMeta.shellMode`, `SessionView.shellMode`): recorded
// when the session is first made and only then; a session saved before the field stays by-folder after an update; a
// takeover on another computer keeps it; a value this version doesn't know still parses, is kept as it is, and reads as
// by-folder.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionView } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { shellModeOf } from "../../tree/route";
import { DurableSessionHost } from "../durable-host";
import { sessionMetaPath } from "../ids";

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});
const tempHome = () => {
  const h = mkdtempSync(join(tmpdir(), "moss-shell-mode-"));
  homes.push(h);
  return h;
};
const hostOn = (home: string, clock: FakeClock, computer = "Laptop") => new DurableSessionHost({ home, clock, computer, runsHere: () => true, mayStart: () => true });
const spec = { id: "b_alpha", kind: "bot" as const, bot: "alpha", computer: "Laptop" };
const metaOf = (home: string) => JSON.parse(readFileSync(sessionMetaPath(home, "alpha", "b_alpha"), "utf8")) as Record<string, unknown>;

describe("a session's recorded shell mode", () => {
  test("a session made with a mode records it in its meta and shows it in its view; the meta keeps its version", () => {
    const home = tempHome();
    const host = hostOn(home, new FakeClock());
    const view = host.open({ ...spec, shellMode: "attached" }, new FakeSessionDriver({ canFold: true }));
    expect(view.shellMode).toBe("attached");
    expect(host.get("b_alpha")?.shellMode).toBe("attached");
    expect(metaOf(home)).toMatchObject({ meta: 1, shellMode: "attached" });
    expect(SessionView.safeParse(view).success).toBe(true);
  });

  test("a session saved before the field stays by-folder after an update, whatever the new default is: a later open never records one", () => {
    const home = tempHome();
    const clock = new FakeClock();
    hostOn(home, clock).open(spec, new FakeSessionDriver({ canFold: true }));
    expect("shellMode" in metaOf(home)).toBe(false);
    // The update: a new host over the same home opens the same session, and the starter now offers `attached`.
    const after = hostOn(home, clock);
    const view = after.open({ ...spec, shellMode: "attached" }, new FakeSessionDriver({ canFold: true }));
    expect(view.shellMode).toBeUndefined();
    expect(after.get("b_alpha")?.shellMode).toBeUndefined();
    expect("shellMode" in metaOf(home)).toBe(false);
    expect(shellModeOf(view.shellMode)).toBe("by-folder");
  });

  test("a takeover keeps the recorded mode: the copy on the other environment carries it, in its view and in its meta", async () => {
    const clock = new FakeClock();
    const laptopHome = tempHome();
    const studioHome = tempHome();
    const laptop = hostOn(laptopHome, clock, "Laptop");
    laptop.open({ ...spec, shellMode: "attached" }, new FakeSessionDriver({ canFold: true }));
    await laptop.sendUser("b_alpha", { text: "one", device: "laptop", sentAt: 1, clientMessageId: "m-1" });
    await flush();
    const studio = new DurableSessionHost({ home: studioHome, clock, computer: "Studio", runsHere: () => false, mayStart: () => false });
    studio.ingest(laptop.get("b_alpha")!, laptop.history("b_alpha"), { from: "laptop-device", late: false });
    expect(studio.get("b_alpha")?.shellMode).toBe("attached");
    expect(metaOf(studioHome)).toMatchObject({ shellMode: "attached" });
    // The lease moves: Studio opens it with its own starter's offer, which a session already made ignores.
    studio.update("b_alpha", { computer: "Studio" });
    const view = studio.open({ ...spec, computer: "Studio", shellMode: "by-folder" }, new FakeSessionDriver({ canFold: true }));
    expect(view.shellMode).toBe("attached");
    expect(metaOf(studioHome)).toMatchObject({ shellMode: "attached" });
  });

  test("a value this version doesn't know still parses, is kept when the meta is saved again, and reads as by-folder", async () => {
    const clock = new FakeClock();
    const laptopHome = tempHome();
    const laptop = hostOn(laptopHome, clock, "Laptop");
    laptop.open({ ...spec, shellMode: "any-command" }, new FakeSessionDriver({ canFold: true }));
    const view = laptop.get("b_alpha")!;
    expect(view.shellMode).toBe("any-command");
    // The view still parses: a view that failed to parse would drop the session from the other computer's list.
    expect(SessionView.safeParse(view).success).toBe(true);
    expect(shellModeOf(view.shellMode)).toBe("by-folder");
    // It reaches another computer, and its meta saved again (a title change) keeps the value.
    const studioHome = tempHome();
    const studio = new DurableSessionHost({ home: studioHome, clock, computer: "Studio", runsHere: () => false, mayStart: () => false });
    studio.ingest(view, laptop.history("b_alpha"), { from: "laptop-device", late: false });
    expect(studio.get("b_alpha")?.shellMode).toBe("any-command");
    studio.update("b_alpha", { title: "A new title" });
    expect(metaOf(studioHome)).toMatchObject({ shellMode: "any-command", title: "A new title" });
    // A restart reads it back as it was written.
    const again = new DurableSessionHost({ home: studioHome, clock, computer: "Studio", runsHere: () => false, mayStart: () => false });
    expect(again.get("b_alpha")?.shellMode).toBe("any-command");
  });

  test("the attached environment is recorded as a device: made with the session, moved by update, kept across a restart and a takeover, an unknown id parses and is kept", async () => {
    const clock = new FakeClock();
    const laptopHome = tempHome();
    const laptop = hostOn(laptopHome, clock, "Laptop");
    const view = laptop.open({ ...spec, shellMode: "attached", attachedComputer: "dev_beta" }, new FakeSessionDriver({ canFold: true }));
    expect(view.attachedComputer).toBe("dev_beta");
    expect(metaOf(laptopHome)).toMatchObject({ meta: 1, shellMode: "attached", attachedComputer: "dev_beta" });
    // A later open of the same session (a restart) never changes it; an attach does.
    const restarted = hostOn(laptopHome, clock, "Laptop");
    expect(restarted.open({ ...spec, shellMode: "attached", attachedComputer: "dev_gamma" }, new FakeSessionDriver({ canFold: true })).attachedComputer).toBe("dev_beta");
    expect(restarted.update("b_alpha", { attachedComputer: "dev_gamma" }).attachedComputer).toBe("dev_gamma");
    expect(metaOf(laptopHome)).toMatchObject({ attachedComputer: "dev_gamma" });
    expect(hostOn(laptopHome, clock, "Laptop").get("b_alpha")?.attachedComputer).toBe("dev_gamma");
    // A takeover: the copy carries it, and a later attach on the computer that runs it reaches the copy.
    await restarted.sendUser("b_alpha", { text: "one", device: "laptop", sentAt: 1, clientMessageId: "m-1" });
    await flush();
    const studioHome = tempHome();
    const studio = new DurableSessionHost({ home: studioHome, clock, computer: "Studio", runsHere: () => false, mayStart: () => false });
    studio.ingest(restarted.get("b_alpha")!, restarted.history("b_alpha"), { from: "laptop-device", late: false });
    expect(studio.get("b_alpha")?.attachedComputer).toBe("dev_gamma");
    expect(metaOf(studioHome)).toMatchObject({ attachedComputer: "dev_gamma" });
    restarted.update("b_alpha", { attachedComputer: "dev_beta" });
    studio.ingest(restarted.get("b_alpha")!, restarted.history("b_alpha"), { from: "laptop-device", late: false });
    expect(studio.get("b_alpha")?.attachedComputer).toBe("dev_beta");
    // An id nothing here has still parses and is kept when the meta is saved again.
    expect(SessionView.safeParse(studio.get("b_alpha")).success).toBe(true);
    studio.update("b_alpha", { title: "kept" });
    expect(metaOf(studioHome)).toMatchObject({ attachedComputer: "dev_beta", title: "kept" });
  });

  test("a session saved before the field has no attached environment after an update, and a bad value in a meta is read without it", () => {
    const home = tempHome();
    const clock = new FakeClock();
    hostOn(home, clock).open(spec, new FakeSessionDriver({ canFold: true }));
    const after = hostOn(home, clock);
    expect(after.open({ ...spec, attachedComputer: "dev_beta" }, new FakeSessionDriver({ canFold: true })).attachedComputer).toBeUndefined();
    writeFileSync(sessionMetaPath(home, "alpha", "b_alpha"), JSON.stringify({ ...metaOf(home), attachedComputer: 7 }));
    expect(hostOn(home, clock).get("b_alpha")?.attachedComputer).toBeUndefined();
  });

  test("a meta that was edited to hold something else than a short string is read without it", () => {
    const home = tempHome();
    const clock = new FakeClock();
    hostOn(home, clock).open({ ...spec, shellMode: "attached" }, new FakeSessionDriver({ canFold: true }));
    const meta = metaOf(home);
    writeFileSync(sessionMetaPath(home, "alpha", "b_alpha"), JSON.stringify({ ...meta, shellMode: { not: "a string" } }));
    const after = hostOn(home, clock);
    expect(after.get("b_alpha")?.shellMode).toBeUndefined();
    expect(SessionView.safeParse(after.get("b_alpha")).success).toBe(true);
  });
});
