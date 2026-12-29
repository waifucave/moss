// moss/model-xai's host half: xAI as a listener and a voice of MOSS Voice's (`moss.voice.providers`, spec §6.6), each used once the person picks it (Settings,
// Voice; a bot's own voice).
// The models need no code: the core runs them on the endpoint `moss.json` names. The key is the models' own `api-key` entry; the core adds it to each request, and
// this code never sees it. It takes an API key alone: xAI's pages don't allow the
// Grok account's sign-in (`moss/model-xai-oauth`) for it.
import { speechConversationHandlers, speechListenerHandlers, speechSpeakerHandlers } from "@waifucave/clover-provider-runtime";
import { heedingOwnAddress } from "@waifucave/moss-plugin-sdk/own-address";

export const { listen, ready } = heedingOwnAddress("xAI", speechListenerHandlers({ model: "xai/grok-voice-transcribe-2.0", auth: "api-key", name: "xAI" }));
export const { speak, voices } = speechSpeakerHandlers({ models: ["xai/tts"], auth: "api-key", name: "xAI" });

/** Holds a talk with a bot or a session (`moss.voice.conversations`), once the person opens one and it is what they talk through. */
export const { talk } = speechConversationHandlers({ auth: "api-key", name: "xAI", models: ["xai/grok-voice-3.0"] });
