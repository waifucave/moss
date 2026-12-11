// The panel's side of a tool call: the host half's request for this panel's session is run on the editor and answered;
// a request for another session is declined, so the host half can tell the model when no panel is open for its session.
import { ChannelTooLarge, type PanelChannel } from "./channel";
import type { PanelReply, PanelRequest } from "../shared/protocol";

/** Answers the host half's requests: the one for this panel's session is run on the editor; any other is declined. */
export function answerRequests(o: {
  channel: PanelChannel;
  session: string | undefined;
  peer: string;
  run(req: PanelRequest): Promise<PanelReply>;
  /** Told when a request starts and ends, so the panel can be kept awake while a long one runs. */
  busy?(working: boolean): void;
}): () => void {
  return o.channel.onRequest((req, call) => {
    void (async () => {
      if (o.session === undefined || call?.session !== o.session) {
        await o.channel.request("decline", { id: req.id, peer: o.peer }).catch(() => {});
        return;
      }
      // Only the panel whose claim the host half takes first runs it (two windows on one session both hear it).
      const claimed = await o.channel.request<boolean>("ack", { id: req.id, peer: o.peer }).catch(() => false);
      if (claimed !== true) return;
      o.busy?.(true);
      const reply = await o.run(req).finally(() => o.busy?.(false));
      try {
        await o.channel.request("reply", { id: req.id, reply });
      } catch (err) {
        const message = err instanceof ChannelTooLarge ? err.message : err instanceof Error ? err.message : String(err);
        await o.channel.request("reply", { id: req.id, reply: { ok: false, error: { message, code: "too_large" } } }).catch(() => {});
      }
    })();
  });
}
