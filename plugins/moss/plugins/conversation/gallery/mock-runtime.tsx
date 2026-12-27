// A pretend core for the gallery and the tests: the SDK's own test layer (`ui/testing`), with the cards the conversation
// places pending and each sealed frame showing what the core's sealed page would (a field's words, a button's label).
// The words are the MOCK CORE's, in the sealed frames' pages, never the conversation plugin's: the split the app keeps
// (spec §5.5).
import { card as cardMeta, fakeApprovals, runtimeWith, type TestRuntime } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { CardFieldProps, CardMeta } from "@waifucave/moss-plugin-sdk";

type SealedField = CardFieldProps["name"];
export type SealedCardData = Partial<Record<SealedField, string>>;

/** The mock core's option labels, by option id. */
const LABELS: Record<string, string> = {
  allow_once: "Allow once",
  allow_always: "Always allow",
  deny: "Deny",
  approve: "Approve",
  open_link: "Open link",
  decline: "Decline",
  wait: "Wait",
  allow: "Allow",
  later: "Not now",
  "sign-in": "Sign in",
  always: "Always allow",
  session: "Allow until MOSS restarts",
  once: "Allow once",
  refuse: "Refuse",
  builtin: "Use MOSS Code's browser",
  setup: "Set up access",
  connect: "Connect Chrome",
  page: "Show the page again",
  no: "Not now",
};

/** An option's kind, by its id (the mock core's options). */
const KIND: Record<string, "approve" | "deny"> = { allow_once: "approve", allow_always: "approve", approve: "approve", open_link: "approve", deny: "deny", decline: "deny", allow: "approve", wait: "deny", later: "deny", "sign-in": "approve" };

export interface MockRuntimeOptions {
  /** What each card's sealed fields say, by card id: each is pending. */
  cards?: Record<string, SealedCardData>;
  /** A card's options, by card id (else deny and approve). */
  options?: Record<string, readonly string[]>;
  /** The cards that ask whether an app, or the mouse and keyboard, may be used, and the app's icon. */
  access?: Record<string, { kind: "app" | "foreground"; icon?: string }>;
  /** The cards still waiting (else every card in `cards`): an answered one is no longer pending in the core. */
  pending?: readonly string[];
}

/** A pending card as the core would list it, with its options. */
export function mockCard(id: string, options: readonly string[] = ["deny", "approve"], access?: "app" | "foreground"): CardMeta {
  if (access !== undefined) return cardMeta(id, { access, options: [{ id: "always", kind: "approve" }, { id: "session", kind: "approve", more: true }, { id: "once", kind: "approve", more: true }, { id: "refuse", kind: "deny", more: true }] });
  return cardMeta(id, { kind: "tool", options: options.map((o) => ({ id: o, kind: KIND[o] ?? "approve" })) as CardMeta["options"] });
}

/** A test layer with the cards pending and their sealed frames' words. */
export function mockRuntime(options: MockRuntimeOptions = {}, extra: Partial<TestRuntime> = {}): TestRuntime {
  const cards = options.cards ?? {};
  return runtimeWith({
    approvals: fakeApprovals((options.pending ?? Object.keys(cards)).map((id) => mockCard(id, options.options?.[id], options.access?.[id]?.kind))),
    sealedIcon: (cardId) => options.access?.[cardId]?.icon,
    sealedText: (cardId, element) => {
      const [kind, name] = element.split(":") as ["field" | "button" | "say" | "next", string];
      if (kind === "next") return name === "label" ? "Allow and switch to Edits allowed" : "It edits files without asking, and asks before other risky actions.";
      if (kind === "say") return options.access?.[cardId] === undefined || cards[cardId]?.title?.startsWith("Allow ") !== true || cards[cardId]?.reason?.startsWith("macOS asks ") === true ? undefined : "Always allow counts for all bots and agents.";
      return kind === "field" ? cards[cardId]?.[name as SealedField] : LABELS[name] ?? name;
    },
    ...extra,
  });
}
