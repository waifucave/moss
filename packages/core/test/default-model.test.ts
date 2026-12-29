import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { catalogFromModelPlugins, loadCatalog, type ModelEntry } from "@waifucave/clover-provider-catalog";
import { defaultEffortFor, effectiveDefault, isWeak, LEGACY_DEFAULT_MODEL, NO_DEFAULT_MODEL_REASON, NO_RECOMMENDED_DEFAULT_REASON, noDefaultModelReason, onlyWeakFamilies, setNoDefaultModelContext, providerOfTag, recommended, recommendedFor, recommendedModel, settledDefault, setupMissing } from "../src/default-model";
import { choicesOf, FAMILY_DEFAULTS } from "../src/runtime-sdk/model-plugins/family-defaults";
import { toolsRefusedFor } from "../src/runtime-sdk/provider-selection";
import { mapGoogleEffort } from "@waifucave/clover-provider-runtime";
import { BUNDLED_CHILDREN_DIR, modelPluginFolder, modelPluginId } from "../src/runtime-sdk/model-plugins/bundled";

const catalog = loadCatalog();

test("the sentences of a turn with no model are the ones the windows know in other languages", async () => {
  const { strings } = await import("../../plugin-sdk/src/ui/locales/en.json");
  expect([strings["moss.kit.failure.no_default_model"], strings["moss.kit.failure.no_recommended_default"]]).toEqual([NO_DEFAULT_MODEL_REASON, NO_RECOMMENDED_DEFAULT_REASON]);
});
const rec = (p: string) => recommended(catalog, p);
const recM = (p: string) => recommendedModel(catalog, p);

