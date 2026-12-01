// The one line a sandboxed command's failure gets when its output shows the network was missing. A command inside the sandbox has no
// network on any of the three systems (the same hint as the cross-computer one and the home-top note: beside the result, after a
// failure only). It is advice, never a refusal: the bot may ask for that one command to run outside the sandbox, and the person
// answers on that command's own card. Nothing here reads a secret or runs anything.

/** Name-resolution and connection failures, as curl, wget, git, ssh, npm, bun, pip, Node, .NET and PowerShell word them. */
const NO_NETWORK: readonly RegExp[] = [
  /could(?:n't| not) resolve (?:host|hostname)/i,
  /temporary failure in name resolution/i,
  /name or service not known/i,
  /nodename nor servname provided/i,
  /no address associated with hostname/i,
  /\bgetaddrinfo\b[^\n]*\b(?:ENOTFOUND|EAI_AGAIN|EAI_NONAME|failed)\b/i,
  /\b(?:ENOTFOUND|EAI_AGAIN)\b/,
  /no such host is known/i,
  /the remote name could not be resolved/i,
];
/** Connection failures: not said of a line that names the command's own machine, where it is a service that is not running there. */
const CONNECT: readonly RegExp[] = [
  /unable to connect to the remote server/i,
  /network is unreachable/i,
  /no route to host/i,
  /failed to connect to [^\n]+ port \d+/i,
  /couldn't connect to server/i,
  /connection timed out/i,
  /operation timed out/i,
  /connection refused|actively refused it|ECONNREFUSED/i,
  /a connection attempt failed because the connected party did not properly respond/i,
  /(?:could not|unable to) establish (?:a )?connection/i,
];
const OWN_MACHINE = /\b(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)\b/i;

/** True when `output` shows a name-resolution or connection failure. */
export function showsNoNetwork(output: string): boolean {
  for (const line of output.split("\n")) {
    if (NO_NETWORK.some((re) => re.test(line))) return true;
    if (!OWN_MACHINE.test(line) && CONNECT.some((re) => re.test(line))) return true;
  }
  return false;
}

export const NO_NETWORK_HINT = "moss: this command ran in the sandbox, which has no network. If it needs one, ask to run this one command outside the sandbox.";
/** For a session that cannot ask to leave the sandbox (a side thread, an agent, a coding session): it tells the person instead. */
export const NO_NETWORK_TELL_HINT = "moss: this command ran in the sandbox, which has no network. Tell the person that this command needs the network.";

/** The line for a failed Bash call, or undefined: only a command that ran in the sandbox (`dangerouslyDisableSandbox` not set), that
 *  failed, and whose output shows the network was missing. `canAsk`: the session may ask to run one command outside the sandbox
 *  (a bot's own conversation, `BOT_CONVERSATION_SANDBOX`); any other session is told to tell the person. `remote`: another
 *  computer ran it, so no line. */
export function noNetworkHint(toolInput: unknown, output: string, failed: boolean, canAsk = true, remote = false): string | undefined {
  // A call another computer answered ran under that computer's own sandbox: nothing here is known of it.
  if (!failed || remote) return undefined;
  if ((toolInput as { dangerouslyDisableSandbox?: unknown } | null)?.dangerouslyDisableSandbox === true) return undefined;
  return showsNoNetwork(output) ? (canAsk ? NO_NETWORK_HINT : NO_NETWORK_TELL_HINT) : undefined;
}
