// What the components of one block share: whether the block is still arriving, what a press may do, and the press
// itself (`Block.tsx`); a form's fields, for the message its buttons send; a field's label, from its FormControl.
import { createContext, type SyntheticEvent } from "react";
import type { ReplyAccent } from "./palette";

/** Only a hosted conversation can take the device's speech turn. */
export const SpeechTurns = createContext<Pick<import("@waifucave/moss-plugin-sdk").TurnsApi, "take"> | undefined>(undefined);

export interface BlockApi {
  /** The block is still arriving: its fields and buttons wait. */
  live: boolean;
  /** A press can become the person's message here (the host gave a send). */
  canSend: boolean;
  /** A press can open a link here (the host gave `onOpenLink`). */
  canOpen: boolean;
  /** Opens a link the person pressed in a card's text, if the host gave `onOpenLink` (the link rule itself is `Link`'s). */
  open(url: string): void;
  /** A real press: runs `run` (OpenUI's action) with `text` as the message it may send. An event the person didn't
   *  make (`isTrusted` false: a page's own click or dispatched event) does nothing. */
  press(event: SyntheticEvent, text: string, run: () => unknown): void;
}

export const BlockContext = createContext<BlockApi>({ live: false, canSend: false, canOpen: false, open: () => undefined, press: () => undefined });

/** The accent a card wears by default: the colour of the bot whose reply it is, set by the host around the reply. Undefined
 *  is neutral (the text colour): an agent's reply has no bot face. This is also where a session's own colour would be
 *  given later (a host provides it here); a card's own `color` replaces it for that card. */
export const AccentContext = createContext<ReplyAccent | undefined>(undefined);

export interface FormApi {
  /** Adds a field (by its name) with its label and a reader of its value as words; returns its removal. */
  register(name: string, label: string, read: () => string): () => void;
  /** One "Label: value" line per field with a value, in the form's order. */
  lines(): string[];
  /** How many buttons the form has: with more than one, the pressed one's label leads its message. */
  buttons: number;
}

export const FormContext = createContext<FormApi | undefined>(undefined);

/** The label a FormControl gives the input inside it, and the id that names it. */
export const FieldLabel = createContext<{ label: string; id: string } | undefined>(undefined);

// A gallery can only show a preview that belongs to this very reply.
export const ReplyPictures = createContext<readonly import("../types").ReplyFileView[]>([]);
