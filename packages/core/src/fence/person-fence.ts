// A view of a fence whose every policy also read-denies the places the person's read rules name
// (`fence/person-reads.ts`). It goes to the processes MOSS runs under ITS OWN fence for someone else (another computer's
// command here, a command hook, a fenced agent): those never meet the runtime's managed tier, so the rules reach them
// as the fence's read denies, like `peerFence`'s secret places. NEVER given to a bot's own session: its sandbox is drawn
// by `botSandboxSettings` from the plain fence, and the person's rules reach the runtime as the person's (managed tier),
// where nothing MOSS draws can re-open them.
//
// What it holds, by system: macOS (Seatbelt) plain paths and patterns; Linux (MOSS's own bubblewrap) plain paths only, a
// pattern is not held (the runtime's sandbox, which holds patterns inside the folders a command can write, is the bot's
// own and the peer folder's); Windows: not given to the Windows fence yet.
import type { Os } from "@waifucave/moss-protocol";
import type { Fence, FenceContext, SandboxPolicy } from "../contracts/fence";
import type { PersonReadRules } from "./person-reads";

/** `fence`, with `reads()`'s read denies added to every policy it draws. A reader that throws, or has no rules, adds none
 *  (the same view as before): what this does not hold is said by the engine's notices (`livePersonReads`). */
export function withPersonReads<F extends Pick<Fence, "policy">>(fence: F, reads: () => PersonReadRules | undefined, os: Os): F {
  const policy = (ctx?: FenceContext): SandboxPolicy => {
    const base = fence.policy(ctx);
    let rules: PersonReadRules | undefined;
    try { rules = reads(); } catch { rules = undefined; }
    if (rules === undefined || os === "windows") return base;
    const add = os === "linux" ? rules.literal : rules.denyRead;
    return add.length === 0 ? base : { ...base, denyRead: [...new Set([...base.denyRead, ...add])] };
  };
  return new Proxy(fence, {
    get(target, key) {
      if (key === "policy") return policy;
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** `policy` with the plain places of the person's read rules added to its read denies (never a pattern: a writer for an
 *  agent's own sandbox takes folders and files, and one that can't state a pattern would refuse the start). It is what a
 *  fenced external agent's writer is given (`agents/sandbox/writers.ts`); an agent whose sandbox MOSS has not admitted has
 *  none, and is told of the rules in its OK card and the engine's notices instead. A reader that throws adds none. */
export function withPersonLiterals(policy: SandboxPolicy, reads: (() => PersonReadRules | undefined) | undefined): SandboxPolicy {
  let rules: PersonReadRules | undefined;
  try { rules = reads?.(); } catch { rules = undefined; }
  if (rules === undefined || rules.literal.length === 0) return policy;
  return { ...policy, denyRead: [...new Set([...policy.denyRead, ...rules.literal])] };
}
