// A picture of MOSS Code's own card for a device's add card, over the Devices page that raised it: the page the app draws (the same
// words block and look as both apps' card pages, `pairWordsHtml` in a `sealedPage`), at the top of the window as the strip docks it.
import { esc, pairWordsHtml, PAIR_WORDS_CSS, sealedEscape, sealedPage } from "@waifucave/moss-plugin-sdk/sealed-look";
import type { ReactNode } from "react";

/** The card's page for one device name (the add card as the engine writes it: its words and its rows are the engine's own). */
export function pairCardPage(name: string, words: readonly string[] = ["apple", "river", "lantern", "cobalt"]): string {
  const body = `<main class="own">
<header class="own-head"><div class="own-words"><p class="ask">Add this device?</p></div></header>
<style>${PAIR_WORDS_CSS}</style>
${pairWordsHtml({ words, device: { name, kind: "phone", joins: "Studio" }, escape: sealedEscape, esc })}
<div class="own-foot"><div class="buttons"><button type="button" class="seal-button" data-kind="deny">Don't add</button><button type="button" class="seal-button" data-kind="approve">Add</button></div></div>
</main>`;
  return sealedPage({ cardId: "card_story", token: "story" }, body, "seal-own");
}

/** The card over the page that raised it. */
export function CardOverSettings({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div style={{ position: "relative", width: 1060, height: 820 }}>
      {children}
      <iframe title="The card" srcDoc={pairCardPage(name)} style={{ position: "absolute", top: 12, left: "50%", transform: "translateX(-50%)", width: 420, height: 470, border: 0, background: "transparent", colorScheme: "light dark" }} />
    </div>
  );
}
