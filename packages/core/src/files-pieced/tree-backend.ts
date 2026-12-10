// A pieced write to a tree path (`pieced.ts`): the temp is made, written and moved over the target by the holder of
// the target's folder (this computer's `LocalHolder`, another's `RemoteHolder` over the link), as the caller, with the
// holder's own operations: `create` (exclusive), `writeAt`, `move` with `replace`, `remove`. Each is judged and fenced
// by that holder exactly as a write there is.
import type { Caller } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { splitTreePath } from "../contracts/tree";
import type { CoreTree } from "../tree/tree";
import { piecedTempName, type PiecedBackend } from "./pieced";

export async function treePiecedBackend(tree: CoreTree, target: string, as: Caller, o: { executable?: boolean; createDirs?: boolean } = {}): Promise<PiecedBackend> {
  const parts = splitTreePath(target);
  if (!parts || parts.rest === "") throw new ContractError("invalid", `${target} isn't a file's path in the folder tree`);
  const cut = target.lastIndexOf("/");
  const dir = target.slice(0, cut), name = target.slice(cut + 1);
  const { holder, call } = tree.mountReach(target, { as });
  const st = await holder.stat(target, call);
  if (st?.type === "dir") throw new ContractError("invalid", `${target} is a folder`, { errno: "EISDIR" });
  // A rename doesn't keep the old file's mode as a write does: the executable bit is carried over unless the call says.
  const executable = o.executable ?? st?.executable === true;
  if (o.createDirs === true) await holder.mkdir(dir, call);
  const temp = `${dir}/${piecedTempName(name)}`;
  await holder.create(temp, { ...call, exclusive: true, ...(executable ? { executable: true } : {}) });
  return {
    async piece(offset, bytes) {
      await holder.writeAt(temp, offset, { encoding: "base64", data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64") }, call);
    },
    async commit() {
      // Pieces leave no gap and only ever write within or at the end, so the temp is already exactly the length written.
      await holder.move(temp, target, { ...call, replace: true });
    },
    async abort() {
      await holder.remove(temp, { ...call, kind: "file" });
    },
  };
}
