// The decision model beside a provider's language models, for MOSS's own jobs: a small call of its own (`/v1/decisions` at OpenAI) that answers with one of a
// few choices and how likely each is. Which providers have one, where it is asked and which sign-in it takes is the runtime's catalogue (`DECISION_MODELS`);
// nothing here names a provider.
//
// The key is the one the provider's other internal calls use, read from its one slot at each call (`internal-provider.ts`), and it goes to the provider's own
// address alone: with an address of the person's own set for the provider (`providers.<id>.baseUrl`) its key belongs there, and no decision is asked.
import { decide, type DecideRequest } from "@waifucave/clover-provider-runtime";
import { decisionModelEnded, decisionModelsOf, type DecisionModelDescriptor } from "@waifucave/clover-provider-catalog";
import type { SecretStore } from "../auth/secret-store";
import { readCredentialMaterial } from "../auth/credential-material";
import type { DecisionDoor } from "../agent/review-decision";
import { providerBaseUrlFor, type Settings } from "../settings";
import { internalCredentialAccountFor } from "./internal-provider";

/** The provider's decision model a key can ask at the provider's own address: the one of the same name as `model`, else the newest. */
export function decisionModelFor(providerId: string, model: string): DecisionModelDescriptor | undefined {
  const fits = decisionModelsOf(providerId).filter((m) => m.built && !decisionModelEnded(m) && m.endpoint !== undefined && m.deployed !== true && m.authKinds.includes("api-key") && m.kinds.includes("choice"));
  return fits.find((m) => m.upstreamId === model) ?? fits.find((m) => m.successor === undefined) ?? fits[0];
}

/** That model, ready to be asked with the stored key; `undefined` where there is none, or the sign-in isn't a key. */
export async function decisionDoorFor(call: { providerId: string; model: string }, deps: {
  secrets: SecretStore;
  settings: Settings | null | undefined;
  /** TEST-ONLY: a loopback address per provider, as the internal provider's. */
  testBackendUrl?: (providerId: string) => string | undefined;
}): Promise<DecisionDoor | undefined> {
  const row = decisionModelFor(call.providerId, call.model), account = internalCredentialAccountFor(call.providerId);
  if (row === undefined || account === undefined || providerBaseUrlFor(deps.settings, call.providerId) !== undefined) return undefined;
  let key: string;
  try {
    const material = await readCredentialMaterial(deps.secrets, account);
    if (material?.kind !== "api-key") return undefined;
    key = material.key;
  } catch { return undefined; }
  const baseUrl = deps.testBackendUrl?.(call.providerId);
  return {
    id: row.id,
    ask: (r) => decide({ model: row.id, question: r.question, input: r.input, choices: r.choices, apiKey: key, signal: r.signal, timeoutMs: r.timeoutMs, ...(baseUrl === undefined ? {} : { baseUrl }) } satisfies DecideRequest),
  };
}
