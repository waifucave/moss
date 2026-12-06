// The port this home's link process was on last time (`<home>/run/link-port`), read and written only by this engine. The
// link process asks for it again at the next start, so a paired computer that remembers this one's address finds it
// after a restart with no directory to ask (two computers on a LAN with no internet). A port that is taken, out of range
// or unreadable means any port, said in one line. A test's own `bind` (the acceptance run's pin) always wins.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function linkPortFile(home: string): string {
  return join(home, "run", "link-port");
}

/** A port from 1 to 65535, from at most a few bytes of decimal text; undefined for anything else. */
export function parseLinkPort(text: string): number | undefined {
  const t = text.trim();
  if (!/^\d{1,5}$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 1 && n <= 65535 ? n : undefined;
}

/** The port the last start was on: undefined when there is none, and `{ unreadable }` when the file holds no port. */
export function readLinkPort(home: string): { port?: number; unreadable?: true } {
  let text: string;
  try {
    // A port is at most five digits and a line end: anything longer is not one, and is not read at all.
    const file = linkPortFile(home);
    if (statSync(file).size > 16) return { unreadable: true };
    text = readFileSync(file, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? {} : { unreadable: true };
  }
  const port = parseLinkPort(text);
  return port === undefined ? { unreadable: true } : { port };
}

export function writeLinkPort(home: string, port: number): void {
  if (parseLinkPort(String(port)) === undefined) return;
  const file = linkPortFile(home);
  mkdirSync(join(home, "run"), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${port}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/** The port a link process is on, from its net report's direct addresses (`ip:port`, `[v6]:port`); undefined if none. */
export function boundLinkPort(direct: readonly string[]): number | undefined {
  for (const a of direct) {
    const port = parseLinkPort(a.slice(a.lastIndexOf(":") + 1));
    if (port !== undefined) return port;
  }
  return undefined;
}

/** What to say about the port at a start: nothing when it is the one asked for (or none was asked), else one line. */
export function linkPortLine(asked: { port?: number; unreadable?: true }, got: number | undefined): string | undefined {
  if (asked.unreadable) return `[links] this home's last link port couldn't be read; the link started on ${got === undefined ? "a new port" : `port ${got}`}`;
  if (asked.port === undefined || got === asked.port) return undefined;
  return `[links] port ${asked.port}, which this home's link had last time, is taken; the link started on ${got === undefined ? "another port" : `port ${got}`}`;
}
