// `moss ping` (`session.ping`): what a ping's receiver is told of when it is to be read, and what its sender is answered.
import { z } from "zod";
import { ComputerName, SessionId } from "./common";
import { utf16 } from "./strings";

/** `wait`: it starts a turn of its own, after a running one. `now`: it joins the running turn. */
export const PingWhen = z.enum(["wait", "now"]);
export type PingWhen = z.infer<typeof PingWhen>;

const Target = z.object({ id: SessionId, kind: z.enum(["bot", "session"]), name: utf16(200), computer: ComputerName });
export type PingTarget = z.infer<typeof Target>;

export const PingResult = z.object({
  /** `several`: the name fits more than one (`targets`), and nothing was sent. `started`: it began a turn. `joined`: it joined the running one. `queued`: it
   *  waits for the running turn's end. `waiting`: its computer can't be reached now, and it arrives when that is back. */
  state: z.enum(["started", "joined", "queued", "waiting", "several"]),
  targets: z.array(Target).min(1).max(20),
});
export type PingResult = z.infer<typeof PingResult>;
