// A helper of lead L13's Linux keyring rows: the engine's own flat-name secret store, opened the way the terminal's commands open it
// (`new KeychainSecretStore()` over this home's secrets file), in a process of its own on the row's throwaway home. `set <name> <value>`
// saves a dummy value; `get <name>` prints `present` or `absent` (never the value), or the store's own refusal.
import { KeychainSecretStore } from "../../../src/auth/secret-store";

const [op, name, value] = process.argv.slice(2);
const store = new KeychainSecretStore();
try {
  if (op === "set") { await store.set(name!, value!); console.log("saved"); }
  else if (op === "get") { console.log((await store.get(name!)) === null ? "absent" : "present"); }
  else console.log(`unknown op ${op}`);
} catch (e) {
  console.log(`refused: ${e instanceof Error ? e.message : String(e)}`);
}
process.exit(0);
