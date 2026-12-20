import { PHONE_BROWSER_ASLEEP } from "./types";

// Refusals and failures, in plain words. Every one becomes a tool error (`isError: true`) the model reads; nothing is
// thrown out of the MCP server.

/** A refusal or failure the tool words itself. */
export class ToolFailure extends Error {}

/**
 * The browser API's error codes, as the core's browser service gives them (`packages/core/src/browser/policy.ts`,
 * `BrowserErrorCode`), with what each means to a model. How a code reaches the plugin host is lane B's to settle; this
 * reads `code` off the error, or `data.code` for a JSON-RPC error, and falls back to the error's own message.
 */
const SENTENCES: Record<string, string> = {
  held: "The person has taken over this tab, so it's theirs until they give it back. You'll be told in this conversation when they do, and you'll be woken for it if you're idle then: until then, work in another tab, do other work, or end your turn and wait; don't retry this tab. (You can still list tabs and take screenshots.)",
  point_stale: "That point came from a screenshot taken at another size: the tab has changed size since. Take a new screenshot and use its points.",
  stalled: "The tab has stopped drawing, so there's no fresh picture of it. Try again in a moment, or reload it.",
  no_tab: "That tab isn't open any more. Use tabs to see the tabs you have.",
  not_yours: "That tab belongs to someone else; you can use only your own tabs.",
  needs_ok: "The person's own browser holds their sign-ins, so a session uses it only after they say yes for that session. Use your own tabs, or ask them.",
  url_refused: "The browser doesn't open that address: only web pages (http and https) and about:blank.",
  no_app: "The MOSS app isn't running on this environment, so its browser isn't either. It starts again by itself; try again shortly.",
  bad_owner: "The browser didn't accept whose tab this is.",
};

/** What the tool says when the person holds a tab, whether it finds out first or the core does. */
export const HELD_SENTENCE = SENTENCES.held!;
/** The same for a tab on the person's phone. */
export const HELD_PHONE_SENTENCE = "The person is using this tab on their phone right now, so it's theirs until they let go of it. Wait and try again, or work in another tab. (You can still list tabs and take screenshots.)";

/** Codes whose own message carries what the model needs. */
const WITH_DETAIL: ReadonlySet<string> = new Set(["method_refused", "bad_viewport", "app_failed"]);

export function errorCode(e: unknown): string | undefined {
  if (typeof e !== "object" || e === null) return undefined;
  const o = e as { code?: unknown; data?: unknown };
  if (typeof o.code === "string") return o.code;
  if (typeof o.data === "object" && o.data !== null) {
    const d = o.data as { code?: unknown; reason?: unknown };
    if (typeof d.code === "string") return d.code;
    if (typeof d.reason === "string") return d.reason;
  }
  return undefined;
}

function messageOf(e: unknown): string {
  const m = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return m.trim().length > 0 ? m.trim() : "no reason given";
}

/** An error from the browser API (or anything else that went wrong under a verb), in words for the model. */
export function describeError(e: unknown, verb: string): string {
  if (e instanceof ToolFailure) return e.message;
  if (e instanceof Error && e.name === "AbortError") return `The ${verb} was stopped before it finished.`;
  const code = errorCode(e);
  if (code !== undefined) {
    // The phone's own answer (its browser sleeps while MOSS isn't open on it) is not about this computer's app.
    // The tab you had there is closed when the phone sleeps, so a tab on a computer works at once once the session attaches back.
    if (code === "no_app" && messageOf(e) === PHONE_BROWSER_ASLEEP) return `The phone's browser is asleep: MOSS isn't open on the phone, so there is nothing to work in, and the tab you had there is closed. Attach to an environment with attach_environment and open a new tab there, or ask the person to open MOSS on the phone and open one there.`;
    if (code === "held" && /on their phone/.test(messageOf(e))) return HELD_PHONE_SENTENCE;
    if (code === "no_computer" && /isn't paired/.test(messageOf(e))) return "That phone isn't paired with this environment any more, so its tabs are closed. Attach to an environment with attach_environment and open a new tab there.";
    const sentence = SENTENCES[code];
    if (sentence !== undefined) return sentence;
    if (WITH_DETAIL.has(code)) return `The browser refused the ${verb}: ${messageOf(e)}`;
  }
  return `The browser couldn't ${verb}: ${messageOf(e)}`;
}
