import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
export { windowText } from "../shared/window-words";
import kit from "../../../../packages/plugin-sdk/src/ui/locales/ja.json" with { type: "json" };
import ja from "./locales/ja.json" with { type: "json" };
import settings from "../../../../plugins/moss/plugins/settings/locales/ja.json" with { type: "json" };
import panel from "../../../../plugins/moss/plugins/panel/locales/ja.json" with { type: "json" };
import conversation from "../../../../plugins/moss/plugins/conversation/locales/ja.json" with { type: "json" };
import composer from "../../../../plugins/moss/plugins/composer/locales/ja.json" with { type: "json" };
import screen from "../../../../plugins/moss/plugins/screen-view/locales/ja.json" with { type: "json" };
import pluginIndex from "../../../../plugins/moss/plugins/plugin-index/locales/ja.json" with { type: "json" };
import voice from "../../../../plugins/moss/plugins/voice/locales/ja.json" with { type: "json" };

// MOSS draws its own components and the bundled pages it shares with Code.
// Its renderer has no plugin host. Keep the English fallback in each reader.
const japanese = { ...kit.strings, ...pluginIndex.strings, ...ja.strings, ...settings.strings, ...panel.strings, ...conversation.strings, ...composer.strings, ...voice.strings, ...screen.strings };
let last: string | undefined;
export function showLanguage(language: string | undefined): void {
  let lang: string;
  try {
    lang = Intl.getCanonicalLocales(language ?? navigator.language)[0] ?? "en-US";
  } catch {
    lang = "en-US";
  }
  if (lang === last) return;
  last = lang;
  setWindowStrings({ lang, strings: lang.split("-")[0] === "ja" ? japanese : {} });
  document.documentElement.lang = lang;
}
