// macOS runner only: MOSS's own Seatbelt profile for a bot's command, rendered by the product's builder
// (packages/core/src/fence/macos-profile.ts), for the rows that ask whether a sandboxed command can unmount a live folder.
// The bot may write its scratch folder (where the live folders are) and /tmp, as a session's command may.
//   bun native/mount/macos/ci/seatbelt.ts <scratch> <home> <moss home> <out.sb>
import { writeFileSync } from "node:fs";
import { macFenceProfile } from "../../../../packages/core/src/fence/macos-profile";

const [scratch, home, mossHome, out] = process.argv.slice(2);
if (!scratch || !home || !mossHome || !out) throw new Error("usage: seatbelt.ts <scratch> <home> <moss home> <out.sb>");
const profile = macFenceProfile({
  mossHome, home, perUserTemp: null,
  policy: {
    allowWrite: [scratch, "/private/tmp"],
    denyWrite: [mossHome], denyRead: [`${mossHome}/run`],
    closedDoors: ["open", "launchctl", "osascript"], blockedAddresses: [], network: "none",
  },
});
writeFileSync(out, profile);
console.log(`seatbelt: ${profile.split("\n").length} lines; file-unmount named: ${/file-unmount|file-mount/.test(profile)}`);
