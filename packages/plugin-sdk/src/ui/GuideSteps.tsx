// The steps a plugin's manifest names for the person (`guide`): one numbered list for every page that shows them, MOSS Code's Plugins page and a plugin's page in
// both apps' Settings. The words are the manifest's own; the page gives its list and link the classes it has.
export interface GuideStep { text: string; url?: string }

import { kitText } from "./kit-text";

export const GUIDE_WORDS = {
  get title() { return kitText("moss.kit.guide.before"); },
  get open() { return kitText("moss.kit.guide.open"); },
} as const;

/** A manifest's steps in one language. */
export function guideSteps(guide: unknown, words: (text: unknown) => string): GuideStep[] {
  return (Array.isArray(guide) ? (guide as { text?: unknown; url?: unknown }[]) : []).flatMap((g) => {
    const text = words(g?.text);
    return text === "" ? [] : [{ text, ...(typeof g.url === "string" ? { url: g.url } : {}) }];
  });
}

export function GuideSteps({ steps, onOpen, className, linkClassName }: { steps: readonly GuideStep[]; onOpen?: ((url: string) => void) | undefined; className?: string; linkClassName?: string }) {
  return (
    <ol className={className} data-guide="">
      {steps.map((g) => <li key={g.text}>{g.text}{g.url !== undefined && <>{" "}<button type="button" className={linkClassName} data-guide-page={g.url} onClick={() => onOpen?.(g.url!)}>{GUIDE_WORDS.open}</button></>}</li>)}
    </ol>
  );
}
