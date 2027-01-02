// What the real registry adds to lane B's contract: names unique ignoring case and never a Windows device name
// (S6 edit 10), and this computer's own entry kept on its own disk (§8.5: levels stay on each computer).
import { describe, expect, test } from "bun:test";
import { writeFileSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isContractError } from "../../src/contracts/common";
import { CoreComputerRegistry } from "../../src/computers/registry";
import { FileSelfStateStore, selfStatePath } from "../../src/computers/store";

const clock = { now: () => 1 };
const rejection = async (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e);

describe("the environment registry", () => {
  test("names are unique ignoring case, found in any case, and never one Windows keeps", async () => {
    const reg = new CoreComputerRegistry({ clock, self: { name: "Studio", device: "studio00000000000000" }, others: [{ name: "Laptop1", device: "laptop00000000000000" }] });
    expect(reg.get("laptop1")?.name).toBe("Laptop1");
    expect(isContractError(await rejection(reg.rename("Studio", "LAPTOP1")), "conflict")).toBe(true);
    expect(isContractError(await rejection(reg.rename("Studio", "con")), "invalid")).toBe(true);
    expect(isContractError((() => { try { reg.add({ name: "COM1", device: "x0000000000000000000" }); } catch (e) { return e; } })(), "invalid")).toBe(true);
    expect(isContractError((() => { try { reg.add({ name: "studio", device: "y0000000000000000000" }); } catch (e) { return e; } })(), "conflict")).toBe(true);
    await reg.rename("Studio", "studio"); // a computer may change its own name's case
    expect(reg.self().name).toBe("studio");
  });

  test("an unfamiliar saved level stays held and is preserved on rename", async () => {
    const path = selfStatePath(mkdtempSync(join(tmpdir(), "bot-held-")));
    const store = new FileSelfStateStore(path);
    store.save({});
    writeFileSync(path, JSON.stringify({ level: "future-level" }));
    const reg = new CoreComputerRegistry({ clock, self: { name: "Studio", device: "studio00000000000000" }, store });
    expect(reg.effectiveBotLevel()).toBe("read-only");
    await reg.rename("Studio", "Desk");
    expect(JSON.parse(readFileSync(path, "utf8")).level).toBe("future-level");
  });

  for (const original of ["read-only", "ask", "ask-risky", "accept-edits", "automatic"] as const) {
    test(`new coding sessions retain ${original} when the bot level changes`, async () => {
      const path = selfStatePath(mkdtempSync(join(tmpdir(), "coding-start-")));
      const store = new FileSelfStateStore(path);
      store.save({ level: original });
      const open = () => new CoreComputerRegistry({ clock, self: { name: "Studio", device: "studio00000000000000" }, store: new FileSelfStateStore(path) });
      const before = readFileSync(path, "utf8"), reg = open();
      expect(reg.codingStart()).toBe(original);
      expect(readFileSync(path, "utf8")).toBe(before);
      const bot = original === "automatic" ? "ask-risky" : "automatic";
      await reg.setLevel("Studio", bot, { via: "terminal" });
      const again = open();
      expect(again.codingStart()).toBe(original);
      again.setCodingStart("read-only");
      expect(() => again.setCodingStart("ask-risky")).toThrow("confirmation");
      again.setCodingStart("accept-edits", "confirmed");
      expect([open().codingStart(), open().self().level]).toEqual(["accept-edits", bot]);
    });
  }

  test("this environment's level and old names survive a restart, in the levels folder, owner-only", async () => {
    const home = mkdtempSync(join(tmpdir(), "lane-j-reg-"));
    const store = new FileSelfStateStore(selfStatePath(home));
    const a = new CoreComputerRegistry({ clock, self: { name: "Studio", device: "studio00000000000000" }, store });
    await a.setLevel("Studio", "read-only");
    await a.rename("Studio", "Studio-2");
    const b = new CoreComputerRegistry({ clock, self: { name: "Studio", device: "studio00000000000000" }, store });
    expect(b.self()).toMatchObject({ name: "Studio-2", level: "read-only", aliases: ["Studio"] });
    expect(JSON.parse(readFileSync(selfStatePath(home), "utf8"))).toEqual({ name: "Studio-2", level: "read-only", codingStart: "ask-risky", aliases: ["Studio"] });
    if (process.platform !== "win32") expect(statSync(selfStatePath(home)).mode & 0o077).toBe(0);
    // A raise still takes proof after a restart.
    expect(isContractError(await rejection(b.setLevel("Studio-2", "automatic")), "refused")).toBe(true);
  });
});
