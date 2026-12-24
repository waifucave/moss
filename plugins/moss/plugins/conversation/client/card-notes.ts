// What the person writes on a permission card to go with their answer. The app keeps it and sends it with the press; this page keeps it too, so that
// words which never went are said to be so, with the words: the request answered in another place, gone before they answered, or an app that didn't
// take them. What says a note went is the conversation itself: the person's own message with those words, since the card was asked.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ConversationItem } from "./types";

interface Held { session: string; asked: number; text: string }

const held = new Map<string, Held>();
const listeners = new Set<() => void>();
let version = 0;
const changed = (): void => { version++; for (const fn of [...listeners]) fn(); };
const listen = (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** The words as they are compared and sent: what stands round them doesn't count. */
const plain = (text: string): string => text.trim();

/** What the person has written on a card now; an empty text takes it back. */
export function writeNote(session: string, card: { cardId: string; at: number }, text: string): void {
  if (plain(text) === "") { if (!held.delete(card.cardId)) return; } else held.set(card.cardId, { session, asked: card.at, text });
  changed();
}

/** What they wrote on it before, when the card is drawn again (they looked at another session meanwhile). */
export const noteOn = (session: string, card: string): string => { const n = held.get(card); return n?.session === session ? n.text : ""; };

/** How long a note's message may come after its card is over before the page says it didn't. */
export const NOTE_GRACE_MS = 2_000;

/** Where a note stands: it went as the person's message, its card still asks, or its card is over without it (a card that is over isn't drawn). */
export function noteStands(note: { card: string; asked: number; text: string }, items: readonly ConversationItem[]): "waits" | "went" | "left" {
  if (items.some((i) => i.kind === "user" && i.at >= note.asked && plain(i.text) === plain(note.text))) return "went";
  return items.some((i) => i.kind === "approval" && i.cardId === note.card && i.state === "pending") ? "waits" : "left";
}

/** The first note of this session that stayed behind, and the way to be done with it. `items`: undefined while the conversation isn't loaded. */
export function useLeftNote(session: string, items: readonly ConversationItem[] | undefined, graceMs = NOTE_GRACE_MS): { card: string; text: string; done(): void } | undefined {
  const now = useSyncExternalStore(listen, () => version, () => version);
  const [due, setDue] = useState<ReadonlySet<string>>(new Set());
  const stands = useMemo(() => (items === undefined ? [] : [...held].filter(([, n]) => n.session === session).map(([card, n]) => ({ card, text: n.text, is: noteStands({ card, ...n }, items) }))), [session, items, now]);
  const left = stands.filter((n) => n.is === "left").map((n) => n.card).join(" ");
  useEffect(() => {
    const went = stands.filter((n) => n.is === "went");
    for (const n of went) held.delete(n.card);
    if (went.length > 0) changed();
  }, [stands]);
  useEffect(() => {
    if (left === "") return;
    const t = setTimeout(() => setDue((d) => new Set([...d, ...left.split(" ")])), graceMs);
    return () => clearTimeout(t);
  }, [left, graceMs]);
  const first = stands.find((n) => n.is === "left" && due.has(n.card));
  return first === undefined ? undefined : { card: first.card, text: plain(first.text), done: () => { if (held.delete(first.card)) changed(); } };
}
