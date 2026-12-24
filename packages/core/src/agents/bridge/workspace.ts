// `Workspace`: what stands around the code of a coding session, for its agent: this environment kept from sleeping while it works, a file
// shown in the person's file manager or the folder opened in their editor, the session's pull requests and word when their checks are over,
// and the git worktrees whose work is done (the owner, 2026-12-24: what the person can do here, their agent may too).
//
// * **Awake** ends by itself with the work it was asked for (`lease/awake.ts`); the person's own switch stays theirs.
// * **Pull requests** are those the session's row shows (`sessions/work/feed.ts`): nothing more is asked of GitHub for them. A change comes
//   back as a message, as a background command's end does.
// * **Worktrees**: only those MOSS made, merged or pushed, with nothing in them that isn't kept elsewhere
//   (`sessions/work/worktrees.ts`), after the session's level said yes.
import { isAbsolute, resolve } from "node:path";
import type { SessionPullRequest } from "@waifucave/moss-protocol";
import type { DoneWorktree } from "../../sessions/work/worktrees";
import type { BridgeToolDef } from "./tools";

const DOING = ["awake", "let_sleep", "open", "pulls", "watch", "unwatch", "worktrees", "remove_worktrees"] as const;

export const WORKSPACE: BridgeToolDef = {
  name: "Workspace",
  description: [
    "What stands around your work, on the environment this session runs on.",
    "`awake` keeps it from sleeping until your work here is done, background commands and sessions you started included; `let_sleep` ends that sooner. For work that goes on while the user is away.",
    "`open` shows a file or folder in the user's file manager, or with `program` opens this session's folder in an editor or terminal of theirs. It comes to the front of their screen, so only when they asked for it.",
    "`pulls` lists this session's pull requests with their checks. `watch` one and you get a message when its checks have passed or failed and when it is merged or closed: don't wait or ask again meanwhile. `unwatch` ends that.",
    "`worktrees` lists the git worktrees MOSS made here and which are done: merged or pushed, nobody at work in them, and nothing in them that isn't kept elsewhere. `remove_worktrees` removes the done ones you name in `paths`, when the user wants them cleaned up; say which went and which stayed. Their branches stay where they hold something more.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      do: { type: "string", enum: [...DOING] },
      path: { type: "string", description: "For open: the file or folder; this session's folder when left out." },
      program: { type: "string", description: "For open: a program's name, such as VS Code." },
      url: { type: "string", description: "For watch and unwatch: the pull request's address. The only one when left out." },
      paths: { type: "array", items: { type: "string" }, description: "For remove_worktrees: their paths, as worktrees gave them." },
    },
    required: ["do"],
    additionalProperties: false,
  },
};

type May = { allowed: true } | { allowed: false; message: string };

/** What this environment gives it. A part that is absent can't be done here, and it says so. */
export interface WorkspaceHere {
  /** False: it isn't kept awake (its work is over already). */
  awake?: { hold(session: string): boolean; letGo(session: string): void };
  files?: { programs(): Promise<{ id: string; name: string }[]>; /** `itself`: a folder opens; else what is named is shown where it lies, which starts nothing. */ show(path: string, itself: boolean): Promise<void>; openIn(program: string, folder: string): Promise<boolean> };
  pulls?: { of(session: string): Promise<SessionPullRequest[]>; watched(session: string): readonly string[]; watch(session: string, pr: SessionPullRequest): void; unwatch(session: string, url: string): boolean };
  worktrees?: { list(): Promise<DoneWorktree[]>; remove(path: string): Promise<string | undefined> };
}

const quoted = (text: string, max = 200) => JSON.stringify(text.length > max ? `${text.slice(0, max)} (cut)` : text);
const CHECKS = { running: "checks still running", passed: "checks passed", failed: "checks failed" } as const;

export function pullLine(pr: SessionPullRequest): string {
  const c = pr.counts;
  return `${pr.repo}#${pr.number} · ${quoted(pr.title)} · ${pr.state}${pr.checks === undefined ? "" : ` · ${CHECKS[pr.checks]}${c === undefined ? "" : ` (${c.done} of ${c.total} done, ${c.failed} failed)`}`} · ${pr.url}`;
}

