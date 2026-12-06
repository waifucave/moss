// A run with credential grants is never run without the bus relay (lane MQ, mq-16): when the relay can't be started from this install the
// run is refused, loudly. `relayReachable` is the judgment: the engine's own file and (from source) the relay's file must be real files
// outside the MOSS home; a `/$bunfs` path (a compiled binary's source path, which can't be started) is not reachable. The compiled binary
// starts the relay as itself (`__linux-bus-relay`), so only its own executable is judged.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relayReachable } from "../../src/fence/fenced-process";
import { RELAY_ARG } from "../../src/fence/linux-fence-args";

describe("relayReachable", () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-relay-reach-"));
  const home = join(dir, "moss-home");
  const file = join(dir, "relay.ts");
  writeFileSync(file, "");
  test("a real relay file beside a real engine binary is reachable; the compiled form is the binary again", () => {
    expect(relayReachable([process.execPath, file], home)).toBe(true);
    expect(relayReachable([process.execPath, RELAY_ARG], home)).toBe(true);
  });
  test("a source path under /$bunfs (what a compiled binary has) is not", () => {
    expect(relayReachable([process.execPath, "/$bunfs/root/linux-bus-relay.ts"], home)).toBe(false);
  });
  test("a relay file inside the MOSS home is not (the command could rewrite it)", () => {
    const inHome = join(home, "relay.ts");
    expect(relayReachable([process.execPath, inHome], home)).toBe(false);
  });
  test("a missing relay file is not", () => {
    expect(relayReachable([process.execPath, join(dir, "nope.ts")], home)).toBe(false);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
});
