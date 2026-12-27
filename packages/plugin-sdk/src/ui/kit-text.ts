import { windowWords } from "./strings";
import ja from "./locales/ja.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };

export const kitText = windowWords(en.strings, ja.strings);
