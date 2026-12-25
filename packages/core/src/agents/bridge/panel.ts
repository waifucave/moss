// `Panel`: an agent of a coding session puts one of the person's panels in front of them: a file, the changes, the
// background tasks, a web page. The window decides how: a panel that is closed stays closed and wears a small sign, and one
// the person is working in isn't changed under their hands. It runs nothing, and gives the agent nothing of a page. A file is
// judged as the session's own `Read` of it, a page as its own `WebFetch` of that address; what the page may then load is the
// built-in browser's rule for a session's tabs, as for a page the person opens there.
import { isAbsolute, resolve, sep } from "node:path";
import type { BridgeToolDef } from "./tools";

/** What a session's agent asked the window to show last (`SessionView.shows`, without its stamp). */
export type PanelShow = { what: "file"; path: string } | { what: "changes"; path?: string } | { what: "tasks" } | { what: "page"; url: string } | { what: "terminal"; tab: string } | { what: "nothing" };

export const PANEL: BridgeToolDef = {
  name: "Panel",
  description: [
    "Put something beside the conversation in front of the user, when seeing it helps with what they asked: `show` a file of this session's folder, the changes (all, or one file's), the background tasks, or a web page in the built-in browser, such as the site you are building on localhost.",
    "`close` takes back what you showed. Their closed panel stays closed and only wears a small sign, so say in your reply what is there. Not for every file you touch. A page is for them to look at: you don't get what is on it; read a page with WebFetch.",
    "To hand over a file or a picture that should stay in the conversation, use send_file.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      do: { type: "string", enum: ["show", "close"] },
      what: { type: "string", enum: ["file", "changes", "tasks", "page"] },
      path: { type: "string", description: "The file, for file; one changed file, for changes. In this session's folder." },
      url: { type: "string", description: "The page's address, for page: http or https." },
    },
    required: ["do"],
    additionalProperties: false,
  },
};

/** The address as the browser is given it; undefined: not one of a web page, or one that carries a sign-in. */
function pageAddress(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > 4_096) return undefined;
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && u.username === "" && u.password === "" && u.href.length <= 4_096 ? u.href : undefined;
  } catch { return undefined; }
}

export async function panelCall(raw: unknown, o: {
  root: string;
  show(what: PanelShow): void;
  /** A path of this disk as the window names it; undefined: it can't. */
  treePath(real: string): string | undefined;
  /** `file`: there, a file; `gone`; `folder`. */
  look(real: string): Promise<"file" | "folder" | "gone">;
  mayRead(real: string): Promise<{ allowed: true } | { allowed: false; message: string }>;
  mayOpen(url: string): Promise<{ allowed: true } | { allowed: false; message: string }>;
}): Promise<{ text: string; isError: boolean }> {
  const input = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const no = (text: string) => ({ text, isError: true });
  const done = (what: string) => ({ text: `${what} beside the conversation: in front if their panel is open, else behind a small sign on its button.`, isError: false });
  if (input.do === "close") { o.show({ what: "nothing" }); return { text: "What you showed is no longer beside the conversation.", isError: false }; }
  if (input.do !== "show") return no('Panel takes do: "show" or "close".');
  if (input.what === "tasks") { o.show({ what: "tasks" }); return done("The background tasks are"); }
  if (input.what === "page") {
    const url = pageAddress(input.url);
    if (url === undefined) return no("Name the page in url: an http or https address, with no name or password in it.");
    const may = await o.mayOpen(url);
    if (!may.allowed) return no(may.message);
    o.show({ what: "page", url });
    return done(`${url} is`);
  }
  if (input.what !== "file" && input.what !== "changes") return no('Panel shows what: "file", "changes", "tasks" or "page".');
  if (input.path === undefined && input.what === "changes") { o.show({ what: "changes" }); return done("The changes are"); }
  if (typeof input.path !== "string" || input.path === "") return no("Name the file in path.");
  const real = isAbsolute(input.path) ? resolve(input.path) : resolve(o.root, input.path);
  if (!real.startsWith(o.root.endsWith(sep) ? o.root : o.root + sep)) return no("That file isn't in this session's folder; send_file shows any file in the conversation.");
  const may = await o.mayRead(real);
  if (!may.allowed) return no(may.message);
  if (input.what === "changes") { o.show({ what: "changes", path: real.slice(o.root.replace(/[\\/]+$/, "").length + 1).split(sep).join("/") }); return done(`The changes of ${input.path} are`); }
  const there = await o.look(real);
  if (there !== "file") return no(there === "folder" ? "That is a folder; name a file." : "That file isn't there.");
  const path = o.treePath(real);
  if (path === undefined) return no("The window can't open that file; send_file shows any file in the conversation.");
  o.show({ what: "file", path });
  return done(`${input.path} is`);
}