export async function workspaceCall(raw: unknown, o: {
  self: string;
  /** Its folder, on this disk. */
  root: string;
  readOnly: boolean;
  here: WorkspaceHere;
  /** As the session's own `Read` of that place. */
  mayRead(path: string): Promise<May>;
  /** By the session's level, as its other acts. */
  mayRemove(paths: readonly string[]): Promise<May>;
}): Promise<{ text: string; isError: boolean }> {
  const input = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const no = (text: string) => ({ text, isError: true });
  const yes = (text: string) => ({ text, isError: false });
  const notHere = no("That can't be done on this environment.");
  const words = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
  try {
    switch (DOING.find((d) => d === input.do)) {
      case "awake":
        if (o.here.awake === undefined) return notHere;
        return o.here.awake.hold(o.self) ? yes("This environment stays awake until your work here is done. A closed laptop sleeps all the same.") : no("Your work here is over already, so it isn't kept awake.");
      case "let_sleep":
        if (o.here.awake === undefined) return notHere;
        o.here.awake.letGo(o.self);
        return yes("It may sleep again, unless the user keeps it awake themselves.");
      case "open": {
        if (o.here.files === undefined) return notHere;
        const at = words("path") === "" ? o.root : isAbsolute(words("path")) ? resolve(words("path")) : resolve(o.root, words("path"));
        const program = words("program").toLowerCase();
        if (program !== "") {
          if (at !== resolve(o.root)) return no("A program opens this session's folder: leave path out.");
          const all = await o.here.files.programs(), one = all.find((p) => p.id === program || p.name.toLowerCase() === program);
          const there = all.length === 0 ? "None that MOSS knows is installed here." : `Here are: ${all.map((p) => p.name).join(", ")}.`;
          if (one === undefined || !(await o.here.files.openIn(one.id, at))) return no(`That program isn't one MOSS opens a folder in here. ${there}`);
          return yes(`The folder is open in ${one.name}.`);
        }
        const may = await o.mayRead(at);
        if (!may.allowed) return no(may.message);
        await o.here.files.show(at, at === resolve(o.root));
        return yes("It is shown in their file manager.");
      }
      case "pulls": {
        if (o.here.pulls === undefined) return notHere;
        const all = await o.here.pulls.of(o.self), watched = new Set(o.here.pulls.watched(o.self));
        return yes(all.length === 0 ? "No pull request of this session is known. One it just made shows after a minute." : all.map((p) => `- ${pullLine(p)}${watched.has(p.url) ? " · you watch it" : ""}`).join("\n"));
      }
      case "watch": {
        if (o.here.pulls === undefined) return notHere;
        const all = await o.here.pulls.of(o.self), url = words("url").replace(/[/?#]+$/, "");
        const open = all.filter((p) => p.state === "open" || p.state === "draft");
        const pr = url === "" ? (open.length === 1 ? open[0] : undefined) : all.find((p) => p.url === url);
        if (pr === undefined) return no(url === "" ? `Name one in url.${open.length === 0 ? " This session has no open pull request yet; one it just made shows after a minute." : `\n${open.map((p) => `- ${pullLine(p)}`).join("\n")}`}` : "That isn't one of this session's pull requests: see pulls. One it just made shows after a minute.");
        if (pr.state === "merged" || pr.state === "closed") return no(`It is ${pr.state} already.`);
        o.here.pulls.watch(o.self, pr);
        return yes(`Now: ${pullLine(pr)}\nA message comes to you when its checks are over and when it is merged or closed. Don't wait for it.`);
      }
      case "unwatch": {
        if (o.here.pulls === undefined) return notHere;
        const watched = o.here.pulls.watched(o.self), url = words("url") === "" && watched.length === 1 ? watched[0]! : words("url").replace(/[/?#]+$/, "");
        return o.here.pulls.unwatch(o.self, url) ? yes("Not watched any more.") : no(watched.length === 0 ? "You watch none." : `Name one in url:\n${watched.map((u) => `- ${u}`).join("\n")}`);
      }
      case "worktrees": {
        if (o.here.worktrees === undefined) return notHere;
        const all = await o.here.worktrees.list();
        return yes(all.length === 0 ? "MOSS made no worktree that is still here." : all.map((w) => `- ${w.path} · branch ${quoted(w.branch)}${w.title === undefined ? "" : ` · session ${quoted(w.title)}`} · ${w.keep === undefined ? "done" : `stays: ${w.keep}`}`).join("\n"));
      }
      case "remove_worktrees": {
        if (o.here.worktrees === undefined) return notHere;
        if (o.readOnly) return no("This session is set to read only, so it removes nothing.");
        const named = Array.isArray(input.paths) ? [...new Set(input.paths.filter((p): p is string => typeof p === "string"))] : [];
        if (named.length === 0) return no("Name them in paths, as worktrees gave them.");
        const all = await o.here.worktrees.list();
        const lines: string[] = [], done: string[] = [];
        for (const p of named) {
          const w = all.find((x) => x.path === p);
          if (w === undefined) lines.push(`- ${p}: stays, it isn't one of the worktrees MOSS made here.`);
          else if (w.keep !== undefined) lines.push(`- ${p}: stays, ${w.keep}`);
          else done.push(p);
        }
        if (done.length === 0) return no(`None was removed.\n${lines.join("\n")}`);
        const may = await o.mayRemove(done);
        if (!may.allowed) return no(may.message);
        let removed = 0;
        for (const p of done) {
          const why = await o.here.worktrees.remove(p);
          if (why === undefined) removed++;
          lines.push(`- ${p}: ${why === undefined ? "removed" : `stays, ${why}`}`);
        }
        return { text: lines.join("\n"), isError: removed === 0 };
      }
      default:
        return no(`Workspace takes do: ${DOING.join(", ")}.`);
    }
  } catch (err) {
    return no(err instanceof Error ? err.message.slice(0, 500) : "That didn't work.");
  }
}
