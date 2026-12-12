import { describe, expect, test } from "bun:test";
import type { LoginStatus } from "@waifucave/moss-core";
import { autostartStatusOutput } from "../src/main";

// `autostart status`'s output, built from the login status it was given (no OS is asked): on a Linux with no user service manager it says when
// the engine starts; with a manager it says nothing of the kind.
const SENTENCE = "starts when you open MOSS; this system has no user service manager";
const base: LoginStatus = { state: "enabled", unitPath: "/home/u/.config/systemd/user/moss-core.service", registered: true, label: "com.waifucave.moss.core" };

describe("autostart status · no user service manager", () => {
  test("the text carries the sentence and the JSON carries the note", () => {
    const st = { ...base, note: SENTENCE };
    expect(autostartStatusOutput(st, { json: false, answering: false }).join("\n")).toContain(SENTENCE);
    const json = JSON.parse(autostartStatusOutput(st, { json: true, answering: false })[0]!) as Record<string, unknown>;
    expect(json.note).toBe(SENTENCE);
    expect(json).toMatchObject({ state: "enabled", registered: true, loginStart: true, running: false });
  });

  test("with a user service manager neither the text nor the JSON has a note", () => {
    const st = { ...base, unitState: "active" };
    expect(autostartStatusOutput(st, { json: false, answering: true }).join("\n")).not.toContain("starts when you open MOSS");
    const json = JSON.parse(autostartStatusOutput(st, { json: true, answering: true })[0]!) as Record<string, unknown>;
    expect("note" in json).toBe(false);
    expect(json).toMatchObject({ unitState: "active", unitActive: true, answering: true });
  });
});
