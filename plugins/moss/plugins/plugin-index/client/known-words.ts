// What the engine says of a connector (`plugin.connector.list`), and what a bundled plugin's manifest says of itself, is English, whole: the
// phones, the command and the OK card read it too. Only this page draws them, so their Japanese is in this plugin's own table, read by the kit's one
// reader of whole sentences.
import { saidBy } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };
import { windowText } from "./window-text";

/** A sentence of the engine's or of a bundled plugin's, in the window's language. */
export const knownWords = saidBy(en.strings, windowText, "moss.plugin-index.known.");
