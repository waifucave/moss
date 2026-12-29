// The private chats of MOSS Code's window (`SessionView.private`), as the app knows them: nobody else keeps one, so an update or a restart of the app asks
// before it takes one along. Closing the window or quitting deletes them without a question: that is what the person chose them for.
//
// The app only asks the engine to delete them, and never holds a person up for it: an engine that knows no such chats isn't asked, one that doesn't answer is
// waited for `CLOSE_MS` at most. What it couldn't be told goes all the same: the engine deletes them a minute after the last window is gone, and at its own next
// start (`packages/core/src/deletion/private-chats.ts`). The app asks again too, on its next connection or as it quits.
import type { DaemonClient } from "./protocol/client";

export const CLOSE_MS = 5_000;

type Client = Pick<DaemonClient, "request">;

export class PrivateChatsHere {
  readonly #open = new Set<string>();
  #known = false;
  /** Some may be there that no window shows: an earlier run's, or those the engine couldn't be told about. */
  #left = true;

  constructor(private readonly o: { log(line: string): void; changed(): void }) {}

  /** Whether the engine now connected has them at all. */
  get known(): boolean { return this.#known; }
  get size(): number { return this.#open.size; }
  get ids(): string[] { return [...this.#open]; }

  hear(id: string): void {
    if (this.#open.has(id)) return;
    this.#open.add(id);
    this.o.changed();
  }

  gone(id: string): void { if (this.#open.delete(id)) this.o.changed(); }

  /** A connection to the engine is there: what was left goes now, unless the person has one open. */
  connected(client: Client, known: boolean): void {
    this.#known = known;
    if (this.#open.size === 0 && this.#left) void this.end(client);
  }

  /** Deletes every one: the window closes, or the app quits. Never throws. */
  async end(client: Client | undefined): Promise<void> {
    if (client === undefined || !this.#known || (this.#open.size === 0 && !this.#left)) return;
    const going = [...this.#open];
    this.#left = false;
    try {
      await client.request("session.closePrivate", {}, CLOSE_MS);
    } catch {
      this.#left = true;
      this.o.log("unsaved: the engine could not be told that the private chats are closed");
    }
    for (const id of going) this.#open.delete(id);
    this.o.changed();
  }
}
