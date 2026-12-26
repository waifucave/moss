import { LEVELS, type Caller, type SessionView } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { CoreTree } from "../tree/tree";

export interface PanelAccess {
  tree: Pick<CoreTree, "resolve" | "stat" | "readPart" | "list">;
  self: string;
  refused(view: SessionView, path: string): Promise<string | undefined>;
}

const denied = () => new ContractError("refused", "This session cannot read that item");
const part = (name: string) => name.length > 0 && name.length <= 255 && !/[/\\:\x00-\x1f]/.test(name)
  && name !== "." && name !== ".." && name.toLowerCase() !== ".git" && !/[. ]$/.test(name);

/** Derive every path from the engine's session. A phone supplies neither a tree root nor a caller. */
export function sessionFolder(access: PanelAccess, view: SessionView, caller: Caller) {
  if (!view.root || (view.kind !== "coding" && view.kind !== "agent")) throw denied();
  const root = view.root.replace(/\/+$/, "");
  const { tree } = access;
  const session: Caller = { kind: "session", sessionId: view.id, sessionKind: view.kind, ...(view.bot ? { bot: view.bot } : {}) };
  const location = tree.resolve(root, session);
  const local = location.computer === access.self;
  const level = view.level === undefined ? undefined : LEVELS.find((l) => l === view.level) ?? "read-only";
  // A local viewer uses the same no-link tree as reply files, with the session's read rules checked separately.
  // Across a link the holder judges the session and the stricter level, on the environment that owns the file.
  const options = { as: local ? caller : session, ...(level ? { level } : {}), noFollow: true };
  const check = async (relative: string) => {
    if (relative && !relative.split("/").every(part)) throw denied();
    const path = relative ? root + "/" + relative : root;
    const at = tree.resolve(path, session);
    if (at.computer !== location.computer || (local && await access.refused(view, at.path) !== undefined)) throw denied();
    return path;
  };
  return {
    async allowed(relative: string) {
      try {
        const path = await check(relative);
        await tree.stat(path, options); // Missing is fine for a deletion. A link or a refusal throws.
        return true;
      } catch { return false; }
    },
    async read(relative: string, offset: number) {
      const path = await check(relative);
      const stat = await tree.stat(path, options);
      if (stat?.type === "dir") {
        const children = await tree.list(path, options);
        const entries: { name: string; folder: boolean }[] = [];
        let index = offset;
        for (; index < children.length && entries.length < 500; index++) {
          const child = children[index]!;
          if (child.type !== "dir" && child.type !== "file") continue;
          const name = child.path.split("/").pop() ?? "";
          if (!part(name)) continue;
          try { await check(relative ? relative + "/" + name : name); } catch { continue; }
          entries.push({ name, folder: child.type === "dir" });
        }
        const again = await tree.stat(path, options);
        if (!again || again.id !== stat.id || again.modifiedAt !== stat.modifiedAt) throw denied();
        return { entries, ...(index < children.length ? { next: index } : {}) };
      }
      if (!relative || stat?.type !== "file" || offset > stat.size) throw denied();
      const length = Math.min(512 * 1024, stat.size - offset);
      const bytes = length ? await tree.readPart(path, { ...options, offset, length, encoding: "base64" }) : { encoding: "base64" as const, data: "" };
      if (bytes.encoding !== "base64" || Buffer.from(bytes.data, "base64").length !== length) throw denied();
      await check(relative);
      const again = await tree.stat(path, options);
      if (!again || again.id !== stat.id || again.size !== stat.size || again.modifiedAt !== stat.modifiedAt) throw denied();
      const next = offset + length;
      return { data: bytes.data, size: stat.size, modified: stat.modifiedAt, ...(next < stat.size ? { next } : {}) };
    },
  };
}
