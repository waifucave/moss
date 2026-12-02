// macOS runner only: MOSS's own Seatbelt profile for a bot's command, rendered by the product's builder (packages/core/src/fence/macos-profile.ts)
// with the given folders as the write roots (the same call the live Seatbelt rows make), dummy folders only.
//   bun spikes/mac-socket-volume/seatbelt.ts <home> <moss home> <temp> <out.sb> <write root>...
import { writeFileSync } from "node:fs";
import { MossFence } from "../../packages/core/src/fence/fence";
import { macFenceProfile } from "../../packages/core/src/fence/macos-profile";
import { callerPlaces } from "../../packages/core/src/fence/per-caller";

const [home, mossHome, temp, out, ...roots] = process.argv.slice(2);
if (!home || !mossHome || !temp || !out || roots.length === 0) throw new Error("usage: seatbelt.ts <home> <moss home> <temp> <out.sb> <write root>...");
const fence = new MossFence({ os: "macos", home, mossHome, temp });
const ctx = fence.contextFor({ kind: "session", sessionId: "s_spike", sessionKind: "bot", bot: "luna" } as never);
const policy = fence.policy(ctx);
const profile = macFenceProfile({ mossHome, home, perUserTemp: null, caller: callerPlaces(mossHome, "macos", ctx), policy: { ...policy, allowWrite: [...roots] } });
writeFileSync(out, profile);
console.log(`seatbelt: ${profile.split("\n").length} lines, write roots ${roots.join(" ")}; file-unmount named: ${/file-unmount|file-mount/.test(profile)}`);
