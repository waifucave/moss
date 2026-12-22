// A capability carried only by the driver's per-call caller object. Neither an MCP
// argument nor a session id reconstructed from the wire can grant it. A child gets
// the ordinary, unbound caller, so its tools cannot start another child.
import type { Caller } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";

type Start = (request: unknown) => { taskId: string };
const starts = new WeakMap<object, Start>();

export function withBackgroundStart(caller: Caller, start: Start): Caller {
  const as = { ...caller };
  starts.set(as, start);
  return as;
}

export function copyBackgroundStart(from: object, to: object): void {
  const start = starts.get(from);
  if (start) starts.set(to, start);
}

export function startBackground(invocation: object, request: unknown): { taskId: string } {
  const start = starts.get(invocation);
  if (!start) throw new ContractError("refused", "This call cannot start a background child. Children cannot start another child.");
  return start(request);
}
