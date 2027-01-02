// A notice's `approval` (a bot's command that waited for the person) goes to another computer only when its hello names
// `LINK_FEATURE_APPROVAL_NOTE`: an older MOSS gets the notice without the field, and takes it. A failure's sentence for the person (`said`) likewise.
import { describe, expect, test } from "bun:test";
import { DEVICES_METHODS, LINK_FEATURE_APPROVAL_NOTE, LINK_FEATURE_OUTSIDE, LINK_FEATURE_SAID, LINK_FEATURE_SUMMARY, LINK_FEATURE_UNASKED } from "@waifucave/moss-protocol";
import { z } from "zod";
import type { DeliveredInput } from "../../contracts/session-host";
import { inputForPeer, linkDeliverySender, mountSessionDelivery } from "../bot-relay";

const notice: DeliveredInput = {
  from: "notice", label: "Command approval", text: "The person declined your Bash command; it did not run",
  approval: { callId: "call_1", tool: "Bash", command: "make", outcome: "declined" },
};

/** The notice as `link.session.deliver` took it before the field. */
const OLDER_NOTICE = z.strictObject({ from: z.literal("notice"), label: z.string().min(1).max(120), text: z.string() });

/** A paired computer whose hello named `features`; what each request carried is kept. */
function peer(features: readonly string[] | undefined) {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  const link = {
    view: () => ({ peer: "dev-laptop", up: true, ...(features === undefined ? {} : { features: [...features] }) }),
    request: async (method: string, params: unknown) => { sent.push({ method, params: params as Record<string, unknown> }); return { disposition: "turn", seq: 1 }; },
  };
  const sender = linkDeliverySender({
    transport: { connect: async () => link as never },
    registry: { list: () => [{ id: "dev-laptop", runsCore: true, computer: "Laptop" }] as never },
    self: () => "Studio",
  });
  return { sender, sent };
}

