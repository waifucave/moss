// moss/model-stepfun-intl's host half: StepFun as a voice a person talks with (`moss.voice.conversations`, spec §6.6), used once they pick it in Settings, Voice.
// The models need no code: the core runs them on the endpoint `moss.json` names. The key is the models' own `api-key` entry; the core adds it to the
// connection, and this code never sees it. From StepFun's own pages: platform.stepfun.ai (guides/pricing/details, guides/models/stepaudio-3-realtime).
import { speechConversationHandlers } from "@waifucave/clover-provider-runtime";
import { readyAtOwnHost } from "@waifucave/moss-plugin-sdk/own-address";

const conversations = speechConversationHandlers({ auth: "api-key", name: "StepFun", models: ["stepfun-intl/stepaudio-3-realtime", "stepfun-intl/stepaudio-2.5-realtime"] });

/** Holds a talk with a bot or a session, once the person opens one and it is what they talk through. */
export const { talk } = conversations;
export const ready = readyAtOwnHost(conversations.ready);