describe("the recommended default: the family's one default, as the provider serves it", () => {
  test("the owner's: Claude Opus 5.6 at medium (2026-12-23; Opus 5.5 where a provider doesn't serve it), GPT-6.2 Sol at medium", () => {
    expect(rec("anthropic")).toEqual({ model: "anthropic/claude-opus-5-6", effort: "medium" });
    const older = { families: catalog.families, models: catalog.models.filter((m) => m.canonicalModelId !== "claude-opus-5.6") };
    expect(recommended(older, "anthropic")).toEqual({ model: "anthropic/claude-opus-5-5", effort: "medium" });
    expect(rec("console")?.effort).toBe("medium");
    expect(catalog.models.find((m) => m.key === recM("console"))?.canonicalModelId).toBe("claude-opus-5.6");
    for (const p of ["codex-oauth", "openai"]) {
      expect(catalog.models.find((m) => m.key === recM(p))?.canonicalModelId).toBe("gpt-6.2-sol");
      expect(rec(p)?.effort).toBe("medium");
    }
  });
  test("every family default names a model the catalog has, and a family's vendors serve it or recommend nothing", () => {
    for (const [family, entry] of Object.entries(FAMILY_DEFAULTS)) {
      expect(catalog.families!.some((f) => f.id === family)).toBe(true);
      for (const def of choicesOf(entry)) expect({ family, model: def.model, known: catalog.models.some((m) => m.canonicalModelId === def.model) }).toEqual({ family, model: def.model, known: true });
    }
  });
  test("a weak model is never a default: every family default is strong or medium on each vendor row that serves it (2026-11-24)", () => {
    for (const [family, entry] of Object.entries(FAMILY_DEFAULTS)) {
      for (const def of choicesOf(entry)) {
        const served = catalog.models.filter((m) => m.canonicalModelId === def.model && (catalog.families!.find((f) => f.id === family)!.vendorProviders ?? []).includes(m.providerId));
        expect({ family, model: def.model, served: served.length > 0 }).toEqual({ family, model: def.model, served: true });
        for (const m of served) expect({ key: m.key, weak: isWeak(m) }).toEqual({ key: m.key, weak: false });
      }
    }
  });
  test("a family whose every model is weak (Gemma, Llama) declares no default, so its vendors recommend nothing there", () => {
    expect(FAMILY_DEFAULTS.gemma).toBeUndefined();
    expect(FAMILY_DEFAULTS.llama).toBeUndefined();
    expect(rec("deepinfra")).toBeUndefined(); // deepinfra is a vendor of llama only
    expect(catalog.models.find((m) => m.key === recM("google"))?.canonicalModelId).toBe("gemini-4-hydrogen"); // google serves gemini and gemma (agent SDK 0.0.85: Hydrogen)
  });
  test("every provider that serves a non-weak model of a family recommends one for it (the controller's ruling, 2026-11-24: a catalog refresh cannot silently drop a provider's default)", () => {
    const holes: string[] = [];
    for (const family of catalog.families ?? []) {
      if (FAMILY_DEFAULTS[family.id] === undefined) continue;
      for (const p of family.vendorProviders ?? []) {
        const runnable = catalog.models.some((m) => m.providerId === p && m.modelFamily === family.id
          && m.status !== "blocked" && m.status !== "deprecated" && !toolsRefusedFor(m) && !isWeak(m));
        if (runnable && recommendedFor(catalog, p, family.id) === undefined) holes.push(`${family.id} on ${p}`);
      }
    }
    expect(holes).toEqual([]);
  });
  test("Vertex's Gemini: Hydrogen with no effort, as Google's (agent SDK 0.0.86 carries vertex/gemini-4-hydrogen); 3.8 Flash at medium stays the fallback where Hydrogen isn't served", () => {
    expect(recommendedFor(catalog, "vertex", "gemini")).toEqual({ model: "vertex/gemini-4-hydrogen" });
    expect(rec("vertex")).toEqual({ model: "vertex/gemini-4-hydrogen" });
    expect(recommendedFor(catalog, "google", "gemini")).toEqual({ model: "google/gemini-4-hydrogen" });
    // A provider without Hydrogen (its row taken away here) takes the fallback.
    const noHydrogen = { families: catalog.families, models: catalog.models.filter((m) => m.key !== "vertex/gemini-4-hydrogen") };
    expect(recommendedFor(noHydrogen, "vertex", "gemini")).toEqual({ model: "vertex/gemini-3.8-flash", effort: "medium" });
    // A weak fallback is never chosen: with 3.8 Flash reclassed weak too, Vertex recommends nothing for Gemini.
    const weakFlash = { families: catalog.families, models: noHydrogen.models.map((m) => (m.key === "vertex/gemini-3.8-flash" ? { ...m, strength: "weak" as const } : m)) };
    expect(recommendedFor(weakFlash, "vertex", "gemini")).toBeUndefined();
  });
  test("what is sent for Gemini (agent SDK 0.0.86 sends each row's thinking control in its declared form): Hydrogen as the default, no effort, no thinkingConfig; 3.8 Flash at medium, the level MEDIUM, never a budget", () => {
    for (const provider of ["google", "vertex"]) {
      const def = rec(provider)!;
      expect(def.effort).toBeUndefined();
      expect(defaultEffortFor(catalog, def.model)).toBeUndefined();
      const hydrogen = catalog.models.find((m) => m.key === def.model)!;
      // No effort: the adapter makes no thinking control, so the request carries no `thinkingConfig`. Checked 2026-11-24
      // that nothing fills one in: the runtime sends no effort for a session with none (agent SDK `engine.ts`
      // `planEffort`, the row's `defaultEffort` applies only on a per-message-effort model), and MOSS maps an implicit
      // effort only when one is wanted (`implicitEffortFor`).
      expect(mapGoogleEffort(undefined, hydrogen).ok).toBe(false);
      // A person who picks an effort for Hydrogen gets the named level (the form Google and Vertex document).
      expect(mapGoogleEffort("medium", hydrogen)).toEqual({ ok: true, value: { thinkingLevel: "MEDIUM" } });
      const flash = catalog.models.find((m) => m.key === `${provider}/gemini-3.8-flash`)!;
      expect(mapGoogleEffort("medium", flash)).toEqual({ ok: true, value: { thinkingLevel: "MEDIUM" } });
    }
    expect(recommendedFor(catalog, "google-openai", "gemini")?.effort).toBeUndefined();
    // The request body itself (the whole generationConfig, no budget key anywhere) is the agent SDK's test:
    // packages/provider-runtime/src/adapters/google/thinking-forms.test.ts.
  });
  test("a weak row is never recommended, whatever the table says; a row with no class is weak", () => {
    const named = choicesOf(FAMILY_DEFAULTS.claude!).map((c) => c.model);
    const weakCatalog = { families: catalog.families, models: catalog.models.map((m) => (named.includes(m.canonicalModelId ?? "") ? { ...m, strength: "weak" as const } : m)) };
    expect(recommended(weakCatalog, "anthropic")).toBeUndefined();
    expect(isWeak({})).toBe(true);
    expect(isWeak({ strength: "medium" })).toBe(false);
  });
  test("the catalog the engine runs on (built from the bundled model plugins) keeps each row's class, so the weak rule does not drop real defaults", async () => {
    const inputs = await Promise.all(["anthropic", "openai", "google", "deepseek", "deepinfra"].map(async (id) => {
      const dir = join(BUNDLED_CHILDREN_DIR, modelPluginFolder(id));
      const manifest = (await Bun.file(join(dir, "moss.json")).json()) as { contributes: { models: ModelEntry[] } };
      return { pluginId: modelPluginId(id), entry: manifest.contributes.models[0]!, catalog: await Bun.file(join(dir, "catalog.json")).json(), trusted: true };
    }));
    const built = catalogFromModelPlugins(inputs, { families: catalog.families, catalogVersion: "default-model-test" }).catalog;
    expect(built.models.find((m) => m.key === "anthropic/claude-opus-5-6")?.strength).toBe("strong");
    expect(recommended(built, "anthropic")).toEqual({ model: "anthropic/claude-opus-5-6", effort: "medium" });
    expect(recommended(built, "google")?.model).toBe("google/gemini-4-hydrogen");
    expect(recommended(built, "deepseek")?.model).toBeDefined();
    expect(recommended(built, "deepinfra")).toBeUndefined(); // Llama, whose vendors serve only weak models
  });
  test("a home whose only providers serve weak models (DeepInfra, Together: Llama) gets its own plain sentence; an aggregator or none gets the general one (2026-11-24)", () => {
    expect(onlyWeakFamilies(catalog, new Set(["deepinfra"]))).toBe(true);
    expect(onlyWeakFamilies(catalog, new Set(["together"]))).toBe(true);
    expect(onlyWeakFamilies(catalog, new Set(["deepinfra", "anthropic"]))).toBe(false);
    expect(onlyWeakFamilies(catalog, new Set(["openrouter"]))).toBe(false);
    expect(onlyWeakFamilies(catalog, new Set())).toBe(false);
    try {
      setNoDefaultModelContext(() => ({ catalog, present: new Set(["deepinfra"]) }));
      expect(noDefaultModelReason()).toBe(NO_RECOMMENDED_DEFAULT_REASON);
      expect(NO_RECOMMENDED_DEFAULT_REASON).toMatch(/not recommended as a default/);
      expect(NO_RECOMMENDED_DEFAULT_REASON).toMatch(/still pick one/);
      setNoDefaultModelContext(() => ({ catalog, present: new Set() }));
      expect(noDefaultModelReason()).toBe(NO_DEFAULT_MODEL_REASON);
    } finally {
      setNoDefaultModelContext(undefined);
    }
  });
  test("a declared effort is one the family's vendor rows take (2026-11-24: a declaration no row takes was silently dropped)", () => {
    for (const [family, def] of Object.entries(FAMILY_DEFAULTS)) {
      if (def.effort === undefined) continue;
      const vendors = catalog.families!.find((f) => f.id === family)!.vendorProviders ?? [];
      const takes = catalog.models.some((m) => m.canonicalModelId === def.model && vendors.includes(m.providerId) && (m.reasoning?.efforts ?? []).includes(def.effort!));
      expect({ family, effort: def.effort, takes }).toEqual({ family, effort: def.effort, takes: true });
    }
    expect(rec("deepseek")).toEqual({ model: "deepseek/deepseek-v4-pro", effort: "high" });
    expect(rec("mistral")?.effort).toBeUndefined(); // Large 3's row takes no effort, and none is declared
  });
  test("a picked model starts with its family's effort only when it is the family's default", () => {
    expect(defaultEffortFor(catalog, recM("anthropic")!)).toBe("medium");
    expect(defaultEffortFor(catalog, "anthropic/claude-sonnet-5-5")).toBeUndefined();
  });
  test("an aggregator that is no family's vendor recommends nothing", () => {
    const vendors = new Set(catalog.families!.flatMap((f) => f.vendorProviders ?? []));
    const aggregator = catalog.providers.find((p) => !vendors.has(p.id) && catalog.models.some((m) => m.providerId === p.id));
    expect(aggregator).toBeDefined();
    expect(rec(aggregator!.id)).toBeUndefined();
    expect(rec("openrouter")).toBeUndefined();
  });
});

