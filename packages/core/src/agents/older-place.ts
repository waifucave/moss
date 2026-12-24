import { ContractError } from "../contracts/common";

/** That environment's MOSS doesn't know the question yet. */
export class OlderPlace extends ContractError {}

/** What an environment says of a question over the link that it doesn't know. */
export const NOT_ASKED = "not a question about where a session starts";

/** What an environment says of a call that its own list (`LIVES`) doesn't carry: the asking one's MOSS is newer. */
export const NOT_CARRIED = "not something done to a session kept elsewhere";
