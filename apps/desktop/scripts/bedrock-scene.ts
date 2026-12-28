// A throwaway provider entry in the existing full-window fixture. No AWS request is made.
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";

export async function bedrockScene({ rpc, cdp, press, key, doc, shoot, type, dummyKey }: {
  rpc: MossClient;
  cdp: Cdp;
  press(what: string, selector: string, text?: string): Promise<void>;
  key(name: string, code: number, modifiers?: number): Promise<void>;
  doc(selector: string, text?: string): Promise<{ session: string } | undefined>;
  shoot(name: string, ready?: () => Promise<unknown>): Promise<void>;
  type(text: string): Promise<void>;
  dummyKey: string;
}) {
  const wait = async (selector: string, text?: string) => {
    for (const limit = Date.now() + 30_000; Date.now() < limit;) {
      const d = await doc(selector, text);
      if (d) return d.session;
      await Bun.sleep(250);
    }
    throw new Error("Missing " + selector);
  };
  const id = "moss/model-bedrock";
  await rpc.request("plugin.settings.set", { id, key: "awsRegion", value: "eu-west-2" });
  await rpc.request("plugin.auth.signIn", { id, index: 0, key: dummyKey });
  await key(",", 188, 4);
  if (!await doc(".cl-settings")) {
    await press("the person's row", ".cl-sidebar__account");
    await press("Settings", "[data-menu-item=settings]");
  }
  await press("Plugins", ".cl-settings__section[data-section=plugins]");
  const button = '[data-plugin-settings="moss/model-bedrock"]';
  if (!await doc(button)) await press("Providers", ".cl-settings__fold-row", "rovider");
  const session = await wait(button);
  await cdp.evaluate(session, `document.querySelector('${button}').scrollIntoView({block: 'center'})`);
  await press("Bedrock", button);
  await wait('[data-item="plugin:moss/model-bedrock.claudeLocation"]', "Only in Europe");
  await shoot("bedrock-provider");
  try {
    await rpc.request("ui.set", { patch: { language: "ja" } });
    await wait('[data-item="plugin:moss/model-bedrock.claudeLocation"]', "ヨーロッパのみ");
    await shoot("bedrock-provider-ja");
  } finally {
    await rpc.request("ui.set", { patch: { language: "en-US" } });
  }
  await wait('[data-item="plugin:moss/model-bedrock.claudeLocation"]', "Only in Europe");
  await press("Models", ".cl-settings__section[data-section=models]");
  await press("Default model", '[data-item="model.default"] [data-pick-open]');
  const pick = '[data-pick="model.default"]';
  await press("Find a model", pick + " input");
  await type("Bedrock Claude");
  await wait(pick + " [data-value^='bedrock/']", "Claude");
  await shoot("bedrock-models");
  await press("Find a model", pick + " input");
  await type(" 5.6");
  await wait(pick + " [data-value^='bedrock/']:disabled", "isn't available");
  await shoot("bedrock-unavailable");
}
