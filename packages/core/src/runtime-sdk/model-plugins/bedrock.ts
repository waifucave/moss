// The plugin lists a single stable key per Claude model. Only its request to AWS takes a profile
// ID. Keep selection, helper calls, prices and retirement on the same connection.
// https://docs.aws.amazon.com/bedrock/latest/userguide/models-region-compatibility.html
// https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards-anthropic.html (2026-12-27)
import { bedrockInferenceId, bedrockModelForRegion, loadCatalog, type WinterCatalog, type WinterModelDescriptor } from "@waifucave/clover-provider-catalog";
import type { PluginSettingView } from "@waifucave/moss-protocol";
import { BEDROCK_REGIONS } from "./bundled";

export const BEDROCK_PLUGIN = "moss/model-bedrock";
export const regionKey = "awsRegion";
export const placeKey = "claudeLocation";
type Place = keyof typeof places;
const places = { global: "Anywhere (cheapest)", eu: "Only in Europe", us: "Only in the US", ca: "Only in Canada", jp: "Only in Japan", au: "Only in Australia", in: "Only in India", local: "Only in this AWS Region" };
const cities: Record<string, string> = { "eu-west-2": "London", "ap-northeast-2": "Seoul", "ap-southeast-1": "Singapore" };
const words = {
  source: "AWS Region",
  sourceHelp: "Choose the Region you use to connect to Amazon Bedrock.",
  place: "Where Claude runs",
  local: (city: string) => `Only in ${city}`,
  savings: "Anywhere (about 9% less)",
  price: "Geographic and single-Region requests cost 10% more than Anywhere. Choosing Anywhere saves about 9%.",
  gov: "GovCloud requests stay in the US and cost 20% more than the global rate.",
  world: "Only global routing is available from this AWS Region.",
  missing: (name: string, place: string) => `${name} isn't available with “${place}”.`,
  rate: (input: number, output: number) => `$${input} in · $${output} out / 1M tokens`,
  elsewhere: "Choose a different AWS Region or change where Claude runs.",
};

export const bedrockSettings = {
  [regionKey]: { type: "enum", title: words.source, description: words.sourceHelp, options: BEDROCK_REGIONS.map((value) => ({ value, title: value })) },
  [placeKey]: { type: "enum", title: words.place, description: words.price, options: Object.entries(places).map(([value, title]) => ({ value, title })) },
};

export interface BedrockChoice { region: string; place: Place }
function geography(region: string): Place {
  if (region.startsWith("us-")) return "us";
  if (region.startsWith("eu-")) return "eu";
  if (region.startsWith("ca-")) return "ca";
  if (/^ap-northeast-[13]$/.test(region)) return "jp";
  if (/^ap-southeast-[24]$/.test(region)) return "au";
  if (/^ap-south-[12]$/.test(region)) return "in";
  return cities[region] ? "local" : "global";
}

export function bedrockChoice(region: unknown, place: unknown): BedrockChoice | undefined {
  if (typeof region !== "string" || !BEDROCK_REGIONS.includes(region)) return undefined;
  return { region, place: typeof place === "string" && Object.hasOwn(places, place) ? place as Place : geography(region) };
}

function choices(region: string): Place[] {
  if (region.startsWith("us-gov-")) return ["us"];
  const here = geography(region);
  return [...new Set<Place>([here, "global", ...(cities[region] ? ["local" as const] : [])])];
}

function label(region: string, place: Place) {
  if (place === "local" && cities[region]) return words.local(cities[region]);
  if (place === "global" && geography(region) !== "global" && !region.startsWith("us-gov-")) return words.savings;
  return places[place];
}
export const bedrockModelName = (row: WinterModelDescriptor) => row.displayName.replace(/ \(Bedrock(?: · .*)?\)$/, "");

export function bedrockFields(fields: PluginSettingView[]): PluginSettingView[] {
  const choice = bedrockChoice(fields.find((f) => f.key === regionKey)?.value, fields.find((f) => f.key === placeKey)?.value);
  return fields.map((f) => {
    if (f.key !== placeKey) return f;
    if (!choice) return { ...f, description: words.sourceHelp };
    const { region, place } = choice;
    const available = choices(region);
    const description = region.startsWith("us-gov-") ? words.gov : available.length === 1 ? words.world : words.price;
    return { ...f, value: place, options: [...new Set([...available, place])].map((value) => ({ value, title: label(region, value) })),
      description: available.includes(place) ? description : words.elsewhere };
  });
}

