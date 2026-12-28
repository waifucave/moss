// A pieced write to a tree path (`pieced.ts`): the temp is made, written and moved over the target by the holder of
// the target's folder (this computer's `LocalHolder`, another's `RemoteHolder` over the link), as the caller, with the
// holder's own operations: `create` (exclusive), `writeAt`, `move` with `replace`, `remove`. Each is judged and fenced
// by that holder exactly as a write there is.
import { lstatSync } from "node:fs";
import type { Caller } from "@waifucave/moss-protocol";
import { ContractError, isContractError } from "../contracts/common";
import { splitTreePath } from "../contracts/tree";
import { LocalHolder } from "../tree/holder";
import { RemoteHolder } from "../tree/remote";
import type { CoreTree } from "../tree/tree";
import { revision } from "./revision";
import { piecedTempName, type PiecedBackend } from "./pieced";

export async function treePiecedBackend(tree: CoreTree, target: string, as: Caller, o: { executable?: boolean; createDirs?: boolean } = {}): Promise<PiecedBackend> {
  const parts = splitTreePath(target);
  if (!parts || parts.rest === "") throw new ContractError("invalid", `${target} isn't a file's path in the folder tree`);
  const cut = target.lastIndexOf("/");
  const dir = target.slice(0, cut), name = target.slice(cut + 1);
  const reach = tree.mountReach(target, { as });
  const holder = reach.holder;
  let call = reach.call;
  const st = await holder.stat(target, call);
  if (st?.type === "dir") throw new ContractError("invalid", `${target} is a folder`, { errno: "EISDIR" });
  const local = holder instanceof LocalHolder;
  // A file with other names (a hard link) is refused here, before any bytes are sent, as the commit's rename would be
  // (this computer's disk; another computer's holder refuses it at the commit).
  if (local && st?.type === "file") {
    let links = 1;
    try { links = lstatSync(tree.resolve(target, as).path).nlink; } catch { /* gone meanwhile: a new file */ }
    if (links > 1) throw new ContractError("refused", `${target} has other names (hard links)`, { errno: "EPERM" });
  }
  const was = local ? await revision(tree.resolve(target, as).path) : undefined;
  // A rename doesn't keep the old file's mode as a write does: the executable bit is carried over unless the call says.
  const executable = o.executable ?? st?.executable === true;
  // Another computer's file: one grant for the whole write, judged there once (its one card here, at begin), carried
  // on each call after it and dropped at the end; a computer on 1.3 or older takes each call as it comes.
  let grant: string | undefined;
  if (holder instanceof RemoteHolder) {
    try {
      grant = (await holder.grantFile(target, { ...call, ...(o.createDirs === true ? { createDirs: true } : {}) })).grant;
    } catch (e) {
      if (!isContractError(e, "unsupported")) throw e;
    }
  }
  const release = async () => {
    const id = grant;
    grant = undefined;
    if (id !== undefined) await (holder as RemoteHolder).ungrant(id).catch(() => {});
  };
  const grantGone = (e: unknown) => grant !== undefined && isContractError(e, "refused") && (e.detail as { reason?: unknown } | undefined)?.reason === "grant_gone";
  // A call whose grant is gone (the link dropped and came back: that computer drops a link's grants) asks for another once.
  const granted = async <T>(op: () => Promise<T>): Promise<T> => {
    try {
      return await op();
    } catch (e) {
      if (!grantGone(e)) throw e;
      grant = (await (holder as RemoteHolder).grantFile(target, reach.call)).grant;
      call = { ...call, grant };
      return op();
    }
  };
  if (grant !== undefined) call = { ...call, grant };
  else if (o.createDirs === true) await holder.mkdir(dir, call);
  const temp = `${dir}/${piecedTempName(name)}`;
  try {
    await holder.create(temp, { ...call, exclusive: true, ...(executable ? { executable: true } : {}) });
  } catch (e) {
    await release();
    throw e;
  }
  return {
    ...(local ? { local: tree.resolve(temp, as).path } : {}),
    async piece(offset, bytes) {
      await granted(() => holder.writeAt(temp, offset, { encoding: "base64", data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64") }, call));
    },
    async commit(length) {
      // Cut to the length written: a piece that failed part way may have left bytes past it.
      await granted(() => holder.setattr(temp, { ...call, size: length }));
      // Only a local call carries the in-process revision. The link's move stays unchanged.
      if (holder instanceof LocalHolder) await holder.move(temp, target, { ...call, replace: true, was });
      else await granted(() => holder.move(temp, target, { ...call, replace: true }));
      await release();
    },
    async abort() {
      // Never a new card to remove a temp: with the grant gone, the removal goes once more as it would with no grant
      // but raising no card (at a level that lets it through, it goes); refused, the temp stays there.
      try {
        await holder.remove(temp, { ...call, kind: "file" }).catch(async (e: unknown) => {
          if (!grantGone(e)) throw e;
          const { grant: _gone, ...plain } = call;
          await holder.remove(temp, { ...plain, kind: "file", noCard: true }).catch(() => {});
        });
      } finally { await release(); }
    },
  };
}
