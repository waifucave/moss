// WRITES AROUND A COMMAND (lane XC's engine slice 3): what the driver does for a Bash command that runs here.
//   * BEFORE (its PreToolUse, where a card may take as long as the person does): for each other computer whose live
//     folder the session has, the folders the command names there (`grant-folders.ts`), each asked with `tree.grant`;
//     the holder's `read_only` / `not_granted` answers mean "no grant". The grants are settled for exactly this call
//     (the session, the tool-use id and the very command text): the runtime's per-command callback takes them.
//   * AFTER (its PostToolUse): the command's grants let go (`tree.ungrant`), and the note on refused changes.
//   * The session's level changing, or the session ending: every grant of it let go.
// ON only with the mount switch AND the pinned runtime at 0.0.101+ (`mount/engine-wiring.ts`); off: `on()` false,
// nothing is asked and nothing granted. A grant reaches the point's writes only at 0.0.102+ (`MOUNT_WRITES_RUNTIME_MIN`,
// `command-sandbox.ts`; below it read-only and the bot told). The note still reports refused changes.
import type { Os, TurnOrigin } from "@waifucave/moss-protocol";

/** For the holder's card on a grant: what started the turn, and the gate asked again after the person's answer. */
export interface GrantAsk {
  origin?: TurnOrigin;
  afterAnswer?: () => Promise<void>;
}
import { ContractError } from "../contracts/common";
import { grantFolders, namedPaths } from "./grant-folders";
import { EngineGrants, RefusedChanges, type HeldGrant } from "./grants";

export interface MountWritesDeps {
  os: Os;
  /** Whether writes through a live folder may be granted at all now. */
  on: () => boolean;
  /** The computers whose live folder `session` has now (`SessionMounts.folders`). */
  folders: (session: string) => readonly string[];
  /** Whether a tree path is an existing folder on its computer (the holder's stat). */
  isFolder: (session: string, treePath: string) => Promise<boolean>;
  /** `tree.grant` on the holder, for `session`'s `command` and its folders there (one card for them all): a grant per
   *  folder let, or the holder's refusal. */
  grant: (session: string, computer: string, folders: readonly string[], command: string, signal: AbortSignal, ask?: GrantAsk) => Promise<{ grants: { grant: string; folder: string; expiresAt: number }[] }>;
  ungrant: (computer: string, grant: string) => Promise<void>;
  now: () => number;
  log?: (line: string) => void;
}

export class MountWrites {
  readonly grants: EngineGrants;
  readonly refused = new RefusedChanges();
  constructor(private readonly d: MountWritesDeps) { this.grants = new EngineGrants(d.now); }

  /** Before a command that runs here (never throws: what isn't granted is simply not writable). */
  async before(s: { session: string; scratch: string; toolUseId: string; command: string; signal: AbortSignal } & GrantAsk): Promise<void> {
    if (!this.d.on()) return;
    const computers = this.d.folders(s.session);
    if (computers.length === 0) return;
    const named = namedPaths(s.command, { computers, scratch: s.scratch, os: this.d.os });
    const held: HeldGrant[] = [];
    for (const [computer, paths] of named) {
      const folders = await grantFolders(computer, paths, (p) => this.d.isFolder(s.session, p));
      if (folders.length === 0) continue;
      // One call, one card, for all of this command's folders on that computer.
      try {
        const ask: GrantAsk = { ...(s.origin === undefined ? {} : { origin: s.origin }), ...(s.afterAnswer === undefined ? {} : { afterAnswer: s.afterAnswer }) };
        const r = await this.d.grant(s.session, computer, folders, s.command, s.signal, ask);
        // Only what was asked: a folder the holder names that wasn't is never kept.
        for (const g of r.grants) if (folders.includes(g.folder)) held.push({ id: g.grant, session: s.session, computer, folder: g.folder, expiresAt: g.expiresAt });
      } catch (err) {
        // `read_only`, `not_granted`, a refusal: no grant (the command still runs; its changes there are refused).
        if (!(err instanceof ContractError)) this.d.log?.(`mount: a write grant on ${computer} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.grants.settle(EngineGrants.key(s.session, s.toolUseId, s.command), held);
  }

  /** The runtime's per-command callback: the grants settled for exactly this call, live from now (under the same key,
   *  so the command's end, `after`, lets them go whether they were taken or not). A retry of the same call takes none:
   *  they were taken by its first spawn. */
  take(session: string, toolUseId: string | undefined, command: string): HeldGrant[] {
    if (toolUseId === undefined) return [];
    const key = EngineGrants.key(session, toolUseId, command);
    return this.grants.take(key, key);
  }

  /** Windows (the core's own shell tools, which see no tool-use id): the grants settled for `command` of `session`,
   *  live from now under the same key, which is returned (the call's end, `after`, lets them go). */
  takeFor(session: string, command: string): string | undefined {
    const key = this.grants.settledKey(session, command);
    if (key === undefined) return undefined;
    this.grants.take(key, key);
    return key;
  }

  /** After a command (its PostToolUse, the foreground's end; a background command's grants go then too: it keeps no
   *  write past its launch, the conservative side): its grants let go; the note on refused changes, once. */
  async after(s: { session: string; toolUseId: string; command: string }): Promise<string | undefined> {
    const gone = this.grants.release(EngineGrants.key(s.session, s.toolUseId, s.command));
    await this.#ungrant(gone);
    return this.refused.take(s.session);
  }

  /** The session's level changed, or it ended: every grant of it let go. */
  async dropSession(session: string): Promise<void> {
    await this.#ungrant(this.grants.dropSession(session));
  }

  async #ungrant(gs: readonly HeldGrant[]): Promise<void> {
    await Promise.all(gs.map((g) => this.d.ungrant(g.computer, g.id).catch(() => { /* it expires on the holder anyway */ })));
  }
}
