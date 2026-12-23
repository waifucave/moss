// moss/model-xai's host half: xAI as a listener of MOSS Voice's (`moss.voice.providers`, spec §6.6), used once the person picks it in Settings, Voice.
// The models need no code: the core runs them on the endpoint `moss.json` names. The key is the models' own `api-key` entry; the core adds it to each request, and
// this code never sees it. It takes an API key alone: xAI's pages don't allow the
// Grok account's sign-in (`moss/model-xai-oauth`) for it.
import { speechListenerHandlers } from "@waifucave/clover-provider-runtime";
import { heedingOwnAddress } from "@waifucave/moss-plugin-sdk/own-address";

export const { listen, ready } = heedingOwnAddress("xAI", speechListenerHandlers({ model: "xai/grok-voice-transcribe-2.0", auth: "api-key", name: "xAI" }));
