// Private chats (`SessionView.private`; the owner, 2026-12-24): one is deleted when the person closes it, and never outlives the window it was
// written in. The engine does it, so that nothing of it stays when a window or the engine crashes:
//
// * its tab is closed, or MOSS Code quits: at once (`session.closePrivate`, which the window asks for);
// * the last window of MOSS Code is gone: after a minute, since a connection that breaks for a moment comes back to the same open chat;
// * the engine starts: at once, before anything is opened (`DurableSessionHost.takeLeftPrivate`: such a chat isn't opened again).
//
// It goes as any session the person deletes does (`session-rpc.ts`), without the card: closing it is the person's own press, and what it is for.
import { SESSIONS_METHODS } from "@waifucave/moss-protocol";
import type { Clock } from "../contracts/clock";
import { ContractError } from "../contracts/common";
import { handler, requireUser, type MethodContext, type MethodHandler } from "../rpc/handler";
import { isPhoneCaller } from "../rpc/phone-door";
import type { DurableSessionHost } from "../sessions/durable-host";
import { agentSessionsOf } from "./agent-sessions";
import { journalSessionDeletion, removeSessionFiles, type SessionFileDeps } from "./session-files";
import { deleteSession, type SessionDeletionMethodsDeps } from "./session-rpc";

/** How long a private chat waits for a window of MOSS Code to come back. */
export const PRIVATE_KEPT_MS = 60_000;

export interface PrivateChatsDeps {
  home: string;
  host: Pick<DurableSessionHost, "list" | "get" | "takeLeftPrivate" | "removeRecord"> & SessionDeletionMethodsDeps["host"];
  bots?: SessionDeletionMethodsDeps["bots"];
  clock: Clock;
  /** Whether a window of MOSS Code is connected now. */
  windowOpen(): boolean;
  files: Omit<SessionFileDeps, "home">;
  log?(line: string): void;
}

export class PrivateChats {
  #timer: ReturnType<Clock["setTimeout"]> | undefined;
  // Only the engine knows which link holds a private chat. A second phone or a desktop quit
  // must not close it. Nothing here survives the engine's existing startup cleanup.
  readonly #owner = new Map<string, string>();
  readonly #phones = new Map<string, { links: number; timer?: ReturnType<Clock["setTimeout"]> }>();
  constructor(private readonly o: PrivateChatsDeps) {}

  /** One lease per connection. The phone asks for its features again on reconnect. */
  hold(device: string, stream: NonNullable<MethodContext["stream"]>): void {
    const key = "private-chats";
    if (stream.follows.has(key)) return;
    const phone = this.#phones.get(device) ?? { links: 0 };
    if (phone.timer !== undefined) this.o.clock.clearTimeout(phone.timer);
    delete phone.timer;
    phone.links++;
    this.#phones.set(device, phone);
    stream.follows.set(key, () => {
      if (--phone.links === 0) this.#away(device);
    });
  }

  started(device: string, id: string): void {
    this.#owner.set(id, device);
    // The link may already have gone while the agent was starting.
    if (!this.#phones.get(device)?.links) this.#away(device);
  }

  /** The phone that started this private chat, or the one whose agent began it; none: a window of MOSS Code did. */
  startedOn(id: string): string | undefined {
    for (let at: string | undefined = id, n = 0; at !== undefined && n < 16; n++) {
      const device = this.#owner.get(at), v: ReturnType<DurableSessionHost["get"]> = this.o.host.get(at);
      if (device !== undefined) return device;
      at = v?.parent ?? (v?.startedBy?.kind === "session" ? v.startedBy.session : undefined);
    }
    return undefined;
  }

  #away(device: string): void {
    const phone = this.#phones.get(device) ?? { links: 0 };
    if (phone.timer !== undefined) return;
    this.#phones.set(device, phone);
    phone.timer = this.o.clock.setTimeout(() => {
      this.#phones.delete(device);
      for (const [id, owner] of this.#owner) if (owner === device) {
        void this.close(id, device).catch(() => this.o.log?.("A private chat could not be closed."));
      }
    }, PRIVATE_KEPT_MS);
  }

