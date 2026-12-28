// Claude on Google Cloud: the place a person chose, in the lists, the prices and the refusals; and the one key two providers can use.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { loadCatalog, validateCatalog } from "@waifucave/clover-provider-catalog";
import { defaultEffortFor, recommended } from "../../../src/default-model";
import { CODE_PLUGINS } from "../../../src/runtime-sdk/model-plugins/bundled";
import {
  claudeOnGoogleManifest, claudeOnGoogleName, claudeOnGooglePrice, googleChoice, googleKeyToKeep, googleMaterial, googleRefusal, keyFromGemini, projectOfKey, SAVED_KEY_NAME, withGoogleChoice,
} from "../../../src/runtime-sdk/model-plugins/google-cloud";
import { catalogModelListings } from "../../../src/runtime-sdk/models-list";
import { lightModelForJob, lightModelOn } from "../../../src/runtime-sdk/model-plugins/light-model";

const catalog = loadCatalog();
const at = (place: string) => withGoogleChoice(catalog, googleChoice(place, undefined));
const row = (c: typeof catalog, id: string) => c.models.find((m) => m.key === `vertex-anthropic/${id}`)!;

test("nothing chosen is Anywhere, and changes nothing", () => {
  expect(googleChoice(undefined, undefined)).toEqual({ place: "global" });
  expect(googleChoice("mars", "  my-project ")).toEqual({ place: "global", project: "my-project" });
  expect(at("global")).toBe(catalog);
});

test("a place has its price, a tenth more than Anywhere; a model it doesn't serve is blocked and says why", () => {
  const price = (place: string, id: string) => claudeOnGooglePrice(row(at(place), id));
  expect(price("global", "claude-opus-5-6")).toBe("$4 in · $20 out / 1M tokens");
  expect(price("eu", "claude-opus-5-6")).toBe("$4.40 in · $22 out / 1M tokens");
  expect(price("europe-west1", "claude-sonnet-4-6")).toBe("$3.30 in · $16.50 out / 1M tokens");
  const belgium = at("europe-west1");
  expect([row(belgium, "claude-opus-5-6").status, googleRefusal(row(belgium, "claude-opus-5-6"))]).toEqual(["blocked", "Claude Opus 5.6 isn't available with “Only in Belgium (older models)”. Change where Claude runs."]);
  expect(googleRefusal(row(at("us"), "claude-sonnet-4-6"))).toContain("Claude Sonnet 4.6 isn't available with “Only in the US”.");
  expect(googleRefusal(row(at("asia-southeast1"), "claude-haiku-4-5@20251001"))).toContain("Haiku 4.5");
  expect(googleRefusal(row(belgium, "claude-haiku-4-5@20251001"))).toBeUndefined();
  // Other providers' rows are the same ones.
  expect(belgium.models.find((m) => m.key === "anthropic/claude-opus-5-6")).toBe(catalog.models.find((m) => m.key === "anthropic/claude-opus-5-6")!);
  for (const { value } of claudeOnGoogleManifest.settings.claudeLocation.options) {
    const checked = validateCatalog(at(value));
    expect(checked.ok ? [] : checked.errors).toEqual([]);
  }
  expect(claudeOnGoogleName(row(catalog, "claude-opus-5-6"))).toBe("Claude Opus 5.6");
});

test("the default and the light model are the family's; a single region has the older ones of the same tier", () => {
  const on = (place: string) => [recommended(at(place), "vertex-anthropic"), lightModelOn(at(place), "vertex-anthropic", "claude")?.tag];
  for (const place of ["global", "us", "eu"]) expect(on(place)).toEqual([{ model: "vertex-anthropic/claude-opus-5-6", effort: "medium" }, "vertex-anthropic/claude-haiku-5-5"]);
  expect(on("us-east5")).toEqual([{ model: "vertex-anthropic/claude-opus-4-6", effort: "medium" }, "vertex-anthropic/claude-haiku-4-5@20251001"]);
  // Singapore has no small model: titles don't run on a large one, and a command is still reviewed.
  const singapore = at("asia-southeast1");
  expect(lightModelForJob(singapore, "vertex-anthropic", "claude", "light")).toBeUndefined();
  expect(lightModelForJob(singapore, "vertex-anthropic", "claude", "reviewer")?.tag).toBe("vertex-anthropic/claude-opus-4-6");
  expect(defaultEffortFor(at("eu"), "vertex-anthropic/claude-opus-5-5")).toBe("medium");
  // The maker's own list is as it was.
  expect(recommended(catalog, "anthropic")?.model).toBe("anthropic/claude-opus-5-6");
  expect(recommended(catalog, "openrouter")).toBeUndefined();
});

