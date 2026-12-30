import { holderLevel, type SessionActor } from "./session-level";
// A bot lives on one of the person's environments and works on all of them, so what it does here from another one follows the same rule as what a bot here does
// (`fence/open-level.ts`): at the stricter of this environment's level and the call's, where that level has no sandbox, its command runs as the person's own.
// Fully automatic on both asks nobody. At ask if risky and accept edits a plainly harmless command runs at once, this environment's reviewer reads the rest, and
// what it doesn't pass needs the person's signed answer, on the card every such call has had (`judge.ts`). This side decides from the engine’s session kind, the
// level, the command and the folder the call says. Only a session's call is opened (a bot's or a coding session's; the link stamps the device, never the caller).
import { type Caller, type Level, type Os } from "@waifucave/moss-protocol";
import { strictestLevel } from "../contracts/approval-broker";
import { opensAt, type OpensOn } from "../fence/open-level";
import { judgePeer, type PeerPass } from "./judge";

/** Why this environment has no such shell (a call's own `shell`): only Windows has PowerShell. */
export function shellRefusal(shell: unknown, os: Os): string | undefined {
  return shell === "powershell" && os !== "windows" ? `refused: PowerShell runs only on a Windows environment; this one is ${os === "macos" ? "macOS" : os}` : undefined;
}

/** The level a session's call from another environment is taken at here, when that level has no sandbox; undefined: held as before. */
export function peerOpenLevel(as: Caller, ownLevel: Level | undefined, callLevel: Level | undefined, os: OpensOn, actor?: SessionActor): Level | undefined {
  if (as.kind !== "peer" || as.sessionId === undefined || callLevel === undefined) return undefined;
  const level = strictestLevel([holderLevel(as, ownLevel, actor), callLevel])!;
  return opensAt(level, os) ? level : undefined;
}

/** Judges such a call at `level`: nothing at fully automatic; else the reviewer, unless it is `harmless`, then the person's signed answer. */
export async function judgeOpenPeer(level: Level, harmless: boolean, o: Omit<Parameters<typeof judgePeer>[0], "ownLevel" | "callLevel" | "effect" | "readOnly">): Promise<PeerPass> {
  if (level === "automatic" || harmless) return { by: "level", level };
  // (A command at ask if risky is what the reviewer reads first and the person answers for; accept edits differs only for ordinary files.)
  const answers = o.answers === undefined ? {} : { answers: { ...o.answers, render: (c: Parameters<typeof o.answers.render>[0]) => o.answers!.render({ ...c, open: true }) } };
  return { ...await judgePeer({ ...o, ...answers, ownLevel: "ask-risky", callLevel: "ask-risky", effect: "execute" }), level };
}
