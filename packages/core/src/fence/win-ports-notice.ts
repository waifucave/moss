// What the engine says at start about the Windows sandbox's local ports. A setup from before them left the pool's filters closed
// (no marker field `ports`): commands still run, with no loopback at all, and a bot that starts a dev server and reaches it from
// its next command can't. The person is told once per start, in plain words, with the one command that changes it; a setup that
// has the ports takes the notice away. Read from the install marker (world-readable, written elevated by setup): the filters
// themselves can't be listed by a standard user.
import { readFileSync } from "node:fs";
import { installMarkerPath, parseInstallMarker, type InstallMarker } from "./win-sandbox";

/** The notice's kind: a condition that holds until the person sets Bash up again (engine-notices/store.ts STANDING_KINDS). */
export const PORTS_NOTICE_KIND = "windows-local-ports";

export const PORTS_NOTICE_TEXT =
  "Bash on this environment was set up before local ports, so a bot's command can't reach a program on this environment yet (a dev server it started, a database). " +
  "Open MOSS's Settings and press the setup button under Bash for bots to turn them on; Windows asks for your permission once.";

/** The notice for this marker, or none: a marker that is there, is this owner's and has no `ports` is the old shape; no marker
 *  means Bash isn't set up at all, which every command already says. */
export function portsNotice(marker: InstallMarker | null, ownerSid: string): { kind: string; text: string } | null {
  if (marker === null || marker.ownerSid !== ownerSid || marker.members.length === 0) return null;
  return marker.ports === true ? null : { kind: PORTS_NOTICE_KIND, text: PORTS_NOTICE_TEXT };
}

/** The store's door this needs (`EngineNoticeStore`). */
export interface PortsNoticeSink {
  add(n: { kind: string; text: string }): unknown;
  list(): { notices: readonly { id: string; kind: string }[] };
  dismiss(id?: string): number;
}

/** Say it, or take it away when the marker has the ports. Returns what it did. */
export function applyPortsNotice(sink: PortsNoticeSink, marker: InstallMarker | null, ownerSid: string, log: (line: string) => void = () => {}): "told" | "cleared" | "none" {
  const n = portsNotice(marker, ownerSid);
  if (n !== null) {
    log(`[sandbox] ${n.text}`);
    sink.add(n);
    return "told";
  }
  let cleared = false;
  for (const old of sink.list().notices) if (old.kind === PORTS_NOTICE_KIND) { sink.dismiss(old.id); cleared = true; }
  return cleared ? "cleared" : "none";
}

/** At the engine's start on Windows: the owner's marker, read where setup writes it. A missing or unreadable file is no marker. */
export function windowsPortsNotice(o: { programData: string | null; ownerSid: string | null; sink: PortsNoticeSink; log?: (line: string) => void; read?: (path: string) => string }): "told" | "cleared" | "none" {
  if (o.programData === null || o.ownerSid === null) return "none";
  let text: string | null = null;
  try { text = (o.read ?? ((p) => readFileSync(p, "utf8")))(installMarkerPath(o.programData, o.ownerSid)); } catch { /* no marker */ }
  return applyPortsNotice(o.sink, parseInstallMarker(text), o.ownerSid, o.log);
}
