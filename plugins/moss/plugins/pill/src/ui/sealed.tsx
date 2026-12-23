// Sealed approval parts (spec §5.5), as the pill places them: the same `<Card id>`, `<Card.Field name>`,
// `<Card.Approve>` and `<Card.Deny>` the island uses, from the plugin SDK once lane E's runtime provides it
// to a plugin with the `approvals` capability. The pill takes the kit from context; the gallery and the
// tests hand it a stand-in (`../mock-kit.tsx`, never part of the client entry), which draws fixture text
// where the core would draw the card's own. (A copy of the island's: each part plugin stays
// self-contained, and both copies go when the SDK's kit lands.)
//
// What the pill promises the real kit (`sealed.test.tsx`): at rest, no ancestor of a sealed part has a
// filter, an opacity below 1 or a transform other than a move or an enlargement; nothing is drawn over a
// part; and every button shows whole at 24 × 24 or more.
//
// The `card.*` values it hands the frames come from the pill's own tokens, resolved where the card sits:
// a theme that restyles the pill's ✓ restyles the approval's ✓ with the question's.

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import { PILL } from "../model/metrics";

/** The sealed fields a card may carry (lane B's `CARD_FIELD_NAMES`); a field the card lacks draws nothing. */
export type SealedField =
  /** The card's heading. */
  | "title"
  /** What the app says of the card in a line, drawn sealed: on a card about an app, its icon, the question and its note. */
  | "summary"
  /** What it asks, in a sentence. */
  | "what"
  /** The command, the edit or the call's input, as code. */
  | "command"
  /** Where it runs. */
  | "computer"
  /** The safety reviewer's verdict. */
  | "risk"
  /** Why the bot wants it. */
  | "reason"
  /** Who asks. */
  | "source"
  /** The site a link or a fetch goes to. */
  | "host"
  /** The files it touches. */
  | "paths"
  /** Anything more, as rows. */
  | "detail"
  /** When it is denied unanswered. */
  | "expires";

export interface SealedCardProps {
  id: string;
  /** `card.*` token values handed to the frames: style goes in, nothing comes out. */
  tokens?: Readonly<Record<string, string>>;
  className?: string;
  children?: ReactNode;
}

export interface SealedFieldProps {
  name: SealedField;
  /** The most lines the field shows before it is cut. */
  lines?: number;
  className?: string;
}

export interface SealedButtonProps {
  /** The answer it gives: an option's id from the card's options; absent, the first option of its kind. */
  option?: string;
  /** The option's own sealed label (the default), or a glyph: ✓ `check`, ✕ `cross`, ↗ `open` (a link). */
  look?: "label" | "check" | "cross" | "open";
  /** A glyph button's side, in CSS pixels; never under 24. */
  size?: number;
  className?: string;
}

export interface SealedCardKit {
  Card(props: SealedCardProps): ReactElement;
  /** A field the card lacks draws nothing. */
  Field(props: SealedFieldProps): ReactElement | null;
  Approve(props: SealedButtonProps): ReactElement;
  Deny(props: SealedButtonProps): ReactElement;
}

export const MIN_SEALED_BUTTON = 24;

const CardIdContext = createContext<string | null>(null);

/** With no kit at all the parts take their place and stay empty: nothing to read, nothing to answer. */
export const EMPTY_KIT: SealedCardKit = {
  Card: ({ id, className, children }) => (
    <CardIdContext.Provider value={id}>
      <div className={className} data-sealed-card={id}>
        {children}
      </div>
    </CardIdContext.Provider>
  ),
  Field: ({ name, className }) => <span className={className} data-sealed="field" data-field={name} />,
  Approve: ({ size = 30, className }) => <span className={className} data-sealed="approve" style={{ width: size, height: size }} />,
  Deny: ({ size = 30, className }) => <span className={className} data-sealed="deny" style={{ width: size, height: size }} />,
};

export const SealedKitContext = createContext<SealedCardKit>(EMPTY_KIT);

export function useSealedKit(): SealedCardKit {
  return useContext(SealedKitContext);
}

export function useSealedCardId(): string | null {
  return useContext(CardIdContext);
}

/** Gives the parts inside a card their card's id: what a kit's `Card` does for its fields and buttons. */
export function SealedCardIdProvider({ id, children }: { id: string; children?: ReactNode }): ReactElement {
  return <CardIdContext.Provider value={id}>{children}</CardIdContext.Provider>;
}