describe("a notice's approval field and an older environment", () => {
  test("an environment that names the feature gets the field; one that doesn't gets the notice without it, which its schema takes", async () => {
    const newer = peer([LINK_FEATURE_APPROVAL_NOTE]);
    await newer.sender.deliver("Laptop", "b_alpha", notice, { deliveryId: "approval-call_1" });
    expect((newer.sent[0]!.params["input"] as Record<string, unknown>)["approval"]).toEqual(notice.from === "notice" ? notice.approval : undefined);

    for (const features of [[], undefined]) {
      const older = peer(features);
      await older.sender.deliver("Laptop", "b_alpha", notice, { deliveryId: "approval-call_1" });
      const params = older.sent[0]!.params;
      expect(params["input"]).toEqual({ from: "notice", label: "Command approval", text: "The person declined your Bash command; it did not run" });
      expect(params["deliveryId"]).toBe("approval-call_1");
      // The notice as an older computer's strict form reads it (no field it doesn't name): accepted.
      expect(OLDER_NOTICE.safeParse(params["input"]).success).toBe(true);
      expect(OLDER_NOTICE.safeParse(newer.sent[0]!.params["input"]).success).toBe(false);
    }
  });

  test("an agent's report goes without how long it took, which an older MOSS would refuse", async () => {
    const { sender, sent } = peer([LINK_FEATURE_APPROVAL_NOTE]);
    await sender.deliver("Laptop", "b_alpha", { from: "task-notification", agent: "a_1", backend: "x", stopReason: "end_turn", text: "Done.", transcript: "t", tookMs: 5_000 }, { deliveryId: "r1" });
    expect(sent[0]!.params["input"]).toEqual({ from: "task-notification", agent: "a_1", backend: "x", stopReason: "end_turn", text: "Done.", transcript: "t" });
  });

  test("who began the turn a message comes from goes where it is taken; an older environment gets the message without it", async () => {
    const report = { from: "task-notification", agent: "a_1", backend: "x", stopReason: "end_turn", text: "Done.", transcript: "t" } as const;
    for (const plain of [{ from: "session", session: "c_1", text: "Hi." }, { from: "bot", bot: "luna", session: "b_luna", text: "Hi." }, { from: "agent", agent: "s_1", text: "Hi." }, report] as DeliveredInput[]) {
    for (const [field, feature] of [["unasked", LINK_FEATURE_UNASKED], ["outside", LINK_FEATURE_OUTSIDE]] as const) {
      const input = { ...plain, [field]: true } as DeliveredInput, newer = peer([feature]), older = peer([LINK_FEATURE_SUMMARY]);
      await newer.sender.deliver("Laptop", "b_alpha", input, { deliveryId: "delivery-6" });
      await older.sender.deliver("Laptop", "b_alpha", input, { deliveryId: "delivery-7" });
      expect([newer.sent[0]!.params["input"], older.sent[0]!.params["input"]]).toMatchObject([{ [field]: true }, plain]);
      expect(older.sent[0]!.params["input"]).not.toHaveProperty(field);
      expect(DEVICES_METHODS.linkSessionDeliver.params.safeParse(newer.sent[0]!.params).error).toBeUndefined();
    }
    }
  });

  test("a message's one line for the person goes where it is taken; an older environment gets the message as it always did", async () => {
    const older = z.discriminatedUnion("from", [
      z.strictObject({ from: z.literal("session"), session: z.string(), text: z.string(), depth: z.number().optional() }),
      z.strictObject({ from: z.literal("bot"), bot: z.string(), session: z.string(), text: z.string(), depth: z.number().optional() }),
      z.strictObject({ from: z.literal("agent"), agent: z.string(), text: z.string(), depth: z.number().optional() }),
    ]);
    const plain: DeliveredInput[] = [{ from: "session", session: "c_1", text: "Hi." }, { from: "bot", bot: "luna", session: "b_luna", text: "Hi." }, { from: "agent", agent: "s_1", text: "Hi." }];
    for (const input of plain) {
      const withLine = { ...input, summary: "A greeting" } as DeliveredInput;
      const newer = peer([LINK_FEATURE_SUMMARY]);
      await newer.sender.deliver("Laptop", "b_alpha", withLine, { deliveryId: "delivery-4" });
      expect(newer.sent[0]!.params["input"]).toEqual({ ...withLine, depth: 0 });
      expect(DEVICES_METHODS.linkSessionDeliver.params.safeParse(newer.sent[0]!.params).error).toBeUndefined();
      const before = peer([LINK_FEATURE_SAID]);
      await before.sender.deliver("Laptop", "b_alpha", withLine, { deliveryId: "delivery-5" });
      expect(before.sent[0]!.params["input"]).toEqual({ ...input, depth: 0 });
      expect(older.safeParse(before.sent[0]!.params["input"]).success).toBe(true);
    }
  });

  const RAW = 'provider request failed (server): HTTP 529 — {"type":"error"}';
  const report: DeliveredInput = { from: "task-notification", agent: "a_1", backend: "x", stopReason: "error", text: RAW, transcript: "t" };
  const run: DeliveredInput = { from: "routine", routine: "r", name: "R", sideThread: "t_12345678", text: `The run failed (error): ${RAW}`, failed: true, notify: true };
  /** Both as `link.session.deliver` took them before `said`. */
  const OLDER = z.discriminatedUnion("from", [
    z.strictObject({ from: z.literal("task-notification"), agent: z.string(), backend: z.string(), stopReason: z.string(), text: z.string(), transcript: z.string() }),
    z.strictObject({ from: z.literal("routine"), routine: z.string(), name: z.string(), sideThread: z.string(), text: z.string(), failed: z.boolean(), notify: z.boolean() }),
  ]);

  test("a failure's sentence for the person goes where it is taken, on a report and on a run's result; an older environment gets them without it", async () => {
    for (const input of [report, run]) {
      const withWords = { ...input, said: "Anthropic is busy." } as DeliveredInput;
      const newer = peer([LINK_FEATURE_SAID]);
      await newer.sender.deliver("Laptop", "b_alpha", withWords, { deliveryId: "delivery-2" });
      expect(newer.sent[0]!.params["input"]).toEqual(withWords);
      expect(DEVICES_METHODS.linkSessionDeliver.params.safeParse(newer.sent[0]!.params).error).toBeUndefined();
      expect(OLDER.safeParse(newer.sent[0]!.params["input"]).success).toBe(false);
      for (const features of [[LINK_FEATURE_APPROVAL_NOTE], undefined]) {
        const older = peer(features);
        await older.sender.deliver("Laptop", "b_alpha", withWords, { deliveryId: "delivery-3" });
        expect(older.sent[0]!.params["input"]).toEqual(input);
        expect(OLDER.safeParse(older.sent[0]!.params["input"]).success).toBe(true);
      }
    }
  });

  test("a failure that comes without the sentence is worded on arrival, its text as it came; one that has it, and any other input, stays as sent", async () => {
    const took: DeliveredInput[] = [];
    let door!: (raw: unknown, from: string) => Promise<unknown>;
    mountSessionDelivery(
      { handle: (_m: string, fn: typeof door) => { door = fn; return () => {}; } } as never,
      { get: () => ({ id: "studio", runsCore: true, computer: "Studio" }) } as never,
      async (_session, input) => { took.push(input); return { disposition: "turn", seq: 1 }; },
    );
    const busy = "The provider is busy or not working right now. Try again in a moment.";
    const plain = { ...run, text: "The run failed (error): the disk is full" } as DeliveredInput;
    const inputs = [report, run, { ...report, said: "Anthropic is busy." } as DeliveredInput, plain, { ...report, stopReason: "end_turn" } as DeliveredInput];
    for (const input of inputs) await door({ id: "b_alpha", computer: "Studio", input }, "studio");
    expect(took).toEqual([{ ...report, said: busy }, { ...run, said: `The run failed. ${busy}` }, ...inputs.slice(2)] as DeliveredInput[]);
  });

  test("anything but a notice with the field goes as it is", () => {
    const plain: DeliveredInput = { from: "notice", label: "Not delivered", text: "x" };
    expect(inputForPeer(plain, [])).toBe(plain);
    // (A MOSS from before 2026-12-29 takes a message between sessions that says no count as the last one it lets through.)
    const bot: DeliveredInput = { from: "bot", bot: "alpha", session: "b_alpha", text: "hi" };
    expect(inputForPeer(bot, undefined)).toEqual({ ...bot, depth: 0 } as unknown as DeliveredInput);
    expect(inputForPeer(notice, [LINK_FEATURE_APPROVAL_NOTE])).toBe(notice);
  });
});
