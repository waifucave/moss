// A password a phone sealed (native/phone-core/src/unlock.rs, its own fixture) opens with this environment's key, for the card it was typed on alone.
import { expect, test } from "bun:test";
import { openPassword } from "../../src/approvals/unlock-card";
import { BoxKey } from "../../src/identity/box-key";
import fixture from "../../../../native/phone-core/tests/fixtures/unlock-sealed.json";

test("it opens what the phones seal", async () => {
  const raw = Buffer.from(fixture.private, "hex").toString("base64");
  const box = await BoxKey.loadOrCreate({ get: async () => ({ value: { reveal: () => raw } }), set: async () => {} } as never);
  expect(box.publicKeyBase64Url).toBe(fixture.key);
  expect(openPassword(box, fixture.ask, fixture.sealed)).toBe(fixture.password);
  expect(openPassword(box, "f".repeat(24), fixture.sealed)).toBeUndefined();
});
