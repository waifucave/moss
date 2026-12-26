import { SessionView } from "@waifucave/moss-protocol";

/** A peer's extra display fields are never session metadata, even if a field
 *  has the same spelling as a local control. Check again on the way out: a
 *  build that now knows a field must use its own value, including absence. */
export function copiedFields(view: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(view).filter(([k]) => !Object.hasOwn(SessionView.shape, k)));
}
