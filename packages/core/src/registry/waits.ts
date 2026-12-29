// What a plugin that is on still waits for before its tools can be had, and the sentence an agent is told it in: in `Glossary`,
// `Suggest` and the plugin list. Without it a connector that was added but not signed in to read as connected and empty.
/** The person's sign-in (to one of its servers), a key or setting of theirs, or a server whose tools couldn't be listed. It is one server's
 *  wait, or a sign-in that ended with the tools still listed, so the words never say the whole plugin is without tools. */
export type PluginWait = { why: "sign-in"; server: string } | { why: "value"; name: string } | { why: "unlisted"; retrying?: boolean };

/** `card`: the person was just shown "Sign in" in this conversation. */
export function waitingLine(name: string, wait: PluginWait, card = false): string {
  if (wait.why === "sign-in") return `${name} waits for the person to sign in: what is behind that sign-in doesn't work until they have. ${card ? 'MOSS shows them "Sign in" here.' : "They sign in under Settings, Keys and sign-ins."}`;
  if (wait.why === "value") return `${name} waits for the person to set ${wait.name} under Settings, Plugins, ${name}: what needs it comes once they have.`;
  return `Tools of ${name} couldn't be listed${wait.retrying === true ? " yet; MOSS tries again by itself" : ", so they aren't here"}.`;
}