describe("effectiveDefault", () => {
  test("a provider whose only model is weak and that is all the person has gives it as the default; beside another it recommends nothing", () => {
    const none = (): undefined => undefined;
    const own = { model: "moss-cloud/claude-haiku-5-5", effort: "high" };
    expect(effectiveDefault(undefined, new Set(["moss-cloud"]), none)).toEqual({ ...own, source: "computed" });
    expect(settledDefault(undefined, { present: new Set(["moss-cloud"]), complete: true }, none)).toEqual({ kind: "write", ...own });
    expect(effectiveDefault(undefined, new Set(["moss-cloud", "groq"]), none)).toEqual({});
    // Another provider taken away again: what is left is all they have.
    expect(settledDefault("groq/x", { present: new Set(["moss-cloud"]), complete: true }, none, new Set(["groq"]))).toEqual({ kind: "write", ...own });
    expect(settledDefault("groq/x", { present: new Set(["groq", "moss-cloud"]), complete: true }, none)).toBeUndefined();
  });
  const two = new Set(["anthropic", "openai"]);
  test("a fresh home with no provider has no default", () => {
    expect(effectiveDefault(undefined, new Set(), rec)).toEqual({});
    expect(setupMissing(new Set(), {})).toEqual(["provider", "model"]);
  });
  test("one provider and nothing named: its recommended model, computed", () => {
    expect(effectiveDefault(undefined, new Set(["anthropic"]), rec)).toEqual({ model: recM("anthropic")!, source: "computed", effort: "medium" });
  });
  test("several providers use the first recommendation in setup order, regardless of probe order", () => {
    const a = effectiveDefault(undefined, two, rec);
    expect(a).toEqual({ ...rec("anthropic")!, source: "computed" });
    expect(effectiveDefault(undefined, new Set(["openai", "anthropic"]), rec)).toEqual(a);
    expect(effectiveDefault(undefined, new Set(["openrouter", "anthropic"]), rec)).toEqual(a);
    expect(setupMissing(two, a)).toEqual([]);
  });
  test("a named model whose provider the person has is kept, whatever else is added", () => {
    expect(effectiveDefault("openai/gpt-4.1", two, rec)).toEqual({ model: "openai/gpt-4.1", source: "chosen" });
  });
  test("an older build's written default with no credential for its provider counts as none", () => {
    expect(effectiveDefault("codex-oauth/gpt-5.6-sol", two, rec)).toEqual({ ...rec("anthropic")!, source: "computed" });
    expect(effectiveDefault("codex-oauth/gpt-5.6-sol", new Set(["anthropic"]), rec)).toEqual({ model: recM("anthropic")!, source: "computed", effort: "medium" });
  });
  test("an aggregator alone recommends nothing: the person picks", () => {
    const vendors = new Set(catalog.families!.flatMap((f) => f.vendorProviders ?? []));
    const agg = catalog.providers.find((p) => !vendors.has(p.id) && catalog.models.some((m) => m.providerId === p.id))!.id;
    expect(effectiveDefault(undefined, new Set([agg]), rec)).toEqual({});
  });
  test("a named model whose provider a complete read didn't see is kept on disk, signed out: no default, not ready", () => {
    const a = effectiveDefault("openai/gpt-4.1", new Set(["anthropic"]), rec);
    expect(a).toEqual({ signedOut: "openai/gpt-4.1" });
    expect(setupMissing(new Set(["anthropic"]), a)).toEqual(["default-provider"]);
    expect(settledDefault("openai/gpt-4.1", { present: new Set(["anthropic"]), complete: true }, rec)).toBeUndefined();
  });
  test("a read that isn't complete honours a named model and writes nothing", () => {
    expect(effectiveDefault("openai/gpt-4.1", new Set(["anthropic"]), rec, { complete: false })).toEqual({ model: "openai/gpt-4.1", source: "chosen" });
    expect(settledDefault(undefined, { present: new Set(["anthropic"]), complete: false }, rec)).toBeUndefined();
    expect(settledDefault(LEGACY_DEFAULT_MODEL, { present: new Set(["anthropic"]), complete: false }, rec)).toBeUndefined();
  });
  test("a keyless local provider counts as had for a named model, never as an added provider", () => {
    const keyless = new Set(["ollama-local"]);
    expect(effectiveDefault("ollama-local/llama3", new Set(), rec, { keyless })).toMatchObject({ model: "ollama-local/llama3", source: "chosen" });
    expect(effectiveDefault(undefined, new Set(), rec, { keyless })).toEqual({});
  });
  test("the three exceptions, on a complete read: none named, the untouched old default, the person's removal", () => {
    const one = { present: new Set(["anthropic"]), complete: true };
    expect(settledDefault(undefined, one, rec)).toEqual({ kind: "write", model: recM("anthropic")!, effort: "medium" });
    expect(settledDefault(LEGACY_DEFAULT_MODEL, one, rec)).toEqual({ kind: "write", model: recM("anthropic")!, effort: "medium" });
    // The old default with a Codex credential is the person's: kept.
    expect(settledDefault(LEGACY_DEFAULT_MODEL, { present: new Set(["codex-oauth", "anthropic"]), complete: true }, rec)).toBeUndefined();
    expect(settledDefault("openai/gpt-4.1", one, rec)).toBeUndefined();
    expect(settledDefault("openai/gpt-4.1", one, rec, new Set(["openai"]))).toEqual({ kind: "write", model: recM("anthropic")!, effort: "medium" });
    expect(settledDefault("openai/gpt-4.1", { present: new Set(["anthropic", "google"]), complete: true }, rec, new Set(["openai"]))).toEqual({ kind: "write", ...rec("anthropic")! });
    expect(settledDefault("openai/gpt-4.1", { present: new Set(["anthropic"]), complete: false }, rec, new Set(["openai"]))).toBeUndefined();
  });
  test("the harness's test doubles need no provider", () => {
    expect(effectiveDefault("winter-test/echo", new Set(), rec)).toEqual({ model: "winter-test/echo", source: "chosen" });
  });
  test("the refusal sentence leads to adding a provider or picking a model", () => {
    expect(NO_DEFAULT_MODEL_REASON).toMatch(/add a model provider/);
    expect(NO_DEFAULT_MODEL_REASON).toMatch(/pick a default model/);
  });
});

