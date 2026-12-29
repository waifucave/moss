// What the acceptance run calls its person, which is the name of their home folder: `MOSS_ACCEPT_PERSON`, "user" when it is not set.

/** The run's person. */
export function personName(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const name = env.MOSS_ACCEPT_PERSON;
  return name === undefined || name === "" ? "user" : name;
}

/** The person of the second environment (the `computers` unit). */
export const betaPersonName = (person: string): string => (person === "user" ? "beta-user" : `${person} 2`);
