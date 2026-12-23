// moss/model-openrouter's host half: OpenRouter as a listener of MOSS Voice's (`moss.voice.providers`, spec §6.6), used once the person picks it in Settings, Voice.
// The models need no code: the core runs them on the endpoint `moss.json` names. The key is the models' own `api-key` entry; the core adds it to each request, and
// this code never sees it.
import { speechListenerHandlers } from "@waifucave/clover-provider-runtime";
import { heedingOwnAddress } from "@waifucave/moss-plugin-sdk/own-address";

export const { listen, ready } = heedingOwnAddress("OpenRouter", speechListenerHandlers({ model: "openrouter/openai/gpt-transcribe", auth: "api-key", name: "OpenRouter" }));