/** A `card.*` value: one of the surface's own tokens (with the base theme's value when nothing sets it), or a
 *  fixed part of its shape. */
export type CardTokenSource = { readonly token: string; readonly fallback: string } | { readonly value: string };

/** The `card.*` values the pill hands its frames: its words and circles, see-through on its own black. */
export const PILL_CARD_SOURCES: Readonly<Record<string, CardTokenSource>> = {
  "card.background": { value: "#00000000" },
  "card.rim": { value: "#00000000" },
  "card.text": { token: "pill.text", fallback: "#FFFFFF" },
  "card.muted": { token: "pill.muted", fallback: "#8B8B8B" },
  "card.approve.background": { token: "pill.accept", fallback: "#F2F2F2" },
  "card.approve.text": { token: "pill.accept.text", fallback: "#111111" },
  "card.deny.background": { token: "pill.accessory", fallback: "#FFFFFF1F" },
  "card.deny.text": { token: "pill.text", fallback: "#FFFFFF" },
  "card.font.family": { token: "card.font.family", fallback: "system-ui, -apple-system, \"Segoe UI Variable Text\", \"Segoe UI\", \"Noto Sans\", Ubuntu, Cantarell, sans-serif" },
  "card.font.size": { token: "font.size.large", fallback: "15px" },
  "card.radius": { value: "0px" },
  "card.padding": { value: "0px" },
  "card.button.radius": { value: "999px" },
  /** No button wider than the row it sits in (the card's 440 less its 18 px padding each side): a longer label wraps inside the core's own page, so its end is never cut. */
  "card.button.maxwidth": { value: `${PILL.cardWidth - 2 * 18}px` },
};

/** A token's CSS custom property (lane B's mapping; catalog names hold no hyphen). */
export const tokenProperty = (name: string): string => `--moss-${name.replace(/-/g, "_").replace(/\./g, "-")}`;

// What a resolved value may hold before it goes to a frame: lane B's `isSafeTokenValue`.
const UNSAFE = /[;{}\\@<>\n\r\f\0]|\/\*|url\s*\(|src\s*\(|expression\s*\(|image-set|image\s*\(|element\s*\(|cross-fade|!\s*important/i;
const quotesClosed = (value: string) => (value.match(/"/g)?.length ?? 0) % 2 === 0 && (value.match(/'/g)?.length ?? 0) % 2 === 0;

/** The card values, each read through `read` (a custom property's computed value) or fixed. */
export function resolveCardTokens(sources: Readonly<Record<string, CardTokenSource>>, read: (property: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, source] of Object.entries(sources)) {
    if ("value" in source) {
      out[name] = source.value;
      continue;
    }
    const value = read(tokenProperty(source.token)).trim();
    // A theme's keywords (`system`, `auto`) are the theme engine's to resolve; one left unresolved is no colour.
    const keyword = value === "system" || value === "auto";
    out[name] = value.length > 0 && value.length <= 300 && !keyword && !UNSAFE.test(value) && quotesClosed(value) ? value : source.fallback;
  }
  return out;
}

const same = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);

/**
 * The card values for a card drawn inside the element `ref` points at, read from its computed style after
 * each render and again when the appearance or the document's stylesheets change (a theme swap needs no
 * render of ours). Nothing runs while nothing changes.
 */
export function useCardTokens(sources: Readonly<Record<string, CardTokenSource>>): { ref: RefObject<HTMLDivElement | null>; tokens: Readonly<Record<string, string>> } {
  const ref = useRef<HTMLDivElement | null>(null);
  const [tokens, setTokens] = useState<Readonly<Record<string, string>>>(() => resolveCardTokens(sources, () => ""));
  const sync = useRef(() => {});
  sync.current = () => {
    const el = ref.current;
    if (!el || typeof getComputedStyle !== "function") return;
    const style = getComputedStyle(el);
    const next = resolveCardTokens(sources, (property) => style.getPropertyValue(property));
    setTokens((prev) => (same(prev, next) ? prev : next));
  };
  useLayoutEffect(() => sync.current());
  useEffect(() => {
    const update = () => sync.current();
    const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
    media?.addEventListener?.("change", update);
    const observer = typeof MutationObserver === "function" && typeof document !== "undefined" ? new MutationObserver(update) : null;
    if (observer) {
      observer.observe(document.head, { childList: true, subtree: true, characterData: true });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-appearance"] });
    }
    return () => {
      media?.removeEventListener?.("change", update);
      observer?.disconnect();
    };
  }, []);
  return { ref, tokens };
}
