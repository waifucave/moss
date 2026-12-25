// moss/model-moss-cloud's host half: MOSS Cloud, the model MOSS offers by itself (services/cloud/PROTOCOL.md). The runtime's own Anthropic adapter speaks to
// cloud.waifucave.com; the core adds the MOSS account's token to each request (`auth: "waifucave"`), and only while the person has MOSS Cloud on. Written by
// hand: the other model plugins come from the SDK's catalog, which doesn't know this one.
//
//   adapter   its `models` entry's handler: turns, and whether the account is served (asked when the person turns it on)
//   usage     its `usage.sources` entry's handler: how much of today is used, and when it is new
import type { ModelEntry } from "@waifucave/clover-provider-catalog";
import { catalogOfModelPlugin, familyAdapterById, modelAdapterFromProviderAdapter, modelAdapterHandlers, type ModelAdapter } from "@waifucave/clover-provider-runtime";
import type { HandlerContext } from "@waifucave/moss-plugin-sdk";
import type { UsagePlanArgs, UsageSourceHandler } from "@waifucave/moss-plugin-sdk/usage-source";
import catalogFile from "../catalog.json" with { type: "json" };
import manifest from "../moss.json" with { type: "json" };
import { checked, planOf, type Ask } from "../src/allowance";

export const PLUGIN_ID = "moss/model-moss-cloud";
/** This plugin's one `models[]` entry. */
export const ENTRY = manifest.contributes.models[0] as unknown as ModelEntry;
const ORIGIN = new URL(catalogFile.provider.defaultEndpoints.api).origin;
const DIALECT = "winter.anthropic-messages";
const own = catalogOfModelPlugin(PLUGIN_ID, ENTRY, catalogFile);
/** The runtime's adapter over this plugin's own rows, under this plugin's own id: the plain one's would be the core's, which has no account token to add. */
const messages = familyAdapterById({ ...own, providers: own.providers.map((p) => ({ ...p, adapterId: DIALECT })) }, DIALECT);

const { countTokens: _none, ...whole } = modelAdapterFromProviderAdapter(messages, { id: catalogFile.provider.adapterId, auth: { name: "waifucave", material: "bearer" } });
/** What a turn has said before is kept for an hour, not for five minutes: a person writes to a bot every now and then, and reading it all anew after each pause
 *  costs more than the hour does (services/cloud/README.md, "The numbers"). */
const FOR_AN_HOUR = { cacheTtl: "1h", messageCacheTtl: { rolling: "1h", lookback: "1h" } } as const;

export const modelAdapter: ModelAdapter = {
  ...whole,
  // Without an address of its own that adapter speaks to Anthropic itself.
  streamTurn: (req, ctx) => whole.streamTurn({ ...req, ...FOR_AN_HOUR }, { ...ctx, connection: { ...ctx.connection, baseUrl: ORIGIN, endpointOrigin: "reviewed" } }),
  validateCredential: (ctx) => checked((init) => ctx.fetch(`${ORIGIN}/v1/allowance`, init, { auth: "waifucave" })),
};

export const adapter = modelAdapterHandlers(modelAdapter);

export const usage: UsageSourceHandler = {
  plan: (args: UsagePlanArgs, ctx: HandlerContext) => {
    const ask: Ask = (init) => ctx.api.net.fetch(`${ORIGIN}/v1/allowance`, init, { auth: "waifucave" });
    return planOf(args.now, ask);
  },
};
