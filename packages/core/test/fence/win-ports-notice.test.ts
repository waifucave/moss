// What the engine says at start when Bash was set up before local ports (the marker has no `ports`): the exact sentence, once per
// start, gone once a setup that has the ports ran. Pure: the marker and the notice store are stood in for.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineNoticeStore } from "../../src/engine-notices/store";
import { applyPortsNotice, PORTS_NOTICE_KIND, PORTS_NOTICE_TEXT, portsNotice, windowsPortsNotice } from "../../src/fence/win-ports-notice";
import { formatInstallMarker, installMarkerPath, type InstallMarker } from "../../src/fence/win-sandbox";

const owner = "S-1-5-21-1-2-3-1000";
const old: InstallMarker = { version: 2, ownerSid: owner, members: [{ principal: "moss-sb-abcdef-1", principalSid: "S-1-5-21-1-2-3-1001", sublayer: "g" }] };
const current: InstallMarker = { ...old, ports: true };

describe("the start's notice about local ports", () => {
  test("an old-shape marker says the one plain sentence; a current one, none; no marker or another owner's, none", () => {
    expect(portsNotice(old, owner)).toEqual({ kind: "windows-local-ports", text: PORTS_NOTICE_TEXT });
    expect(PORTS_NOTICE_TEXT).toContain("`moss-core sandbox setup --force`");
    expect(PORTS_NOTICE_TEXT).toContain("local ports");
    expect(portsNotice(current, owner)).toBeNull();
    expect(portsNotice(null, owner)).toBeNull();
    expect(portsNotice(old, "S-1-5-21-9")).toBeNull();
    expect(portsNotice({ ...old, members: [] }, owner)).toBeNull();
  });

  test("it reaches the person's notices once per start, and a setup that has the ports takes it away", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-ports-notice-"));
    try {
      const store = new EngineNoticeStore({ home: dir, minIntervalMs: 0, log: () => {} });
      const logged: string[] = [];
      expect(applyPortsNotice(store, old, owner, (l) => logged.push(l))).toBe("told");
      expect(logged.join("\n")).toContain("moss-core sandbox setup --force");
      expect(store.list().notices.map((n) => [n.kind, n.text])).toEqual([[PORTS_NOTICE_KIND, PORTS_NOTICE_TEXT]]);
      // The same start again is the same notice, counted, not a second one.
      expect(applyPortsNotice(store, old, owner)).toBe("told");
      expect(store.list().notices).toHaveLength(1);
      expect(store.list().notices[0]!.count).toBe(2);
      // The ports are in: it goes.
      expect(applyPortsNotice(store, current, owner)).toBe("cleared");
      expect(store.list().notices).toHaveLength(0);
      expect(applyPortsNotice(store, current, owner)).toBe("none");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("the engine reads the owner's marker where setup writes it; an unreadable file is no marker", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-ports-notice-"));
    try {
      const store = new EngineNoticeStore({ home: dir, minIntervalMs: 0, log: () => {} });
      const programData = "C:\\ProgramData";
      const files = new Map([[installMarkerPath(programData, owner), formatInstallMarker(old)]]);
      const read = (p: string) => { const t = files.get(p); if (t === undefined) throw new Error("ENOENT"); return t; };
      expect(windowsPortsNotice({ programData, ownerSid: owner, sink: store, read })).toBe("told");
      files.set(installMarkerPath(programData, owner), formatInstallMarker(current));
      expect(windowsPortsNotice({ programData, ownerSid: owner, sink: store, read })).toBe("cleared");
      files.clear();
      expect(windowsPortsNotice({ programData, ownerSid: owner, sink: store, read })).toBe("none");
      expect(windowsPortsNotice({ programData: null, ownerSid: owner, sink: store, read })).toBe("none");
      expect(windowsPortsNotice({ programData, ownerSid: null, sink: store, read })).toBe("none");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
