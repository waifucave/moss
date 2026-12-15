// The secret store's flushes wait on the disk off the JS thread, so the engine can be asked to stop while one is under
// way. The stop waits for the store's writes before it closes the stores and lets the lock go: a secret written just
// before the stop is on disk after it. The disk is made slow by the store's `beforeFlush` seam, armed once the engine is
// up. Throwaway home, a dummy value, the store's values in memory (never a keychain).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FileSecretStore } from "../src/auth/secret-store";
import { startDaemon } from "../src/daemon";
import { KeychainValues, memoryVault, MossSecretStore } from "../src/secrets/moss-secret-store";
import { privateWritesInFlight } from "../src/secrets/private-file";
import { SECRETS_INDEX_SEGMENTS } from "../src/secrets/secret-files";
import { withTempHome } from "./runtime-state/support";

test("a secret written just before the engine stops is on disk after it stops", async () => {
  await withTempHome(async (home) => {
    let slow = false;
    let flushing!: () => void;
    const flushStarted = new Promise<void>((r) => { flushing = r; });
    const vault = memoryVault();
    const contractSecrets = new MossSecretStore({
      home, values: new KeychainValues(vault), status: { backend: "memory", plaintext: false, state: "unlocked" },
      // One slow flush, the first after the engine is up (the item's index file): the stop comes while it waits.
      beforeFlush: async () => { if (!slow) return; slow = false; flushing(); await Bun.sleep(400); },
    });
    const daemon = await startDaemon({ home, secrets: new FileSecretStore(join(home, "test-secrets")), contractSecrets, agentProvider: null, links: false });
    const ref = { owner: { kind: "device" as const }, name: "probe:stop-drain" };
    slow = true;
    const written = contractSecrets.set(ref, "dummy123", { synced: false });
    await flushStarted;
    expect(privateWritesInFlight(home)).toBeGreaterThan(0);
    await daemon.stop();
    // Nothing is under way any more, and the store's index on disk holds the item (its value is in the memory vault).
    expect(privateWritesInFlight(home)).toBe(0);
    const index = JSON.parse(readFileSync(join(home, ...SECRETS_INDEX_SEGMENTS), "utf8")) as { items: Record<string, { ref: { name: string }; generation: number }> };
    expect(Object.values(index.items).filter((m) => m.ref.name === ref.name).map((m) => m.generation)).toEqual([1]);
    await written;
  });
});
