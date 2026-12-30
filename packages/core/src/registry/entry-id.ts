import type { Contribution } from "../contracts/plugin-registry";

/** The same id on the wire and in saved choices, including unnamed UI entries. */
export const entryIdOf = (c: Contribution): string => c.entryId ?? c.ref.slice(c.ref.lastIndexOf("/") + 1);
