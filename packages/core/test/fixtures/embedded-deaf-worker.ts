// The garbling Worker (`embedded-garble-worker.ts`) whose engine also hears nothing on its input once the turn has begun: the wrapper's
// interrupt, sent as it leaves the turn, never reaches it, and it runs on until the host ends it.
import "./embedded-deaf";
import "./embedded-garble-worker";
