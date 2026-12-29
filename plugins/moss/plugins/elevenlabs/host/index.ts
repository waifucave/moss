// The ElevenLabs plugin's host half (moss/elevenlabs): its voices for MOSS Voice (spec §6.6, `moss.voice.providers`), all of it the SDK's. The plugin never holds
// the person's key: the core adds it to each request, in `xi-api-key`, and reaches only `api.elevenlabs.io`.
import { speechSpeakerHandlers } from "@waifucave/clover-provider-runtime";

/** The `auth` entry whose key the core adds to this plugin's requests. */
export const ELEVEN_SECRET = "elevenlabs-api-key";

export const { speak, voices, ready } = speechSpeakerHandlers({ models: ["elevenlabs/eleven_flash_v2_5", "elevenlabs/eleven_v4"], auth: ELEVEN_SECRET, name: "ElevenLabs" });
