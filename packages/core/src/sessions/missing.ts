// A session that isn't in the engine's list is gone, or it is there and can't be read now: the drive refused its folder's list, its record or its log,
// or it needs a newer MOSS. `DurableSessionHost.unsure` is the one place that tells the two apart, and it is asked before anything of a missing
// session is deleted or given up, and before another environment or the person is told that it is gone. What the person deleted is gone, whatever
// the drive says.
import { ContractError } from "../contracts/common";

/** `of`: whose it would be (a bot's, or none's), where that is known: then only that folder counts. */
export interface TellsMissing { unsure?(id: string, of?: { bot: string | undefined }): boolean }

/** What is said of a session that isn't in the list: `busy` (asked again later, never final) while it may be here all the same, else that there is none. */
export function missing(host: TellsMissing, id: string, none = `no session ${id}`): ContractError {
  return host.unsure?.(id) === true ? new ContractError("busy", `Session ${id} can't be read on this environment now. Try again in a moment.`) : new ContractError("not_found", none);
}
