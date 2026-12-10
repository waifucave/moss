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
}): () => void {
  return o.channel.onRequest((req, call) => {
    void (async () => {
      if (o.session === undefined || call?.session !== o.session) {
        await o.channel.request("decline", { id: req.id, peer: o.peer }).catch(() => {});
        return;
      }
      await o.channel.request("ack", { id: req.id }).catch(() => {});
      const reply = await o.run(req);
      try {
        await o.channel.request("reply", { id: req.id, reply });
      } catch (err) {
        const message = err instanceof ChannelTooLarge ? err.message : err instanceof Error ? err.message : String(err);
        await o.channel.request("reply", { id: req.id, reply: { ok: false, error: { message, code: "too_large" } } }).catch(() => {});
      }
    })();
  });
}