  /** One, or every one: gone for good. One that is gone already is fine. */
  async close(id?: string, device?: string): Promise<void> {
    const v = id === undefined ? undefined : this.o.host.get(id);
    if (v !== undefined && v.private !== true) throw new ContractError("refused", "Only a private chat is deleted as it is closed.");
    if (v !== undefined && this.#owner.get(v.id) !== device) throw new ContractError("refused", "Close this chat on the device that opened it.");
    const going = id === undefined ? this.o.host.list({ private: true }).filter((s) => s.private === true && this.#owner.get(s.id) === device).map((s) => s.id) : [id];
    let failed: unknown;
    for (const s of going) {
      // (Gone with another one already.)
      if (this.o.host.get(s) === undefined) { this.#owner.delete(s); continue; }
      try {
        await deleteSession({ ...this.o, now: () => this.o.clock.now(), openCard: () => { throw new Error("no card"); } }, s);
        this.#owner.delete(s);
      } catch (err) { failed ??= err; }
    }
    if (failed !== undefined) throw failed;
  }

  /** A window of MOSS Code is gone. */
  windowClosed(): void {
    if (this.#timer !== undefined || this.o.windowOpen() || !this.o.host.list({ private: true }).some((s) => s.private === true)) return;
    this.#timer = this.o.clock.setTimeout(() => {
      this.#timer = undefined;
      if (!this.o.windowOpen()) void this.close().catch((err: unknown) => this.o.log?.(`a private chat wasn't deleted: ${err instanceof Error ? err.message : String(err)}`));
    }, PRIVATE_KEPT_MS);
  }

  /** At the start: what the last engine left. Never throws; what couldn't be removed is on the deletions' journal, tried again at the next start. */
  async clearLeft(): Promise<void> {
    const left = this.o.host.takeLeftPrivate();
    if (left.length === 0) return;
    try {
      // What each record names is read before the record goes.
      const saved = await agentSessionsOf(this.o.home, left);
      const going = left.map((s) => ({ ...s, saved: saved.get(s.id) ?? [] }));
      journalSessionDeletion(this.o.home, going);
      for (const s of left) this.o.host.removeRecord(s);
      await removeSessionFiles({ home: this.o.home, ...this.o.files, ...(this.o.log === undefined ? {} : { log: this.o.log }) }, going);
    } catch (err) {
      this.o.log?.(`private chats of the last start: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  stop(): void {
    for (const phone of this.#phones.values()) if (phone.timer !== undefined) this.o.clock.clearTimeout(phone.timer);
    this.#phones.clear();
    if (this.#timer !== undefined) this.o.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  methods(): Record<string, MethodHandler> {
    const M = SESSIONS_METHODS.sessionClosePrivate;
    const features = SESSIONS_METHODS.sessionPhoneFeatures;
    return {
      [features.name]: handler(features, async (_, ctx) => {
        const user = requireUser(ctx, "resume a private chat");
        if (!isPhoneCaller(user) || !user.device || !ctx.stream) throw new ContractError("refused", "A phone connection is needed.");
        this.hold(user.device, ctx.stream);
        return {
          features: ["private", "terminals", "archive", "outside", "plugins", "toolPreview", "worktree", "indexApproval", "fileSearch", "libraryCreate", "designFile", "pluginLog", "talk", "deleteSession", "saveFile", "browserPoint", "browserDevice", "settingsFile", "account", "otherAgents", "onePicks", "pluginPanels", "deleteSideChats", ...(process.platform === "darwin" ? ["simulator", "simulatorInput"] : [])],
          privateChats: [...this.#owner].filter(([id, owner]) => owner === user.device && this.o.host.get(id)?.private === true).map(([id]) => id),
        };
      }),
      [M.name]: handler(M, async ({ id }, ctx) => {
        const user = requireUser(ctx, "close a private chat");
        if (isPhoneCaller(user) && (!user.device || !id)) throw new ContractError("refused", "Name a private chat on this phone.");
        await this.close(id, isPhoneCaller(user) ? user.device : undefined);
        return { ok: true as const };
      }),
    };
  }
}
