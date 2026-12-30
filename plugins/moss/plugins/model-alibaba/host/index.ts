// moss/model-alibaba's host half: Qwen Omni and Qwen Audio as a voice a person talks with (`moss.voice.conversations`, spec §6.6), used once they pick it in Settings, Voice.
// The models need no code: the core runs them on the endpoint `moss.json` names. A talk goes to the person's own workspace in Singapore, the address Alibaba
// Cloud's pages give for it (alibabacloud.com/help/en/model-studio/realtime), with the models' `api-key`; the core adds the key, and this code never sees it.
import { speechConversationHandlers } from "@waifucave/clover-provider-runtime";
import { hostLabelOf, readyAtOwnHost, talksAtSettings } from "@waifucave/moss-plugin-sdk/own-address";

const conversations = talksAtSettings(
  async (settings) => {
    const workspace = hostLabelOf(await settings.get("workspaceId"));
    return workspace === undefined ? { why: "it needs your workspace ID, in this provider's settings" } : { baseUrl: `https://${workspace}.ap-southeast-1.maas.aliyuncs.com` };
  },
  ({ baseUrl }) => speechConversationHandlers({
    auth: "api-key", name: "Alibaba Cloud", baseUrl,
    models: ["alibaba/qwen3.8-omni-flash-realtime", "alibaba/qwen3.5-omni-plus-realtime", "alibaba/qwen3.5-omni-flash-realtime", "alibaba/qwen-audio-3.1-realtime-plus", "alibaba/qwen-audio-3.1-realtime-flash"],
  }),
);

/** Holds a talk with a bot or a session, once the person opens one and it is what they talk through. */
export const { talk } = conversations;
export const ready = readyAtOwnHost(conversations.ready);
