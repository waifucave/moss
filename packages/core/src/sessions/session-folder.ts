import { LEVELS, SESSION_SAVE_FILE_MAX_BYTES, type Caller, type SessionView } from "@waifucave/moss-protocol";
import { decodeStrictBase64 } from "../agent/stage-image";
import { ContractError } from "../contracts/common";
import type { CoreTree } from "../tree/tree";

export interface PanelAccess {
  tree: Pick<CoreTree, "resolve" | "stat" | "readPart" | "list"> & Partial<Pick<CoreTree, "write">>;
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
    /** What the person wrote on their phone, over the file they opened: only while it is still that one, unless they chose to replace what is there now. */
    async save(relative: string, data: string, was: { size: number; modified: number } | undefined) {
      const bytes = data === "" ? new Uint8Array(0) : decodeStrictBase64(data);
      if (bytes === undefined || bytes.length > SESSION_SAVE_FILE_MAX_BYTES) throw new ContractError("invalid", "That isn't a file this session can save.");
      if (!relative || !tree.write) throw denied();
      const path = await check(relative);
      // (No link on the way is followed: the look throws at one.)
      const now = await tree.stat(path, options);
      if (now === null) { if (was !== undefined) return { saved: false as const, why: "gone" as const }; }
      else if (now.type !== "file") throw denied();
      else if (was !== undefined && (now.size !== was.size || now.modifiedAt !== was.modified)) return { saved: false as const, why: "changed" as const };
      // Another environment may ask the person first, and the answer can take minutes: the file is looked at again after the yes, before a byte is written.
      let moved: "gone" | "changed" | undefined;
      const afterAnswer = async () => {
        const then = await tree.stat(path, options);
        // (An environment that couldn't tell the file's id one of the two times says nothing about it by that.)
        const sameId = then?.id === undefined || now?.id === undefined || then.id === now.id;
        if (then === null ? now === null : now !== null && then.type === "file" && sameId && then.size === now.size && then.modifiedAt === now.modifiedAt) return;
        moved = then === null ? "gone" : "changed";
        throw new ContractError("conflict", "The file changed while the save waited for its answer");
      };
      try { await tree.write(path, { encoding: "base64", data }, { as: options.as, ...(level ? { level } : {}), afterAnswer }); }
      catch (err) { if (moved !== undefined) return { saved: false as const, why: moved }; throw err; }
      const after = await tree.stat(path, options);
      if (after?.type !== "file") throw denied();
      return { saved: true as const, size: after.size, modified: after.modifiedAt };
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
