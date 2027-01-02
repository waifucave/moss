// What the person reads for a failed turn: one plain sentence with what they can do, and the provider's own message only where it is a sentence.
import { describe, expect, test } from "bun:test";
import { AGENT_ERROR_CODES, classifyResult } from "../../src/projector/errors";
import { setAccountProvidersSource } from "../../src/runtime-sdk/account-use";
import { accept, beginTurn, makeProjector, result } from "./harness";
import { failureDiagnostic } from "../../src/projector/errors";
import { agentFailureWords, failureWords, providerSaid, PROVIDER_SAID_MAX, reportWords } from "../../src/projector/failure-words";

const body = (message: string, type = "invalid_request_error") => JSON.stringify({ type: "error", error: { type, message } });
/** A result as the runtime ends a turn on a provider's failure. */
const words = (cls: string, status: number | null, text: string, provider = "anthropic") => {
  const raw = `provider request failed (${cls}): ${status === null ? "" : `HTTP ${status} — `}${text}`;
  const c = classifyResult({ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error", api_error_status: status, result: raw } as never);
  return failureWords(c.code, raw, provider);
};

describe("the usual failures", () => {
  test("the picture rejection belongs only in Details, with no free text following it", () => {
    const technical = "messages.84.content.0.tool_result: all content must be type `text` if `is_error` is true.";
    for (const suffix of ["", " private words"]) {
      const { projector, warnings } = makeProjector();
      beginTurn(projector, "private words");
      const raw = "provider request failed (bad_request): HTTP 400 — " + body(technical + suffix);
      const [event] = accept(projector, result({ is_error: true, terminal_reason: "api_error", api_error_status: 400, result: raw }));
      expect(event).toMatchObject({ type: "agent_error", code: "malformed_request", message: "MOSS couldn't send this chat in a format the provider accepts. Nothing was lost. Shortening the chat summarizes earlier messages so you can continue." });
      if (event?.type !== "agent_error") throw new Error("no error");
      expect(event.detail).toBe(suffix ? undefined : technical);
      expect(JSON.stringify(warnings)).not.toMatch(/private words|tool_result|is_error/);
    }
  });
  for (const [cls, status, message, code, wordsToFind] of [
    ["bad_request", 400, "messages.3.content.0: unexpected tool_use_id found in tool_result blocks. Each tool_result must match a tool_use.", "malformed_request", "MOSS couldn't send this chat"],
    ["bad_request", 400, "No tool output found for function call call_2", "malformed_request", "MOSS couldn't send this chat"],
    ["bad_request", 422, "An assistant message with tool_calls must be followed by tool messages", "malformed_request", "MOSS couldn't send this chat"],
    ["bad_request", 400, "The number of function response parts must match the number of function call parts", "malformed_request", "MOSS couldn't send this chat"],
    ["bad_request", 400, "The number of toolResult blocks exceeds the number of toolUse blocks", "malformed_request", "MOSS couldn't send this chat"],
    ["bad_request", 400, "Too many images in the request", "image_limit", "fewer or smaller"],
    ["bad_request", 400, "The prompt is too long", "context_overflow", "too long"],
    ["bad_request", 409, "conflict", "request_conflict", "in a moment"],
    ["bad_request", 400, "Something went wrong", "bad_request", "model settings"],
    ["auth", 403, "permission denied", "access_denied", "denied access"],
    ["auth", 400, "Incorrect API key provided", "auth", "sign-in"],
    ["billing", 429, "insufficient quota", "billing", "credit"],
    ["rate_limit", 402, "retry later", "rate_limit", "Wait a moment"],
    ["timeout", 408, "timeout", "network", "stopped answering"],
    ["server", 503, "busy", "server", "busy"],
    ["capability", null, "unsupported setting", "bad_request", "as it is set"],
  ] as const) test(cls + " " + status + " " + message, () => {
    const raw = "provider request failed (" + cls + "): " + (status ? "HTTP " + status + " — " + body(message) : message);
    const frame = { type: "result", subtype: "success", terminal_reason: "api_error", api_error_status: status, result: raw } as const;
    expect(classifyResult(frame).code).toBe(code);
    expect(agentFailureWords(raw)).toContain(wordsToFind);
  });

  test("a coding session whose chat no longer fits reads the same sentence as a bot's, never the runtime's own account of it", () => {
    const raw = "The conversation no longer fits the model's context window: the reactive compaction did not run (there is nothing to compact: the whole conversation (1 message(s)) already fits inside the 4-pair retention window).";
    expect(agentFailureWords(raw, "anthropic")).toBe("This chat is too long for the model. Shorten it to make room.");
    expect(agentFailureWords(raw, "local")).toBe("That was too much for the local model at once. Send less, or choose another model.");
  });

  test("a malformed tool history has one safe diagnostic and no provider echo in the event or report", () => {
    const { projector, warnings } = makeProjector();
    beginTurn(projector, "private prompt");
    const raw = "provider request failed (bad_request): HTTP 400 — " + body("messages.4: tool_use ids were found without tool_result blocks immediately after. private prompt");
    const frames = accept(projector, result({ is_error: true, terminal_reason: "api_error", api_error_status: 400, result: raw }));
    expect(frames[0]).toMatchObject({ type: "agent_error", code: "malformed_request", message: agentFailureWords(raw) });
    expect(warnings).toContain("turn failed kind=malformed_request provider_code=invalid_request_error status=400");
    expect(JSON.stringify([frames, warnings, reportWords(raw)])).not.toMatch(/private prompt|tool_use|Try again/i);
    const hostile = { type: "result", subtype: "success", result: body("example", "private_prompt"), api_error_status: 400 } as const;
    expect(failureDiagnostic("bad_request", hostile)).toBe("turn failed kind=bad_request provider_code=400 status=400");
  });
  test("a request that got no answer is logged with a name for why, never the runtime's words", () => {
    const logged = (raw: string) => failureDiagnostic("network", { type: "result", subtype: "success", result: raw, api_error_status: null } as never);
    expect(logged("provider request failed (network): Unable to connect. Is the computer able to access the url?")).toBe("turn failed kind=network provider_code=unknown status=unknown cause=refused");
    expect(logged("provider request failed (network): read EPIPE, private words")).toBe("turn failed kind=network provider_code=unknown status=unknown cause=EPIPE");
    expect(logged("provider request failed (network): private words")).toBe("turn failed kind=network provider_code=unknown status=unknown cause=other");
  });

  test("each says what happened and what to do", () => {
    expect(words("network", null, "fetch failed")).toBe("Anthropic can't be reached. Check your internet connection, then try again.");
    expect(words("stall", null, "no bytes for 90s")).toBe("Anthropic stopped answering. Try again.");
    expect(words("rate_limit", 429, body("Too many", "rate_limit_error"))).toBe("You have reached Anthropic's limit for now. Wait a moment, then try again.");
    expect(words("server", 529, body("Overloaded", "overloaded_error"))).toBe("Anthropic is busy or not working right now. Try again in a moment.");
    expect(words("auth", 401, body("invalid x-api-key", "authentication_error"))).toBe("Anthropic didn't accept your key or sign-in. Check it in Settings, then try again.");
    expect(words("bad_request", 404, body("model: old-model", "not_found_error"))).toBe("Anthropic couldn't find this model. Choose an available model.");
    expect(words("bad_request", 400, "")).toBe("Anthropic couldn't accept the request from MOSS. Check the model settings.");
    expect(failureWords("context_overflow", "The conversation no longer fits the model's context window: prompt is too long.", "anthropic"))
      .toBe("This chat is too long for the model. Shorten it to make room.");
  });

  test("no credit is said as such also where it comes as a 400, by the runtime's own class", () => {
    expect(words("billing", 400, body("Your credit balance is too low to access the Anthropic API.")))
      .toBe("Your account with Anthropic has no credit left or has reached its spending limit. Add credit there, or choose another model. Anthropic said: Your credit balance is too low to access the Anthropic API.");
  });

  test("no key at all isn't a key that was refused", () => {
    expect(words("auth", null, "no credential for the request: no key for anthropic")).toBe("MOSS has no working key or sign-in for Anthropic. Add one in Settings, then try again.");
    expect(words("auth", null, "the provider ended the stream with an error frame (authentication_error)")).toContain("didn't accept your key or sign-in");
  });

  test("a plan's used-up window isn't told to wait a moment", () => {
    expect(words("rate_limit", 429, "usage limit reached (plan: plus) — resets in 42 min", "codex-oauth")).toContain("is used up for now. Try again later, or choose another model.");
  });

  test("a server on the person's own environment is told to be started, not to check the internet", () => {
    const w = words("network", null, "Unable to connect", "ollama-local");
    expect(w).toContain("Check that it is running");
    expect(w).not.toContain("internet");
  });

  test("a provider the catalog doesn't have is still a sentence", () => {
    expect(words("bad_request", 400, body("The value is out of range here."), "nobody")).toBe("The provider couldn't accept the request from MOSS. Check the model settings.");
    expect(failureWords("network")).toBe("The provider can't be reached. Check your internet connection, then try again.");
  });
});

describe("the provider's own message", () => {
  test("stands after the sentence, taken out of the body of any dialect", () => {
    const said = "This request has too many pictures.";
    for (const b of [body(said), JSON.stringify({ error: said }), JSON.stringify({ message: said }), JSON.stringify([{ error: { message: said } }]), said]) expect(providerSaid(`HTTP 400 — ${b}`)).toBe(said);
    expect(providerSaid(`provider request failed (bad_request): the provider ended the stream with an error frame (invalid_request_error): ${said}`)).toBe(said);
  });

  test("a body cut short gives its message when that came whole, and nothing when it didn't", () => {
    expect(providerSaid('HTTP 400 — {"type":"error","error":{"message":"The whole of it is here.","type":"inv...')).toBe("The whole of it is here.");
    expect(providerSaid('HTTP 400 — {"type":"error","error":{"message":"Only the beginning of')).toBeUndefined();
  });

  test("no word, no page, no body and no key is ever drawn", () => {
    for (const b of [body("Overloaded"), "<html><body>Bad gateway for you</body></html>", body('the field {"a":1} is wrong here'), "", "{}"]) expect(providerSaid(`HTTP 502 — ${b}`)).toBeUndefined();
    expect(providerSaid(`HTTP 401 — ${body("The key sk-abcdefghijklmnop1234 is not valid.")}`)).toBe("The key [redacted] is not valid.");
    expect(providerSaid("fetch failed for some reason")).toBeUndefined();
    expect(providerSaid("HTTP 500 — " + body("messages.84.content.0.tool_result: all content must be type `text` if `is_error` is true."))).toBeUndefined();
  });

  test("a long one ends with a sentence", () => {
    const said = providerSaid(`HTTP 400 — ${body(`The first sentence says what is wrong with it. ${"And then it goes on ".repeat(30)}.`)}`)!;
    expect(said).toBe("The first sentence says what is wrong with it.");
    expect(providerSaid(`HTTP 400 — ${body("word ".repeat(200))}`)).toBeUndefined();
    expect(said.length).toBeLessThanOrEqual(PROVIDER_SAID_MAX);
  });
});

test("every class has a sentence of its own: whole, with no word of the engine's insides", () => {
  for (const code of AGENT_ERROR_CODES) {
    const w = failureWords(code, undefined, "anthropic");
    expect(w).toMatch(/^[A-Z].*\.$/);
    expect(w).not.toMatch(/runtime|daemon|engine|frame|HTTP|\bSDK\b|provider request|[{}]|undefined/);
  }
});

describe("a failure an agent hands over as text", () => {
  test("words of MOSS's own runtime get their class's sentence, with the provider that was asked", () => {
    const none = "provider request failed (auth): no credential for the request: no key is stored for this model";
    expect(agentFailureWords(none, "anthropic")).toBe("MOSS has no working key or sign-in for Anthropic. Add one in Settings, then try again.");
    expect(agentFailureWords(none)).toBe("MOSS has no working key or sign-in for the provider. Add one in Settings, then try again.");
    expect(agentFailureWords("provider request failed (network): fetch failed")).toBe("The provider can't be reached. Check your internet connection, then try again.");
    expect(agentFailureWords(`provider request failed (server): HTTP 529 — ${body("Overloaded", "overloaded_error")}`, "anthropic")).toBe("Anthropic is busy or not working right now. Try again in a moment.");
    expect(agentFailureWords(`provider request failed (billing): HTTP 400 — ${body("Your credit balance is too low.")}`, "anthropic")).toStartWith("Your account with Anthropic has no credit left");
  });
});

describe("an agent of another maker, which names no class", () => {
  test("its own sentence stays; a body in it becomes its message", () => {
    expect(agentFailureWords("You've hit your usage limit. Try again at 3 PM.")).toBe("You've hit your usage limit. Try again at 3 PM.");
    expect(agentFailureWords("expected <string> but got a number")).toBe("expected <string> but got a number");
    expect(agentFailureWords(`unexpected status 401: ${JSON.stringify({ error: { message: "Your sign-in has run out." } })}`)).toBe("The agent couldn't go on. It was told: Your sign-in has run out.");
    expect(agentFailureWords('stream error: {"code":-32603}')).toBe("The agent couldn't go on. Try again.");
  });
});

describe("a provider that isn't known, and one that has no plan", () => {
  test("no name is said in the middle of the sentence either", () => {
    expect(failureWords("billing")).toBe("Your account with the provider has no credit left or has reached its spending limit. Add credit there, or choose another model.");
    expect(failureWords("server")).toBe("The provider is busy or not working right now. Try again in a moment.");
  });

  test("a free allowance that is used up is said as such, never as a refused message or a plan", () => {
    setAccountProvidersSource(() => new Set(["moss-cloud"]));
    try {
      const w = words("rate_limit", 429, "usage limit reached — resets in 90 min", "moss-cloud");
      expect(w).toEndWith(" is used up for now. Try again later, or choose another model.");
      expect(w).not.toMatch(/refused|plan/);
    } finally {
      setAccountProvidersSource(undefined);
    }
  });
});

describe("a failed report that came as text alone", () => {
  const raw = (cls: string, rest: string) => `provider request failed (${cls}): ${rest}`;

  test("a provider's failure becomes the sentence, a run's after how it ended", () => {
    expect(reportWords(raw("bad_request", `HTTP 400 — ${body("The value is out of range here.")}`))).toBe("The provider couldn't accept the request from MOSS. Check the model settings.");
    expect(reportWords(raw("billing", "HTTP 400 — {}"))).toStartWith("Your account with the provider has no credit left");
    expect(reportWords(raw("network", "fetch failed"))).toBe("The provider can't be reached. Check your internet connection, then try again.");
    expect(reportWords(`After its last turn it said:\nAll good.\n\nThis turn:\n${raw("server", "HTTP 529 — {}")}`)).toBe("The provider is busy or not working right now. Try again in a moment.");
    expect(reportWords(`The run failed (error): ${raw("server", "HTTP 529 — {}")}`)).toBe("The run failed. The provider is busy or not working right now. Try again in a moment.");
    expect(reportWords(`Internal error: ${body("The model is not there any more.")}`)).toBe("The agent couldn't go on. It was told: The model is not there any more.");
  });

  test("words that read well stay: an agent's own, MOSS Cloud's line, an answer with code in it", () => {
    for (const text of ["", "The run was stopped.", "The run failed (error).", "The run failed (error): the disk is full",
      "The run failed (error): MOSS Cloud is used up for today. This run was skipped; the routine runs again at its next time.",
      'I wrote the settings:\n{"theme": "dark"}', "The page answers HTTP 404 — not found."]) expect([text, reportWords(text)]).toEqual([text, undefined]);
  });
});
