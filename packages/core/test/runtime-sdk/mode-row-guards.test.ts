// A faster mode's row (its catalog `variant` field) shares its base's canonical id. The pickers that choose a row BY
// canonical id (the recommended default, a background job's light model, a family slot) must never land on the mode,
// whatever order the catalog lists the rows in: here every mode row comes BEFORE its base.
import { describe, expect, test } from "bun:test";
import { loadCatalog, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import { recommended, recommendedFor } from "../../src/default-model";
import { lightModelForJob, lightModelOn, lightModelsServedOn } from "../../src/runtime-sdk/model-plugins/light-model";
import { rowForFacingName, tagsForSlot } from "../../src/runtime-sdk/model-tag";

const compiled = loadCatalog();
/** The compiled catalog with every mode row moved to the front, ahead of its base. */
const modesFirst: WinterCatalog = { ...compiled, models: [...compiled.models.filter((m) => m.variant !== undefined), ...compiled.models.filter((m) => m.variant === undefined)] };
const isMode = (key: string | undefined): boolean => key !== undefined && modesFirst.models.find((m) => m.key === key)?.variant !== undefined;
const PROVIDERS = ["anthropic", "console", "openai", "codex-oauth"];

describe("a mode row listed before its base is never picked by canonical id", () => {
  test("the catalog really lists the modes first", () => {
    const first = modesFirst.models.findIndex((m) => m.key === "anthropic/claude-opus-5-5-fast");
    const base = modesFirst.models.findIndex((m) => m.key === "anthropic/claude-opus-5-5");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(base);
  });

  test("the recommended default is the base row, on every provider and family", () => {
    expect(recommended(modesFirst, "anthropic")?.model).toBe("anthropic/claude-opus-5-6");
    // Opus 5.6 has no faster mode; Opus 5.5, which stands in for it, has one.
    expect(recommended({ ...modesFirst, models: modesFirst.models.filter((m) => m.canonicalModelId !== "claude-opus-5.6") }, "anthropic")?.model).toBe("anthropic/claude-opus-5-5");
    for (const p of PROVIDERS) {
      expect([p, isMode(recommended(modesFirst, p)?.model)]).toEqual([p, false]);
      for (const f of modesFirst.families) expect([p, f.id, isMode(recommendedFor(modesFirst, p, f.id)?.model)]).toEqual([p, f.id, false]);
    }
  });

  test("a background job's model (light, and the reviewer's default fallback) is never a mode", () => {
    for (const p of PROVIDERS) {
      for (const f of modesFirst.families) {
        expect([p, f.id, isMode(lightModelOn(modesFirst, p, f.id)?.tag)]).toEqual([p, f.id, false]);
        expect([p, f.id, isMode(lightModelForJob(modesFirst, p, f.id, "reviewer")?.tag)]).toEqual([p, f.id, false]);
      }
      for (const c of lightModelsServedOn(modesFirst, p)) expect([p, c.tag, isMode(c.tag)]).toEqual([p, c.tag, false]);
    }
  });

  test("a family slot names the base row: by its facing name within a provider, and across providers", () => {
    let checked = 0;
    for (const f of modesFirst.families) {
      for (const slot of f.slots) {
        for (const tag of tagsForSlot(slot.name, modesFirst)) expect([slot.name, tag, isMode(tag)]).toEqual([slot.name, tag, false]);
        for (const p of PROVIDERS) {
          const row = rowForFacingName(p, slot.name, modesFirst);
          expect([slot.name, p, isMode(row)]).toEqual([slot.name, p, false]);
          if (row !== undefined && modesFirst.models.some((m) => m.variant !== undefined && `${m.providerId}/${m.variant.value.of}` === row)) checked++;
        }
      }
    }
    // Not vacuous: some slot's row on these providers has a mode.
    expect(checked).toBeGreaterThan(0);
  });
});
