// A helper of lead L13's Linux keyring rows: the engine's flat-name store used on a desktop session (DISPLAY set) over a keyring nobody can
// unlock, through the engine's own asker with a short limit and the real read. Two uses in a row; prints one JSON line each (how long it took,
// what it said), and the asker's own lines (how many times the keyring was asked) go to the output as the engine writes them.
import { fileSecretsBackend } from "../../../src/secrets/file-backend";
import { defaultKeyringAsker } from "../../../src/secrets/moss-secret-store";
import { secretServiceState } from "../../../src/secrets/secret-service-state";

const service = "com.waifucave.moss.core.row-ask";
const store = fileSecretsBackend({
  home: process.env.MOSS_HOME!, service, os: "linux", moveFrom: null, log: (l) => console.log(`[log] ${l}`),
  keyringAsk: defaultKeyringAsker({ service, serviceState: () => secretServiceState(), limitMs: Number(process.argv[2] ?? 4000) }),
});
for (const which of ["first", "second"]) {
  const t0 = Date.now();
  let said = "answered";
  try { await store.get({ service, name: "row-dummy-key" }); } catch (e) { said = e instanceof Error ? e.message : String(e); }
  console.log(JSON.stringify({ use: which, ms: Date.now() - t0, said }));
}
process.exit(0);
