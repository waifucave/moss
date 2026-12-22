// The fencing token on acts between computers (#187's lease contract, H-M2's review, check 2): every act this computer
// asks of another (a tree call, the direct path's `tree.judge`, `tree.receive`, `tree.send` and `tree.sent`, a tool
// call, a terminal call, a hold, Mirror's `mcp.mirror`, `computer.setLevel`) carries this computer's view of the
// group's lease as `fence`: its scope, epoch and holder. Every such act it serves is judged against its own lease
// (`FenceGuard`, fed only from its own lease's events).
//
// What a token proves: that the sender's view of the group's lease (scope, epoch, holder) is the same as the
// receiver's, so a computer whose view is behind (a main that lost its lease asleep or cut off, or any computer that
// missed a takeover) can't act through the others. It does not prove the sender is the main: every member of the group
// carries the same token. A stale token is refused, and when the receiver's own lease has a scope and a holder, so is
// an act without one, restart or not; while its own lease has lapsed (no holder) every act is, since with nobody main
// nobody acts; and a computer out of its group (no scope) keeps no view of the old lease (the controller's rulings on
// #237). Past its record's end, while the spec's exception lets the holder act on (lease.ts `outlasting`, the same rule
// as the holder's own `canAct`), the holder carries that record's token, and a computer that judges by its own links and
// clock that the holder still may act takes that token from the holder alone. Lane H's lease feeds it; a node made with
// `lease: null` (no group yet) carries and judges nothing, and says so once in its log.
import { type FenceVerdict, type FencingToken } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { FenceGuard, fencingTokenOf, takesOutlasting, type Lease } from "../contracts/lease";

export interface ActFence {
  /** This computer's view of the lease as a token, for an act it asks of another: the live record's, or past its end
   *  the record's while its holder may act on through the exception (judged live); undefined without a lease. */
  token(): FencingToken | undefined;
  /** Judges the token on an act `from` asks of this computer (its device; without it, the exception's window takes
   *  nothing). `returnLeg`: the act is the return leg of one this computer started (an agent it opened reporting back,
   *  the stream of a copy it began), which the holder takes in that window too. */
  check(token: FencingToken | undefined, from?: string, returnLeg?: boolean): FenceVerdict;
}

/** The fence from this computer's lease: its token, and a guard fed only from its own lease's events; past its own
 *  record's end, the lease's `outlasting`, read at the moment of each act. */
export function leaseFence(lease: Pick<Lease, "self" | "state" | "watch" | "outlasting">): ActFence & { close(): void } {
  const guard = new FenceGuard();
  guard.observe(lease.state());
  const off = lease.watch((s) => guard.observe(s));
  return {
    token: () => fencingTokenOf(lease.state()) ?? lease.outlasting?.(),
    check: (t, from, returnLeg) => {
      const v = guard.check(t);
      return v === "lapsed" && takesOutlasting(lease.outlasting?.(), t, from, returnLeg === true ? lease.self : undefined) ? "ok" : v;
    },
    close: () => off(),
  };
}

/** `{ fence }` for an act's params, when there is a token. */
export function fenceParam(f: ActFence | undefined): { fence?: FencingToken } {
  const t = f?.token();
  return t ? { fence: t } : {};
}

/** Refuses an act whose token this computer's lease doesn't take (`not_main`); nothing without a fence. `from`: the
 *  device that asks; `returnLeg`: the act is the return leg of one this computer started, by the id it kept for it. */
export function checkActFence(f: ActFence | undefined, token: unknown, what: string, from?: string, returnLeg = false): void {
  if (!f) return;
  const v = f.check(token as FencingToken | undefined, from, returnLeg);
  if (v === "ok") return;
  throw new ContractError("not_main", v === "missing"
    ? `${what} came without the group's fencing token`
    : v === "lapsed"
      ? `${what} can't run while the group's lease has lapsed: with no main environment, no environment acts`
      : `${what} came from an environment whose view of the lease is behind (a stale fencing token)`, { fence: v });
}
