// Pictures of the cards Settings' own changes raise, as Settings places them: the page's own component with the engine's words in the frames the app
// draws (the test layer's, which are the app's sealed pages).
import type { CardMeta } from "@waifucave/moss-plugin-sdk";
import { card, fakeApi, fakeApprovals, fakeCore, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useMemo } from "react";
import { SettingsCards } from "../client/SettingsCards";

interface Said { subject: NonNullable<CardMeta["subject"]>; title: string; what?: string; source?: string; detail?: string; yes: string; no: string }

/** One card, waiting. `id` is its own in the whole gallery: the stories share one page, and a card of another story with the same id would lend this
 *  one its subject, so the rows saying which device or plugin it is about would be missing. */
function OwnCard({ id, said }: { id: string; said: Said }) {
  const runtime = useMemo(() => runtimeWith({
    spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}),
    approvals: fakeApprovals([card(id, { subject: said.subject })]), titledCards: [id],
    sealedText: (_id: string, element: string) => (element === "button:approve" ? said.yes : element === "button:deny" ? said.no : said[element.slice("field:".length) as "title" | "what" | "source" | "detail"]),
  } as never), [id, said]);
  return <TestLayer runtime={runtime}><SettingsCards /></TestLayer>;
}

/** The cards of the pictures, in the engine's words (core's devices/rpc.ts and plugin-host/registry-methods.ts). */
const CARDS = {
  main: { subject: "main-computer", title: "Make this the main environment?", detail: "This environment: Studio", yes: "Make main", no: "Cancel" },
  leave: { subject: "device-revoke", title: "Leave your devices?", detail: "This environment: Laptop\nIt is alone at once and deletes the keys it has from the others. The others list it until they hear of it.", yes: "Leave", no: "Stay" },
  plugin: { subject: "plugin-remove", title: "Remove this plugin?", source: "Plugin: Tarot panel\nId: tarot-panel", detail: "Its saved keys and settings on this environment are deleted. Its data is set aside.\nYou added it in the app.", yes: "Remove", no: "Keep it" },
  /** The longest question of these cards, about a folder with a long name. */
  long: { subject: "dev-folder", title: "Keep loading a plugin you're developing for another 24 hours?", source: "Its folder: /Users/me/Projects/the plugin with a long name that says what every part of it is for/tarot-panel", detail: "Its code runs on this environment as it is, reloading when it changes.", yes: "Keep loading", no: "Let it end" },
} as const satisfies Record<string, Said>;

export function OwnCardPicture({ of }: { of: keyof typeof CARDS }) {
  return <OwnCard id={`card_story_${of}`} said={CARDS[of]} />;
}

/** A device's add card for one device name (its words and rows are the engine's own). */
export function PairCardFrame({ name }: { name: string }) {
  const said = useMemo<Said>(() => ({
    subject: "device-add", title: "Add this device?", what: "Check that these four words are the same on the other device's screen: apple river lantern cobalt",
    detail: `The name it gives itself: ${name}\nWhat it says it is: Phone\nIt would join: Studio`, yes: "Add", no: "Don't add",
  }), [name]);
  return <OwnCard id={`card_story_add_${name.length}`} said={said} />;
}
