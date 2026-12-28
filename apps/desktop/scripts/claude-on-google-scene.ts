// Claude on Google Cloud in the existing full-window fixture: the key kept for Gemini offered for Claude, its page, its models. The key is made up, nothing
// can be signed with it, and no Google request is made.
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";

const MADE_UP_KEY = JSON.stringify({ type: "service_account", project_id: "my-project", private_key: "made up", client_email: "moss@my-project.iam.gserviceaccount.com", token_uri: "https://oauth2.googleapis.com/token" });

export async function claudeOnGoogleScene({ rpc, cdp, press, key, doc, shoot, type }: {
  rpc: MossClient;
  cdp: Cdp;
  press(what: string, selector: string, text?: string): Promise<void>;
  key(name: string, code: number, modifiers?: number): Promise<void>;
  doc(selector: string, text?: string): Promise<{ session: string } | undefined>;
  shoot(name: string, ready?: () => Promise<unknown>): Promise<void>;
  type(text: string): Promise<void>;
}) {
  const wait = async (selector: string, text?: string) => {
    for (const limit = Date.now() + 30_000; Date.now() < limit;) {
      const d = await doc(selector, text);
      if (d) return d.session;
      await Bun.sleep(250);
    }
    throw new Error("Missing " + selector);
  };
  const id = "moss/model-vertex-anthropic";
  await rpc.request("plugin.auth.signIn", { id: "moss/model-vertex", index: 0, key: MADE_UP_KEY });
  await key(",", 188, 4);
  if (!await doc(".cl-settings")) {
    await press("the person's row", ".cl-sidebar__account");
    await press("Settings", "[data-menu-item=settings]");
  }
  await press("Keys", ".cl-settings__section[data-section=keys]");
  await press("Add a provider", "[data-keys-add-open]");
  await press("Find a provider", "[data-keys-find]");
  await type("Claude on Google");
  const saved = `[data-key-row="${id}#0"] [data-key-use=saved]`;
  await wait(saved);
  await shoot("claude-google-saved-key");
  await press("Use the key saved for Google Vertex AI", saved);
  await wait(`[data-key-row="${id}#0"][data-connected]`);
  await shoot("claude-google-key-kept");

  await press("Plugins", ".cl-settings__section[data-section=plugins]");
  const button = `[data-plugin-settings="${id}"]`, place = `[data-item="plugin:${id}.claudeLocation"]`;
  if (!await doc(button)) await press("Providers", ".cl-settings__fold-row", "rovider");
  await cdp.evaluate(await wait(button), `document.querySelector('${button}').scrollIntoView({block: 'center'})`);
  await press("Claude on Google Cloud", button);
  await wait(place, "Anywhere (cheapest)");
  await shoot("claude-google-provider");
  await rpc.request("plugin.settings.set", { id, key: "claudeLocation", value: "europe-west1" });
  await wait(place, "Only in Belgium");
  try {
    await rpc.request("ui.set", { patch: { language: "ja" } });
    await wait(place, "ベルギーのみ");
    await shoot("claude-google-provider-ja");
  } finally {
    await rpc.request("ui.set", { patch: { language: "en-US" } });
  }
  await wait(place, "Only in Belgium");
  await press("Models", ".cl-settings__section[data-section=models]");
  await press("Default model", '[data-item="model.default"] [data-pick-open]');
  const pick = '[data-pick="model.default"]';
  await press("Find a model", pick + " input");
  await type("on Google Cloud");
  await wait(pick + " [data-value^='vertex-anthropic/']:disabled", "isn't available");
  await shoot("claude-google-models");
  const list = await wait(pick + " [data-value^='vertex-anthropic/']:disabled");
  await cdp.evaluate(list, `[...document.querySelectorAll("${pick.replaceAll('"', "'")} [data-value^='vertex-anthropic/']:disabled")].at(-1).scrollIntoView({block: 'end'})`);
  await shoot("claude-google-models-end");
}