// The generated-sequence test: providers added and removed, a default chosen or not, in any order, with the engine's
// settle after every change. The invariants: the default always names a provider the person has, or is absent; adding
// a provider never changes a default there was; removing one changes the default only when it was that provider's;
// a choice is what the default is right after it.
describe("the default over any sequence of changes", () => {
  const vendors = ["anthropic", "codex-oauth", "openai", "google", "deepseek"];
  const vendorSet = new Set(catalog.families!.flatMap((f) => f.vendorProviders ?? []));
  const aggregator = catalog.providers.find((p) => !vendorSet.has(p.id) && catalog.models.some((m) => m.providerId === p.id))!.id;
  const pool = [...vendors, aggregator];
  const tagsOf = (p: string) => catalog.models.filter((m) => m.providerId === p && m.status !== "blocked" && m.status !== "deprecated").map((m) => m.key);

  function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  }

  // A step is a key added, a key the person removed (an explicit act: exception iii), a credential that merely isn't
  // seen (a lossy read: a plugin sign-in not read yet, a slot whose probe failed, a provider signed out elsewhere), a
  // read that isn't complete, or a pick. After each, the engine settles from that read.
  test("2000 sequences of 40 steps, with lossy and incomplete reads", () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const r = rng(seed);
      const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
      // Sometimes an older build's written default, sometimes a choice on a provider only a plugin serves, to start from.
      let stored: string | undefined = r() < 0.3 ? LEGACY_DEFAULT_MODEL : r() < 0.3 ? pick(tagsOf(pick(vendors))) : undefined;
      const had = new Set<string>();
      const removed = new Set<string>();
      let lastPick = stored;
      const settle = (present: ReadonlySet<string>, complete: boolean, why: string) => {
        const before = stored;
        const a = settledDefault(stored, { present, complete }, rec, removed);
        if (complete) removed.clear();
        if (a?.kind === "write") stored = a.model;
        if (a?.kind === "clear") stored = undefined;
        // The invariant: a named model other than the old default changes on disk only by the person's pick or their
        // removal of its provider, and only on a complete read.
        if (before !== undefined && before !== LEGACY_DEFAULT_MODEL && stored !== before) {
          expect({ seed, why, before, complete, removedOwn: why === `remove ${providerOfTag(before)}` }).toEqual({ seed, why, before, complete: true, removedOwn: true });
        }
      };
      settle(had, r() < 0.5, "boot");
      for (let step = 0; step < 40; step++) {
        const roll = r();
        let why: string;
        let present: ReadonlySet<string> = had;
        let complete = true;
        if (roll < 0.35) {
          const p = pick(pool);
          why = `add ${p}`;
          had.add(p);
        } else if (roll < 0.55) {
          if (had.size === 0) continue;
          const p = pick([...had]);
          why = `remove ${p}`;
          had.delete(p);
          removed.add(p);
        } else if (roll < 0.7) {
          // Lossy: a provider the person still has isn't in this read; the read may or may not know it is partial.
          if (had.size === 0) continue;
          const p = pick([...had]);
          why = `lossy ${p}`;
          present = new Set([...had].filter((x) => x !== p));
          complete = r() < 0.5;
        } else if (roll < 0.8) {
          why = "incomplete";
          complete = false;
        } else {
          if (had.size === 0) continue;
          const tag = pick(tagsOf(pick([...had])));
          why = `choose ${tag}`;
          stored = tag;
          lastPick = tag;
        }
        settle(present, complete, why);
        const now = effectiveDefault(stored, had, rec);
        if (now.model !== undefined) expect({ seed, step, why, has: had.has(providerOfTag(now.model)!) }).toEqual({ seed, step, why, has: true });
        if (why.startsWith("choose")) expect({ seed, step, why, after: now.model }).toEqual({ seed, step, why, after: lastPick });
      }
    }
  });
});
