// The faster modes an account's plan decides (the Codex tiers): `models.list` offers an account-listed mode only where the
// account's own model list, read on demand through `AccountTierLists`, shows its tier.
import { afterEach, describe, expect, test } from "bun:test";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import type { ModelCatalogResult } from "@waifucave/clover-provider-runtime";
import { AccountTierLists, ACCOUNT_TIERS_FAILED_RETRY_MS, ACCOUNT_TIERS_TTL_MS, accountListedProviders, tiersOf } from "../../../src/runtime-sdk/model-plugins/account-tiers";
import { installAccountTiers, listModels } from "../../../src/runtime-sdk/models-list";
import { setLocalServers } from "../../../src/runtime-sdk/model-plugins/local-servers";

const catalog = loadCatalog();
const listing = (tiers: Record<string, string[]>): ModelCatalogResult => ({ models: Object.entries(tiers).map(([id, serviceTiers]) => ({ id, serviceTiers })), partial: false, cached: false, warnings: [] });

afterEach(() => installAccountTiers(undefined));

describe("the account tier lists", () => {
  test("providers with account-listed modes or a live-only account catalogue are asked", () => {
    expect(accountListedProviders(catalog)).toEqual(["codex-oauth", "siliconflow-cn"]);
    expect([...tiersOf({ models: [{ id: "vendor/chat" }, { id: "vendor/embedding" }], partial: false, cached: false, warnings: [] }, "siliconflow-cn").keys()]).toEqual(["vendor/chat"]);
  });

  test("a list is read once while fresh, again once stale; no sign-in or a failed read is no answer", async () => {
    let now = 1_000;
    let calls = 0;
    let answer: ModelCatalogResult | undefined | "throw" = listing({ "gpt-6.2-sol": ["priority"] });
    const lists = new AccountTierLists({
      providers: () => ["codex-oauth"],
      list: async () => {
        calls++;
        if (answer === "throw") throw new Error("offline");
        return answer;
      },
      now: () => now,
    });
    expect(lists.read("codex-oauth")).toBeUndefined();
    await lists.refresh();
    await lists.refresh();
    expect(calls).toBe(1);
    expect([...lists.read("codex-oauth")!.get("gpt-6.2-sol")!]).toEqual(["priority"]);
    now += ACCOUNT_TIERS_TTL_MS + 1;
    expect(lists.read("codex-oauth")).toBeUndefined();
    answer = "throw";
    await lists.refresh();
    expect(lists.read("codex-oauth")).toBeUndefined();
    expect(calls).toBe(2);
    // A failed read is remembered a while: the next asks don't wait on it again.
    await lists.refresh();
    now += ACCOUNT_TIERS_FAILED_RETRY_MS - 1;
    await lists.refresh();
    expect(calls).toBe(2);
    now += 2;
    answer = undefined;
    await lists.refresh();
    expect(lists.read("codex-oauth")).toBeUndefined();
    expect(calls).toBe(3);
  });

  test("junk in a discovery answer is left out", () => {
    const tiers = tiersOf({ models: [{ id: "a", serviceTiers: ["priority", "", 3 as unknown as string] }, { id: "b" }], partial: false, cached: false, warnings: [] });
    expect([...tiers.get("a")!]).toEqual(["priority"]);
    expect(tiers.has("b")).toBe(false);
  });

  test("models.list asks the lists first, and offers a Codex mode only where its tier is shown", async () => {
    setLocalServers(undefined);
    const everyProvider = new Set(catalog.providers.map((p) => p.id));
    const lists = new AccountTierLists({ providers: () => ["codex-oauth"], list: async () => listing({ "gpt-6.2-sol": ["priority", "ultrafast"], "gpt-6-luna": [] }) });
    installAccountTiers(lists);
    const ids = (await listModels({ signedIn: () => everyProvider, catalog: () => catalog }, {})).models.map((m) => m.id);
    expect(ids).toContain("codex-oauth/gpt-6.2-sol-fast");
    expect(ids).toContain("codex-oauth/gpt-6.2-sol-ultrafast");
    expect(ids).not.toContain("codex-oauth/gpt-6-luna-fast");
    // The API's own modes need no account list.
    expect(ids).toContain("openai/gpt-6-luna-fast");
  });
});
