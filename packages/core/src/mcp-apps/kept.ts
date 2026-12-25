// The pages a session showed (MCP Apps), kept so that they show again after MOSS starts again: `<home>/pages/<session>/<call>.json`, one small file
// each, on this environment alone. It holds what the page was drawn from (the call's input and its whole result), what the page saved for itself
// (`ui/set-view-state`) and what it last told the agent. Never the page: that is read from its server again, and the tool is never called again.
//
// * Written when a page is first shown. A page that has no file (or one that can't be read) is built from the session's log, whose result is its
//   text alone; one that can't be shows as text.
// * The files stay where they are when the session moves, are in no sync, and go with the session (`deletion/session-files.ts`).
// * Nothing is kept of a private chat, of a page that is too big, or of a call that holds a value its connector was given as a secret.
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { queuedText, queueFileWrite } from "../file-writes";
import { sessionFileStem } from "../sessions/ids";
import { McpAppRefusal } from "./resource";

export const KEPT_PAGES_MAX = 64;
/** One file, in UTF-16 units: a result a page may take, with its input and state. */
export const KEPT_PAGE_MAX = 1_300_000;
/** A shorter value is too likely to be in a page by chance. */
const SECRET_MIN = 4;

const KeptPage = z.object({
  v: z.literal(1),
  plugin: z.string(), server: z.string(), tool: z.string(), resourceUri: z.string(),
  /** The environment the connector ran on, when it wasn't this one. */
  at: z.string().optional(),
  input: z.record(z.string(), z.unknown()),
  result: z.object({ content: z.array(z.unknown()), isError: z.boolean().optional(), structuredContent: z.unknown().optional(), _meta: z.unknown().optional() }),
  state: z.record(z.string(), z.unknown()).nullable(),
  context: z.object({ text: z.string(), told: z.boolean() }).optional(),
});
export type KeptPage = z.infer<typeof KeptPage>;

/** The folder of a session's kept pages. */
export const pagesDir = (home: string, session: string): string => join(home, "pages", sessionFileStem(session));

/** A secret as it could be found again: the value, and the long ones in one that holds several (a sign-in's tokens). */
export function secretParts(value: string): string[] {
  const out = [value];
  const walk = (v: unknown): void => { if (typeof v === "string") { if (v.length >= 16) out.push(v); } else if (typeof v === "object" && v !== null) for (const x of Object.values(v)) walk(x); };
  try { walk(JSON.parse(value)); } catch { /* one value */ }
  return out;
}

export interface KeptPagesOptions {
  home: string;
  /** Whether anything may be kept of a session: not of a private chat, nor of one that isn't here any more. */
  may(session: string): boolean;
  /** The values a connector's plugin was given as secrets. It throws while they can't be read: then nothing is kept. */
  secrets(plugin: string): Promise<readonly string[]>;
  log?(line: string): void;
}

export class KeptPages {
  constructor(private readonly o: KeptPagesOptions) {}

  may(session: string): boolean { return this.o.may(session); }

  #path(session: string, callId: string): string {
    return join(pagesDir(this.o.home, session), `${createHash("sha256").update(callId).digest("hex").slice(0, 40)}.json`);
  }

  async read(session: string, callId: string): Promise<KeptPage | undefined> {
    const path = this.#path(session, callId), queued = queuedText(path);
    try {
      const text = queued !== undefined ? queued.text : await readFile(path, "utf8");
      if (typeof text !== "string") return undefined;
      const page = KeptPage.safeParse(JSON.parse(text));
      return page.success ? page.data : undefined;
    } catch { return undefined; }
  }

  /** Keeps a page as it is now; it resolves once the file is on the disk. A refusal says why it can't be. */
  async write(session: string, callId: string, page: KeptPage): Promise<void> {
    if (!this.o.may(session)) throw new McpAppRefusal("unsupported", "nothing is kept of this conversation");
    const text = JSON.stringify(page);
    if (text.length > KEPT_PAGE_MAX) throw new McpAppRefusal("too_large", "that is more than is kept of a page");
    const held = (await this.o.secrets(page.plugin)).filter((s) => s.length >= SECRET_MIN);
    // (As it stands in the file: a quote or a line break in it is written with a backslash there.)
    if (held.some((s) => text.includes(JSON.stringify(s).slice(1, -1)))) throw new McpAppRefusal("bad_message", "it holds a value that was given as a secret");
    // The session may have gone while the secrets were read.
    if (!this.o.may(session)) throw new McpAppRefusal("unsupported", "nothing is kept of this conversation");
    const path = this.#path(session, callId);
    const fresh = await stat(path).then(() => false, () => true);
    await queueFileWrite(path, text, { flush: true, mode: 0o600, dirMode: 0o700, what: "mcp-apps: a kept page" });
    if (fresh) await this.#prune(session);
  }

  async #prune(session: string): Promise<void> {
    try {
      const dir = pagesDir(this.o.home, session), names = (await readdir(dir)).filter((n) => n.endsWith(".json"));
      if (names.length <= KEPT_PAGES_MAX) return;
      const dated = await Promise.all(names.map(async (n) => ({ n, at: (await stat(join(dir, n))).mtimeMs })));
      for (const { n } of dated.sort((a, b) => a.at - b.at).slice(0, names.length - KEPT_PAGES_MAX)) await queueFileWrite(join(dir, n), undefined);
    } catch (err) { this.o.log?.(`old pages weren't cleared (${err instanceof Error ? err.name : "error"})`); }
  }
}
