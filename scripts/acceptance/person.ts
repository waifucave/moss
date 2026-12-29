// The acceptance run's person, whose name is their home folder's: a space, an accent and an apostrophe, as many people's have, so every part of
// MOSS is tried in such a home on every system. (Until 2026-12-29 it was "user", and no plugin started for a person called Jo Smith.)
// `MOSS_ACCEPT_PERSON` names another one.

/** The run's person. */
export function personName(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const name = env.MOSS_ACCEPT_PERSON;
  return name === undefined || name === "" ? "Zoë O'Brien" : name;
}

/** The person of the second environment (the `computers` unit). */
export const betaPersonName = (person: string): string => `${person} 2`;

/** A path as one word of a shell's command. */
export const shellWord = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;
