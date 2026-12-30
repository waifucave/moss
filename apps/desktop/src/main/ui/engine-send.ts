// The user's words to the engine (`user.send`), and what a refusal of the engine's reaches the composer as. The engine's refusals
// (an agent's computer is off, an older MOSS that can't take the message, an agent that can't start that way) carry a sentence meant for
// the person; the app's own checks (`LayerError`s in electron.ts and `userSend`) are internal wording and are never shown as they are.
// An engine refusal is passed on as a `LayerError` whose text starts with `ENGINE_SAID`; the composer (plugins/moss/plugins/composer)
// shows what follows it and nothing else as the reason. Anything without the mark keeps the composer's own lines.
import { LayerError } from "./runtime";
import { sendWith, type SentFile } from "./sent-with";
import { RpcCallError } from "../protocol/client";

/** The mark in front of an engine sentence; the composer's client reads the same text (it can't import from the app). */
export const ENGINE_SAID = "the engine said: ";

/** The engine's error codes (a contract's `code`, carried in the answer's `data.code`) whose message is a sentence for the person:
 *  `refused` and `computer_offline` ("Not delivered: Studio is off"), `bot_asleep` (no link to the bot's computer), `closed` (the
 *  agent's session has ended) and `not_main` ("Not delivered: <session> runs on Studio; send it there."). Every other code (`invalid`,
 *  `failed`, an internal error, a timeout…) is not shown. */
const PERSON_CODES: ReadonlySet<string> = new Set(["refused", "computer_offline", "bot_asleep", "closed", "not_main"]);

const MAX = 240;

/** The sentence of an engine refusal, as plain text (no control characters, one line, at most MAX characters), or undefined when the
 *  error isn't one of the engine's person-facing refusals. */
export function engineSentence(err: unknown): string | undefined {
  if (!(err instanceof RpcCallError)) return undefined;
  const code = typeof err.data === "object" && err.data !== null ? (err.data as { code?: unknown }).code : undefined;
  if (typeof code !== "string" || !PERSON_CODES.has(code)) return undefined;
  const text = err.message.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
  if (text === "") return undefined;
  return text.length <= MAX ? text : text.slice(0, MAX).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/** The call `user.send` makes for the user's words. A refusal of the engine's with a sentence for the person is thrown as that
 *  sentence under the mark; any other failure is thrown as it is (the composer then says its general line). `log` gets the reason's
 *  kind only, never the words or the sentence. */
export async function requestUserSend(
  client: { request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T> },
  params: unknown,
  log: (line: string) => void,
  kind: (err: unknown) => string,
): Promise<{ seq?: number }> {
  return saying(() => client.request<{ seq?: number }>("user.send", params, 30_000), log, kind);
}

/** The same for the user's words to a coding session with files: they go there a piece at a time, then the words. */
export async function requestSendWith(
  client: { request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T> },
  session: string, text: string, images: { mediaType: string; data: string }[], files: SentFile[],
  log: (line: string) => void,
  kind: (err: unknown) => string,
  wait = false,
): Promise<{ seq?: number }> {
  return saying(() => sendWith((method, params) => client.request(method, params, 90_000), session, text, images, files, wait), log, kind);
}

/** The person's press on a part that opens a talk to one session (`useTalk`): the engine keeps it from here on. */
export async function requestTalk<T>(
  client: { request<R>(method: string, params?: unknown, timeoutMs?: number): Promise<R> },
  params: { session: string; environment?: string; plugin: string; window: string },
  log: (line: string) => void,
  kind: (err: unknown) => string,
): Promise<T> {
  return saying(() => client.request<T>("talk.open", params, 30_000), log, kind, "talk.open");
}

async function saying<T>(send: () => Promise<T>, log: (line: string) => void, kind: (err: unknown) => string, what = "user.send"): Promise<T> {
  try {
    return await send();
  } catch (err) {
    log(`send: the core refused ${what} (${kind(err)})`);
    const said = engineSentence(err);
    if (said !== undefined) throw new LayerError(`${ENGINE_SAID}${said}`);
    throw err;
  }
}

/** A talk ends as this computer goes to sleep, and again as it wakes: the word before the sleep may not have got out, and a talk left open would cost money and
 *  hold the microphone. */
export function endTalksWithSleep(power: { on(event: "suspend" | "resume", fn: () => void): unknown }, end: () => void): void {
  power.on("suspend", end);
  power.on("resume", end);
}
