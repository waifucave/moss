// moss/model-zhipu's host half: Zhipu as a voice a person talks with (`moss.voice.conversations`, spec §6.6), used once they pick it in Settings, Voice.
// The models need no code: the core runs them on the endpoint `moss.json` names. The key is the models' own `api-key` entry; the core adds it to the
// connection, and this code never sees it. From Zhipu's own pages: docs.bigmodel.cn (cn/guide/models/sound-and-video/glm-realtime, cn/asyncapi/realtime).
import { speechConversationHandlers } from "@waifucave/clover-provider-runtime";
import { readyAtOwnHost } from "@waifucave/moss-plugin-sdk/own-address";

const conversations = speechConversationHandlers({ auth: "api-key", name: "Zhipu", models: ["zhipu/glm-realtime-flash", "zhipu/glm-realtime-air"] });

/** Holds a talk with a bot or a session, once the person opens one and it is what they talk through. */
export const { talk } = conversations;
export const ready = readyAtOwnHost(conversations.ready);
