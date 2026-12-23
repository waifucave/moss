import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { newSessionPress } from "../src/main/shortcuts";
import { SystemKey, systemKey, takenOnMac } from "../src/main/system-key";

test("the key for a new session is the person's letter with the three modifiers of their system, or none", () => {
  expect([systemKey(undefined, "darwin"), systemKey("J", "win32"), systemKey("off", "linux")]).toEqual(["Command+Option+Shift+N", "Control+Alt+Shift+J", undefined]);
});

test("a changed key takes the new one and gives the old one back; one held by another program is not given back", () => {
  const seen: string[] = [], said: boolean[] = [];
  const key = new SystemKey({ register: (k) => { seen.push(`+${k}`); return k !== "taken"; }, unregister: (k) => seen.push(`-${k}`), press: () => undefined, taken: (t) => said.push(t) });
  key.set("a"); key.set("a"); key.set("b"); key.set("taken"); key.set(undefined); key.set("c"); key.close();
  expect(seen).toEqual(["+a", "-a", "+b", "-b", "+taken", "+c", "-c"]);
  // Said once at each change: held, then another program's, then none wanted.
  expect(said).toEqual([false, true, false]);
});

test("in the window, Cmd+N (Ctrl+N elsewhere) begins a new session", () => {
  const press = (o: object) => ({ type: "keyDown", key: "n", control: false, meta: false, alt: false, shift: false, ...o });
  expect([newSessionPress(press({ meta: true }), "darwin"), newSessionPress(press({ control: true }), "darwin"), newSessionPress(press({ control: true }), "linux"), newSessionPress(press({ meta: true, shift: true }), "darwin"), newSessionPress(press({}), "darwin")]).toEqual([true, false, true, false, false]);
});

// The Mac's own word, on GitHub's Macs only: it asks the system for a key, which no test does on a person's Mac.
test.if(process.platform === "darwin" && process.env.GITHUB_ACTIONS === "true")("on a Mac a key another program has is known as taken, and free again when that program ends", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-key-"));
  try {
    const built = join(dir, "screen.node"), other = join(dir, "other.mm"), program = join(dir, "other");
    const clang = (...args: string[]) => { const r = spawnSync("xcrun", ["clang++", "-x", "objective-c++", "-std=c++17", "-fobjc-arc", ...args], { encoding: "utf8" }); expect(r.status, r.stderr).toBe(0); };
    clang("-O2", "-arch", "arm64", "-mmacosx-version-min=14.0", "-shared", "-undefined", "dynamic_lookup", "-framework", "AppKit", "-o", built, join(import.meta.dir, "..", "..", "..", "native", "input", "macos", "screen.mm"));
    // Another program that asks for the key the plain way, as Electron does, says so and waits.
    writeFileSync(other, `#import <Carbon/Carbon.h>
int main() { EventHotKeyRef r; EventHotKeyID i = {1, 1}; OSStatus s = RegisterEventHotKey(kVK_ANSI_J, cmdKey | optionKey | shiftKey, i, GetApplicationEventTarget(), 0, &r); printf("%d\\n", (int)s); fflush(stdout); getchar(); return 0; }
`);
    clang("-framework", "Carbon", "-o", program, other);
    const taken = takenOnMac(built)!;
    const key = "Command+Option+Shift+J";
    expect(taken(key)).toBe(false);
    const child = spawn(program, { stdio: ["pipe", "pipe", "inherit"] });
    expect(String(await new Promise((r) => child.stdout.once("data", r))).trim()).toBe("0");
    expect([taken(key), taken("Command+Option+Shift+K")]).toEqual([true, false]);
    const ended = new Promise((r) => child.once("exit", r));
    child.stdin.end("\n");
    await ended;
    expect(taken(key)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
