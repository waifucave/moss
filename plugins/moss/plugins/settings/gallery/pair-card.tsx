// A picture of a device's add card as Settings places it, over the body of the Devices page that raised it: the frames the app draws
// (the same words block and look as both apps' card pages, `pairWordsHtml` in a `sealedPage`).
import { esc, pairWordsHtml, PAIR_WORDS_CSS, sealedEscape, sealedPage } from "@waifucave/moss-plugin-sdk/sealed-look";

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

/** The card as Settings places it: over the page's body, under its head. */
export function PairCardFrame({ name }: { name: string }) {
  return (
    <section className="cl-settings__cards" data-settings-cards>
      <iframe
        title="The card"
        srcDoc={pairCardPage(name)}
        // The frame is as tall as its page (as the app's frames are, by the height the page reports): no dead band above the buttons.
        onLoad={(e) => {
          const f = e.currentTarget;
          const doc = f.contentDocument;
          if (doc === null) return;
          f.style.height = "0px";
          f.style.height = `${doc.documentElement.scrollHeight}px`;
        }}
        style={{ display: "block", width: "100%", maxWidth: 520, height: 500, border: 0, background: "transparent", colorScheme: "light dark" }}
      />
    </section>
  );
}
