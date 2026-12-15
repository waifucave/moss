// A helper of lead L13's Linux keyring rows: where the secrets file's key would be kept on this computer, decided by the store's own choice
// (`chooseFileStore`), on the row's throwaway home. Prints one JSON line with how long the decision took and what it found, and a heartbeat
// line every two seconds while it waits (so a decision that never comes shows whether this process's timers still run).
import { chooseFileStore } from "../../../src/secrets/moss-secret-store";

const t0 = Date.now();
let beats = 0;
const heart = setInterval(() => console.log(`[child] waiting ${Date.now() - t0} ms, ${++beats} timer ticks`), 2000);
const c = await chooseFileStore({ home: process.env.MOSS_HOME!, service: "com.waifucave.moss.core.row-probe", os: "linux" });
clearInterval(heart);
console.log(JSON.stringify({ ms: Date.now() - t0, source: c.source, osStore: c.osStore ?? null, headless: c.headless ?? null, locked: c.locked ?? null }));
process.exit(0);