test("the picker lists what runs in the place, by plain names, the family's current ones first", () => {
  const listed = (place: string) => catalogModelListings(at(place), new Set(["vertex-anthropic"])).filter((m) => m.provider === "vertex-anthropic");
  const opus = listed("global").find((m) => m.id === "vertex-anthropic/claude-opus-5-6")!;
  expect(opus).toMatchObject({ name: "Claude Opus 5.6", shortName: "Opus 5.6", providerName: "Claude on Google Cloud", usual: true, signedIn: true });
  expect(listed("europe-west1").map((m) => [m.name, m.usual])).toEqual([["Claude Opus 4.6", true], ["Claude Sonnet 4.6", false], ["Claude Haiku 4.5", true]]);
});

test("the plugin reaches exactly the hosts of its places and Google's sign-in", () => {
  expect(CODE_PLUGINS["vertex-anthropic"]).toMatchObject({ process: "own", capabilities: [
    "network:aiplatform.googleapis.com", "network:aiplatform.us.rep.googleapis.com", "network:aiplatform.eu.rep.googleapis.com",
    "network:us-east5-aiplatform.googleapis.com", "network:europe-west1-aiplatform.googleapis.com", "network:asia-southeast1-aiplatform.googleapis.com",
    "network:oauth2.googleapis.com",
  ] });
});

test("the file Google gives is kept on one line, read as the adapters read it, and names its project", () => {
  const file = JSON.stringify({ type: "service_account", project_id: "my-project", private_key_id: "1", private_key: "not a key\n", client_email: "moss@my-project.iam.gserviceaccount.com", token_uri: "https://oauth2.googleapis.com/token" }, null, 2);
  const kept = googleKeyToKeep(file);
  if (!("key" in kept)) throw new Error("the file wasn't taken");
  expect(kept.key).not.toContain("\n");
  const saved = JSON.stringify({ kind: "api-key", key: kept.key });
  const material = { kind: "gcp-service-account", clientEmail: "moss@my-project.iam.gserviceaccount.com", privateKeyPem: "not a key\n", tokenUri: "https://oauth2.googleapis.com/token" };
  expect(JSON.parse(googleMaterial(saved))).toEqual(material);
  expect(projectOfKey(saved)).toBe("my-project");
  // Saved for Gemini in either form, it fits.
  for (const raw of [saved, JSON.stringify(material)]) expect(JSON.parse(googleMaterial(keyFromGemini(raw)!))).toEqual(material);
  for (const raw of [null, "", "{}", JSON.stringify({ kind: "api-key", key: "AIza" })]) expect([keyFromGemini(raw), projectOfKey(raw)]).toEqual([undefined, undefined]);
  for (const pasted of ["AIza", "{}", "[1]", "null"]) expect(googleKeyToKeep(pasted)).toHaveProperty("refused");
  expect(googleMaterial("plain")).toBe("plain");
});

test("both windows' Settings have every word of it, in English and Japanese", async () => {
  const folder = join(import.meta.dir, "../../../../../plugins/moss/plugins/settings/locales");
  const [en, ja] = await Promise.all(["en", "ja"].map(async (l) => (await Bun.file(join(folder, `${l}.json`)).json() as { strings: Record<string, string> }).strings));
  const { guide, settings } = claudeOnGoogleManifest;
  const said = [...guide.map((g) => g.text), ...Object.values(settings).flatMap((s) => [s.title, s.description]), ...settings.claudeLocation.options.map((o) => o.title), SAVED_KEY_NAME];
  const keyOf = new Map(Object.entries(en!).map(([k, v]) => [v, k]));
  expect(said.filter((t) => ja![keyOf.get(t) ?? ""] === undefined)).toEqual([]);
});