// The SDK holds the full set of verified profiles. Ignore its five compatibility entries when
// making an explicit choice. Sonnet 4.6 in London is both a saved key and a local wire ID.
let profiles: WinterModelDescriptor[] | undefined;
const all = () => profiles ??= loadCatalog().models.filter((m) => m.providerId === "bedrock" && m.modelFamily === "claude" && m.status !== "deprecated");
function availableFrom(m: WinterModelDescriptor, choice: BedrockChoice): boolean {
  const { place, region } = choice;
  if (!choices(region).includes(place)) return false;
  const id = m.upstreamId;
  if (place === "local") {
    const city = cities[region];
    return !!city && (id === "anthropic.claude-sonnet-4-6" && city === "London" ||
      m.displayName.includes("In-Region") && m.displayName.includes(city) && bedrockInferenceId(id, region) === id);
  }
  if (!id.startsWith(place + ".")) return false;
  if (region.startsWith("us-gov-")) return /^claude-(?:fable-5\.[12]|mythos-5\.2|haiku-[45]\.5|opus-4\.8|(?:opus|sonnet)-5(?:\.[56])?|sonnet-4\.5)$/.test(m.canonicalModelId);
  return m.canonicalModelId !== "claude-opus-4.1" || ["us-east-1", "us-east-2", "us-west-2"].includes(region);
}

export function bedrockRoute(id: string, choice: BedrockChoice): { model: string; row?: WinterModelDescriptor } | { refused: string } {
  const selected = all().find((m) => m.upstreamId === id || m.key === id);
  if (!selected) return { model: id };
  const profile = all().find((m) => m.canonicalModelId === selected.canonicalModelId && availableFrom(m, choice));
  if (!profile) return { refused: words.missing(bedrockModelName(selected), label(choice.region, choice.place)) + " " + words.elsewhere };
  return { model: profile.upstreamId, row: bedrockModelForRegion(profile, choice.region) };
}

const unavailable = new WeakMap<WinterModelDescriptor, string>();
export const locationRefusal = (row: WinterModelDescriptor) => unavailable.get(row);
export function bedrockPrice(row: WinterModelDescriptor): string | undefined {
  const p = row.pricing?.value;
  return row.providerId === "bedrock" && row.modelFamily === "claude" && p ? words.rate(p.inputPerMTokUsd, p.outputPerMTokUsd) : undefined;
}

export function withBedrockChoice(catalog: WinterCatalog, choice: BedrockChoice | undefined): WinterCatalog {
  if (!choice) return catalog;
  const rows = catalog.models.filter((m) => m.providerId === "bedrock");
  const models = catalog.models.map((row): WinterModelDescriptor => {
    if (row.providerId !== "bedrock" || row.modelFamily !== "claude" || row.status === "deprecated") return row;
    const route = bedrockRoute(row.upstreamId, choice);
    if ("refused" in route) {
      const blocked: WinterModelDescriptor = { ...row, status: "blocked" };
      unavailable.set(blocked, route.refused);
      return blocked;
    }
    const selected = route.row;
    if (!selected) return row;
    const next = selected.successor && all().find((m) => m.upstreamId === selected.successor!.value);
    const successor = next && rows.find((m) => m.canonicalModelId === next.canonicalModelId);
    return { ...row, ...(selected.pricing ? { pricing: selected.pricing } : {}),
      ...(selected.endsOn ? { endsOn: selected.endsOn } : {}),
      ...(successor && selected.successor ? { successor: { ...selected.successor, value: successor.upstreamId } } : {}) };
  });
  // An unavailable successor is not another place to send a conversation.
  const offered = new Set(models.filter((m) => m.providerId === "bedrock" && m.status !== "blocked").map((m) => m.upstreamId));
  for (const row of models) if (row.providerId === "bedrock" && row.modelFamily === "claude" && row.status !== "deprecated" && row.successor && !offered.has(row.successor.value)) delete row.successor;
  return { ...catalog, models };
}
