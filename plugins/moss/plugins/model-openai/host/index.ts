// moss/model-openai's host half: OpenAI as a listener of MOSS Voice's (`moss.voice.providers`, spec §6.6), used once the person picks it in Settings, Voice.
// The models need no code: the core runs them on the endpoint `moss.json` names. The key is the models' own `api-key` entry; the core adds it to each request, and
// this code never sees it.
import { imagePluginHandlers, speechConversationHandlers, speechListenerHandlers } from "@waifucave/clover-provider-runtime";
import { heedingOwnAddress, imagesHeedingOwnAddress } from "@waifucave/moss-plugin-sdk/own-address";

export const { listen, ready } = heedingOwnAddress("OpenAI", speechListenerHandlers({ model: "openai/gpt-transcribe", auth: "api-key", name: "OpenAI" }));

/** Holds a talk with a bot or a session (`moss.voice.conversations`), once the person opens one and it is what they talk through. */
export const { talk } = speechConversationHandlers({ auth: "api-key", name: "OpenAI", models: ["openai/gpt-live-1.2", "openai/gpt-live-1.1", "openai/gpt-realtime-2.1", "openai/gpt-realtime-2.1-mini"] });

/** OpenAI's image models for MOSS Pictures (`moss.image.providers`), with the same key; used when a bot or a session makes a picture. */
export const { ready: imageReady, models: imageModels, quote: imageQuote, draw: imageDraw } = imagesHeedingOwnAddress("OpenAI", imagePluginHandlers({ provider: "openai", auth: "api-key", name: "OpenAI" }));
