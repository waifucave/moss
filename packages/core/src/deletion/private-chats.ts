// Private chats (`SessionView.private`; the owner, 2026-12-24): one is deleted when the person closes it, and never outlives the window it was
// written in. The engine does it, so that nothing of it stays when a window or the engine crashes:
//
// * its tab is closed, or MOSS Code quits: at once (`session.closePrivate`, which the window asks for);
// * the last window of MOSS Code is gone: after a minute, since a connection that breaks for a moment comes back to the same open chat;
// * the engine starts: at once, before anything is opened (`DurableSessionHost.takeLeftPrivate`: such a chat isn't opened again).
//
// It goes as any session the person deletes does (`session-rpc.ts`), without the card: closing it is the person's own press, and its window asks.
import { SESSIONS_METHODS } from "@waifucave/moss-protocol";
import type { Clock } from "../contracts/clock";
import { ContractError } from "../contracts/common";
import { requireUser } from "../rpc/handler";
import { handler, type MethodHandler } from "../devices/rpc";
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
  constructor(private readonly o: PrivateChatsDeps) {}

  /** One, or every one: gone for good. One that is gone already is fine. */
  async close(id?: string): Promise<void> {
    const v = id === undefined ? undefined : this.o.host.get(id);
    if (v !== undefined && v.private !== true) throw new ContractError("refused", "Only a private chat is deleted as it is closed.");
    const going = id === undefined ? this.o.host.list({ private: true }).filter((s) => s.private === true).map((s) => s.id) : v === undefined ? [] : [id];
    let failed: unknown;
    for (const s of going) {
      // (Gone with another one already.)
      if (this.o.host.get(s) === undefined) continue;
      try { await deleteSession({ ...this.o, now: () => this.o.clock.now(), openCard: () => { throw new Error("no card"); } }, s); } catch (err) { failed ??= err; }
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
    if (this.#timer !== undefined) this.o.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  methods(): Record<string, MethodHandler> {
    const M = SESSIONS_METHODS.sessionClosePrivate;
    return { [M.name]: handler(M, async ({ id }, ctx) => { requireUser(ctx, "close a private chat"); await this.close(id); return { ok: true as const }; }) };
  }
}
