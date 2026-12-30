// The Fish Audio plugin's host half (moss/fish-audio): Fish Audio's voices for MOSS Voice (spec §6.6). It starts only
// when first needed. All of it is the SDK's, the one way every provider's speaking and listening goes:
//
// * `speak` fills MOSS Voice's own providers point (`moss.voice.providers`, this plugin's moss.json): MOSS Voice calls it through `points.stream` with a text and
//   the bot's voice, and it answers with the audio as Fish makes it, raw samples at 24 kHz, so the first words play while the rest arrives. Which
//   models there are, and what they cost and speak, stands in moss.json.
// * `listen` and `ready` are the same entry's: one recording written down by Fish's `transcribe-2-pro`, and whether the person's key is there.
//
// The plugin never holds the user's key. Every request goes through the core's keyed fetch with this plugin's `auth`
// entry, `fish-api-key`: the core adds the key, reaches only `api.fish.audio`, and fails at once when the user has no
// key, in which case the bot stays text-only (§6.6).
import { heedingOwnAddress } from "@waifucave/moss-plugin-sdk/own-address";
import { speechConversationHandlers, speechListenerHandlers, speechSpeakerHandlers } from "@waifucave/clover-provider-runtime";

/** The `auth` entry whose key the core adds to this plugin's requests. */
export const FISH_SECRET = "fish-api-key";
const of = { auth: FISH_SECRET, name: "Fish Audio" };

/** The first is spoken with where none is picked: free, and with more languages than the newer one. */
export const { speak, voices } = speechSpeakerHandlers({ ...of, models: ["fish-audio/s2.1-pro-free", "fish-audio/s3-pro-free", "fish-audio/s3-pro", "fish-audio/s2.1-pro", "fish-audio/s2-pro", "fish-audio/drama-3", "fish-audio/s1"] });

export const { listen, ready } = heedingOwnAddress("Fish Audio", speechListenerHandlers({ ...of, model: "fish-audio/transcribe-2-pro" }));

/** Holds a talk with a bot or a session (`moss.voice.conversations`), once the person opens one and it is what they talk through. */
export const { talk } = speechConversationHandlers({ ...of, models: ["fish-audio/live-3", "fish-audio/realtime-1-mini"] });
