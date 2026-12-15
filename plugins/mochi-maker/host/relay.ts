// The host half's side of the link to the panels. A tool call arrives with the session it is for, which the host half's
// own code never sees; the core attaches it to a `ui.send` made while the call is served (the panels hear it as the
// message's `call.session`). So the host half sends each request to every open panel, and only the panel whose session
// is the call's takes it: it answers `ack`, runs the request and sends the reply. A panel for another session answers
// `decline`. When no panel is open, or every open panel declined, or none answered in time, the call fails with NO_PANEL.
import { NO_PANEL, REQUEST_EVENT, type PanelReply, type PanelRequest, type ToolName } from "../shared/protocol";

export class NoPanelError extends Error {
  constructor() {
    super(NO_PANEL);
    this.name = "NoPanelError";
  }
}

interface Pending {
  resolve(reply: PanelReply): void;
  reject(err: Error): void;
  declined: Set<string>;
  acked: boolean;
  /** The panel that took the request. */
  ackedBy?: string;
  replyMs: number;
  timer: ReturnType<typeof setTimeout>;
}

export interface RelayOptions {
  /** Sends one message to the panels, inside the tool call being served (`api.ui.send`). */
  send(event: string, data: unknown): void;
  /** How long a request waits for any panel to take it. */
  ackMs?: number;
  /** How long a request waits for its reply once taken, by default. */
  replyMs?: number;
  newId?: () => string;
}

export const ACK_MS = 3000;
export const REPLY_MS = 120_000;

export class PanelRelay {
  private readonly peers = new Set<string>();
  private readonly pending = new Map<string, Pending>();
  private seq = 0;

  constructor(private readonly o: RelayOptions) {}

  register(peer: string): void {
    this.peers.add(peer);
  }

  unregister(peer: string): void {
    this.peers.delete(peer);
    for (const [id, p] of this.pending) {
      // A panel that closes after it took a request will never answer it.
      if (p.acked && p.ackedBy === peer) p.reject(new Error("The Mochi Maker panel was closed."));
      else this.checkAllDeclined(id, p);
    }
  }

  get open(): number {
    return this.peers.size;
  }

  /** Runs one tool in the panel open for the call's session. */
  ask(tool: ToolName, args: unknown, replyMs: number = this.o.replyMs ?? REPLY_MS): Promise<PanelReply> {
    if (this.peers.size === 0) return Promise.reject(new NoPanelError());
    const id = this.o.newId?.() ?? `r${Date.now().toString(36)}${(this.seq++).toString(36)}`;
    return new Promise<PanelReply>((resolve, reject) => {
      const finish = (fn: () => void) => {
        const p = this.pending.get(id);
        if (p === undefined) return;
        clearTimeout(p.timer);
        this.pending.delete(id);
        fn();
      };
      const pending: Pending = {
        resolve: (r) => finish(() => resolve(r)),
        reject: (e) => finish(() => reject(e)),
        declined: new Set(),
        acked: false,
        replyMs,
        timer: setTimeout(() => pending.reject(new NoPanelError()), this.o.ackMs ?? ACK_MS),
      };
      this.pending.set(id, pending);
      const request: PanelRequest = { id, tool, args };
      try {
        this.o.send(REQUEST_EVENT, request);
      } catch (err) {
        pending.reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
    });
  }

  /** A panel claims the request: the first claim is the call's session's panel and gets `true`, and its time to answer starts
   *  now; a second panel for the same session (another window) gets `false` and must not run it. */
  ack(id: string, peer: string): boolean {
    const p = this.pending.get(id);
    if (p === undefined) return false;
    if (p.acked) return p.ackedBy === peer;
    p.acked = true;
    p.ackedBy = peer;
    clearTimeout(p.timer);
    p.timer = setTimeout(() => p.reject(new Error("The Mochi Maker panel did not answer in time.")), p.replyMs);
    return true;
  }

  decline(id: string, peer: string): void {
    const p = this.pending.get(id);
    if (p === undefined) return;
    p.declined.add(peer);
    this.checkAllDeclined(id, p);
  }

  reply(id: string, reply: PanelReply): void {
    this.pending.get(id)?.resolve(reply);
  }

  private checkAllDeclined(_id: string, p: Pending): void {
    if (p.acked) return;
    if (this.peers.size === 0 || [...this.peers].every((peer) => p.declined.has(peer))) p.reject(new NoPanelError());
  }
}
