// `session.stagePicture` (PH3 follow-up, 2026-11-24): a picture from a paired phone, in chunks. The phone's link ends a stream at 1 MiB a frame
// (`IROH_MAX_FRAME_BYTES`), so `session.stageImage`'s single request (sized to the desktop's 8 MiB line) cannot carry an ordinary photo from a
// phone; a 4 MiB picture goes here in 512 KiB chunks, each request under the frame, is checked by its first bytes at once and as a whole at the
// end by the desktop door's own checks, and is named by the phone's next `session.send` as `images`. The desktop's `session.stageImage` is untouched.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { ContractError } from "../../contracts/common";
import { join } from "node:path";
import { IROH_MAX_FRAME_BYTES, STAGE_FILE_CHUNK_BYTES, STAGE_IMAGE_MAX_BYTES, type Caller } from "@waifucave/moss-protocol";
import { FakeClock } from "../../contracts/fakes/clock";
import { taskPictures } from "../../agents/task-pictures";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { pairedPhone } from "../../agents/tests/phone";
import type { StageLimits } from "../staged-files";
import { boot, removeTemps, tempDir } from "./fixtures";
import { doored } from "../../links/tests/doored";
import { KeptThere, type KeptThereOptions } from "../../sessions/kept-there";
import type { BotRelay } from "../service";

const oldTmp = process.env.MOSS_TMPDIR;
afterEach(() => {
  removeTemps();
  if (oldTmp === undefined) delete process.env.MOSS_TMPDIR;
  else process.env.MOSS_TMPDIR = oldTmp;
});

const DESKTOP: Caller = { kind: "user", client: "app" };
const b64 = (s: Uint8Array) => Buffer.from(s).toString("base64");

/** A picture of `size` bytes that begins as a JPEG does (the bytes are never decoded, only told by their first bytes). */
const jpeg = (size: number, fill = 7): Uint8Array => {
  const out = new Uint8Array(size).fill(fill);
  out.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01].slice(0, size), 0);
  return out;
};
const png = (size: number): Uint8Array => {
  const out = new Uint8Array(size).fill(3);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return out;
};

async function setup(o: { limits?: Partial<StageLimits>; relay?: BotRelay; /** What another environment answers. */ ask?: KeptThereOptions["ask"] } = {}) {
  const clock = new FakeClock();
  const userHome = tempDir();
  // A picture is staged in the session's own temp folder: this test's is inside its own temp home.
  process.env.MOSS_TMPDIR = join(userHome, "os-tmp");
  mkdirSync(process.env.MOSS_TMPDIR, { recursive: true });
  const home = join(userHome, ".moss");
  mkdirSync(home, { recursive: true });
  const phone = await pairedPhone(clock);
  const b = await boot({ home, userHome, clock, plugins: [], botSource: "records", computer: "Studio", ...(o.relay === undefined ? {} : { relay: o.relay }) });
  const kept = o.ask === undefined ? undefined : new KeptThere({ host: b.host, ask: o.ask, send: (computer, id, input, message) => b.bots.sendUserToSession(computer, id, input, message) });
  const all = doored(b.side.methods({ localDevice: "studio0000000000000", phoneMay: phone.mayStart, ...(kept === undefined ? {} : { there: kept, composer: { models: async () => ({ models: [] }), commands: () => [] } }), ...(o.limits === undefined ? {} : { stageLimits: o.limits }) }), () => kept, phone.mayStart);
  /** Every request a call makes, measured as the phone link would carry it. */
  const frames: number[] = [];
  const call = (method: string, params: unknown, caller: Caller = phone.caller()) => {
    frames.push(Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: 9007199254740991, method, params })));
    return all[method]!(params, { caller } as never) as Promise<Record<string, any>>;
  };
  await call("bot.create", { name: "Nova" }, DESKTOP);
  frames.length = 0;
  const session = b.bots.mainSession("nova");
  b.host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "claude-code" }, new FakeSessionDriver({ canFold: false }));
  const picture = async (id: string, mediaType: string, bytes: Uint8Array, caller: Caller = phone.caller(), chunk = STAGE_FILE_CHUNK_BYTES) => {
    let r = await call("session.stagePicture", { id, mediaType, size: bytes.length, dataBase64: b64(bytes.subarray(0, chunk)) }, caller);
    for (let at = chunk; at < bytes.length; at += chunk) r = await call("session.stagePicture", { id, upload: r.upload, offset: at, dataBase64: b64(bytes.subarray(at, at + chunk)) }, caller);
    return r;
  };
  const spool = join(home, "transcripts", ".staged-files");
  return { clock, userHome, home, phone, b, call, session, picture, frames, all, spool };
}
type S = Awaited<ReturnType<typeof setup>>;
const fail = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const sentInput = (s: S, id: string) => (s.b.host.history(id, { afterSeq: -1, limit: 200 }).filter((r) => r.type === "input" && r.input.from === "user").at(-1) as { input: { images?: { n: number; path: string }[] } } | undefined)?.input;

describe("a picture for a session another environment keeps", () => {
  test("from the desktop and from a phone it is staged there, the message names it there, and nothing of it stays here", async () => {
    const there: { computer: string; id: string; mediaType: string; bytes: number }[] = [];
    const sent: { computer: string; id: string; images?: unknown }[] = [];
    const s = await setup({
      ask: async (computer, call, params) => {
        expect([call, params["method"]]).toEqual(["session.act", "session.stageImage"]);
        const p = params["params"] as { id: string; mediaType: string; dataBase64: string };
        there.push({ computer, id: p.id, mediaType: p.mediaType, bytes: Buffer.from(p.dataBase64, "base64").length });
        return { path: `/laptop/received/${p.id}/images/image_${there.length}.jpg` };
      },
      relay: { sendUserToSession: async (computer: string, id: string, p: { message: { images?: unknown } }) => { sent.push({ computer, id, images: p.message.images }); return { seq: 7 }; } } as never,
    });
    // As the sessions' sync brings one (a moved session is such a copy too).
    s.b.host.ingest({ id: "c_there0001", kind: "coding", computer: "Laptop", status: "idle", startedAt: 1, updatedAt: 1, needsYou: { cards: 0, questions: 0 } } as never, [{ type: "status", status: "idle", seq: 0, sessionId: "c_there0001", ts: 1, epoch: 0 }] as never, { from: "laptop", late: false });
    expect(s.b.host.runsElsewhere("c_there0001")).toBe(true);
    const big = jpeg(STAGE_FILE_CHUNK_BYTES + 100);
    const desk = await s.call("session.stageImage", { id: "c_there0001", mediaType: "image/jpeg", dataBase64: b64(jpeg(200)) }, DESKTOP);
    const phone = await s.picture("c_there0001", "image/jpeg", big);
    expect([desk.path, phone.path]).toEqual(["/laptop/received/c_there0001/images/image_1.jpg", "/laptop/received/c_there0001/images/image_2.jpg"]);
    expect(there).toEqual([{ computer: "Laptop", id: "c_there0001", mediaType: "image/jpeg", bytes: 200 }, { computer: "Laptop", id: "c_there0001", mediaType: "image/jpeg", bytes: big.length }]);
    for (const [path, caller, id] of [[desk.path, DESKTOP, "m1"], [phone.path, s.phone.caller(), "m2"]] as const) {
      expect(await s.call("session.send", { id: "c_there0001", message: { text: "[Image #1]", clientMessageId: id, images: [{ n: 1, path }] } }, caller)).toEqual({ seq: 7 });
    }
    expect(sent).toEqual([desk.path, phone.path].map((path) => ({ computer: "Laptop", id: "c_there0001", images: [{ n: 1, path }] })));
    const kept = join(`${s.home}-received`, "c_there0001", "images");
    expect(existsSync(kept) ? readdirSync(kept) : []).toEqual([]);
    // A phone still names only what it staged itself.
    expect(await fail(s.call("session.send", { id: "c_there0001", message: { text: "[Image #1]", clientMessageId: "m3", images: [{ n: 1, path: "/laptop/other.jpg" }] } }))).toContain("isn't an image this device staged");
    await s.b.shutdown();
  });
});

describe("a phone's file for a session another environment keeps", () => {
  const FAR = "c_there0001";
  const file = async (s: S, name: string, bytes: Uint8Array) => {
    let r = await s.call("session.stageFile", { id: FAR, name, size: bytes.length, dataBase64: b64(bytes.subarray(0, STAGE_FILE_CHUNK_BYTES)) });
    for (let at = STAGE_FILE_CHUNK_BYTES; at < bytes.length; at += STAGE_FILE_CHUNK_BYTES) r = await s.call("session.stageFile", { id: FAR, upload: r.upload, offset: at, dataBase64: b64(bytes.subarray(at, at + STAGE_FILE_CHUNK_BYTES)) });
    return r;
  };
  const far = (s: S) => s.b.host.ingest({ id: FAR, kind: "coding", computer: "Laptop", status: "idle", startedAt: 1, updatedAt: 1, needsYou: { cards: 0, questions: 0 } } as never, [{ type: "status", status: "idle", seq: 0, sessionId: FAR, ts: 1, epoch: 0 }] as never, { from: "laptop", late: false });
  const left = (s: S) => (existsSync(join(`${s.home}-received`, FAR)) ? readdirSync(join(`${s.home}-received`, FAR), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name) : []);

  test("goes there whole, the message names it there, and nothing of it stays here", async () => {
    const there: { computer: string; id: string; name?: string; upload?: string; dataBase64: string; last: boolean }[] = [], sent: unknown[] = [];
    const s = await setup({
      ask: async (computer, call, params) => {
        expect([call, params["method"]]).toEqual(["session.act", "session.putFile"]);
        const p = params["params"] as Omit<(typeof there)[number], "computer">;
        there.push({ computer, ...p });
        return { upload: "u1", ...(p.last ? { path: `home/Laptop/.moss-received/${p.id}/sent-1/${there[0]!.name}` } : {}) };
      },
      relay: { sendUserToSession: async (computer: string, id: string, p: { message: { files?: unknown } }) => { sent.push([computer, id, p.message.files]); return { seq: 7 }; } } as never,
    });
    far(s);
    const bytes = new Uint8Array(STAGE_FILE_CHUNK_BYTES + 9).fill(65);
    const r = await file(s, "plan.txt", bytes);
    const path = `home/Laptop/.moss-received/${FAR}/sent-1/plan.txt`;
    expect(r).toMatchObject({ done: true, name: "plan.txt", path });
    expect(there.map((p) => [p.computer, p.id, p.name ?? p.upload, p.last])).toEqual(there.map((_, i) => ["Laptop", FAR, i === 0 ? "plan.txt" : "u1", i === there.length - 1]));
    expect(b64(Buffer.concat(there.map((p) => Buffer.from(p.dataBase64, "base64"))))).toBe(b64(bytes));
    expect(left(s)).toEqual([]);
    const send = (id: string, p: string) => s.call("session.send", { id: FAR, message: { text: "Read [File #1]", clientMessageId: id, files: [{ n: 1, path: p }] } });
    expect(await fail(send("m0", "home/Laptop/other.txt"))).toContain("isn't one this phone sent");
    expect(await send("m1", path)).toEqual({ seq: 7 });
    expect(sent).toEqual([["Laptop", FAR, [{ n: 1, path }]]]);
    expect(await fail(send("m2", path))).toContain("already sent in another message");
    await s.b.shutdown();
  });

  test("that one away: said in its sentence, and nothing is left here", async () => {
    const s = await setup({ ask: async () => { throw new ContractError("computer_offline", "Laptop can't be reached now."); } });
    far(s);
    expect(await fail(file(s, "plan.txt", new Uint8Array([65])))).toBe("Laptop can't be reached now, and this session is there. Try again when it is back.");
    expect(left(s)).toEqual([]);
    await s.b.shutdown();
  });
});

describe("what a phone's composer offers in a session another environment keeps", () => {
  const FAR = "c_there0001";
  const offers = { kind: "coding" as const, pictures: true, pictureChunks: { maxBytes: 1_000, chunkBytes: 100 }, files: { maxBytes: 1_000, perMessage: 4, chunkBytes: 100 }, commands: [], models: [{ id: "acme/one", name: "One", efforts: ["low"] }], model: "acme/one", efforts: ["low"], modes: [{ option: "work-mode", id: "plan", name: "Plan", selected: false }] };
  const far = (s: S) => s.b.host.ingest({ id: FAR, kind: "coding", computer: "Laptop", status: "idle", startedAt: 1, updatedAt: 1, needsYou: { cards: 0, questions: 0 } } as never, [{ type: "status", status: "idle", seq: 0, sessionId: FAR, ts: 1, epoch: 0 }] as never, { from: "laptop", late: false });

  test("its models, modes, pictures and files as that environment has them; that one away, the words alone", async () => {
    let away = false;
    const asked: unknown[] = [];
    const s = await setup({ ask: async (computer, _call, act) => { asked.push([computer, act]); if (away) throw new Error("away"); return offers; } });
    far(s);
    expect(await s.call("session.composerOffers", { id: FAR })).toEqual(offers);
    expect(asked).toEqual([["Laptop", { method: "session.composerOffers", params: { id: FAR }, phone: true, by: { device: (s.phone.caller() as { device: string }).device, client: "ios" } }]]);
    away = true;
    expect(await s.call("session.composerOffers", { id: FAR })).toMatchObject({ kind: "coding", pictures: false, models: [] });
    await s.b.shutdown();
  });
});

describe("a picture from a paired phone", () => {
  test("a 4 MiB picture crosses the phone's link in frames under its 1 MiB limit, is staged whole, and is named by the next send; the same picture in one request could not cross", async () => {
    const s = await setup();
    const body = jpeg(4 * 1024 * 1024);
    // In one request, as `session.stageImage` takes it, the picture is over the frame the phone's link carries.
    expect(Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session.stageImage", params: { id: s.session, mediaType: "image/jpeg", dataBase64: b64(body) } }))).toBeGreaterThan(IROH_MAX_FRAME_BYTES);
    const r = await s.picture(s.session, "image/jpeg", body);
    expect(r).toMatchObject({ received: body.length, done: true });
    // Eight chunks, each a request the link carries.
    expect(s.frames).toHaveLength(8);
    for (const f of s.frames) expect(f).toBeLessThan(IROH_MAX_FRAME_BYTES);
    // The bytes are in the session's image folder, as the desktop's door puts them (kept with the session, beside the home), owner-only.
    expect(r.path).toMatch(new RegExp(`\\.moss-received/${s.session}/images/image_1\\.jpg$`));
    expect(Buffer.compare(readFileSync(r.path), Buffer.from(body))).toBe(0);
    if (process.platform !== "win32") expect(statSync(r.path).mode & 0o777).toBe(0o600);
    // Nothing is left half-written, and the ledger holds no upload for it.
    expect(readdirSync(s.spool)).toEqual([]);
    await s.call("session.send", { id: s.session, message: { text: "look at [Image #1]", clientMessageId: "m1", images: [{ n: 1, path: r.path }] } });
    expect(sentInput(s, s.session)).toMatchObject({ images: [{ n: 1, path: r.path }] });
    await s.b.shutdown();
  });

  test("a picture for a coding session works the same, and the first chunk alone can be a whole small picture", async () => {
    const s = await setup();
    const small = png(2000);
    const r = await s.picture("s_code", "image/png", small);
    expect(r).toMatchObject({ received: 2000, done: true });
    expect(Buffer.compare(readFileSync(r.path), Buffer.from(small))).toBe(0);
    await s.call("session.send", { id: "s_code", message: { text: "[Image #1]", clientMessageId: "c1", images: [{ n: 1, path: r.path }] } });
    expect(sentInput(s, "s_code")).toMatchObject({ images: [{ n: 1, path: r.path }] });
    await s.b.shutdown();
  });

  test("a message may name only a picture this device staged for this session: another's, another session's and one nobody staged are refused", async () => {
    const s = await setup();
    const mine = await s.picture(s.session, "image/jpeg", jpeg(700_000));
    const other = await pairedPhone(s.clock, { os: "android" });
    const all2 = s.b.side.methods({ localDevice: "x", phoneMay: (d: string) => s.phone.mayStart(d) || other.mayStart(d) });
    const call2 = (m: string, p: unknown, caller: Caller) => all2[m]!(p, { caller } as never) as Promise<Record<string, any>>;
    // Another device cannot name mine, and mine cannot be named for a session it wasn't staged for.
    expect(await fail(call2("session.send", { id: s.session, message: { text: "[Image #1]", clientMessageId: "x1", images: [{ n: 1, path: mine.path }] } }, other.caller("android")))).toMatch(/isn't an image this device staged/);
    expect(await fail(s.call("session.send", { id: "s_code", message: { text: "[Image #1]", clientMessageId: "x2", images: [{ n: 1, path: mine.path }] } }))).toMatch(/isn't an image this device staged/);
    expect(await fail(s.call("session.send", { id: s.session, message: { text: "[Image #1]", clientMessageId: "x3", images: [{ n: 1, path: "/etc/hosts" }] } }))).toMatch(/isn't an image this device staged/);
    await s.b.shutdown();
  });

  test("what isn't a picture is refused at the first chunk, before the rest is sent: wrong bytes, a type that disagrees, too big, too short to tell", async () => {
    const s = await setup();
    const not = new Uint8Array(1000).fill(65);
    expect(await fail(s.picture(s.session, "image/png", not))).toMatch(/Only PNG, JPEG/);
    expect(await fail(s.picture(s.session, "image/png", jpeg(1000)))).toMatch(/is image\/jpeg, not the declared image\/png/);
    expect(await fail(s.call("session.stagePicture", { id: s.session, mediaType: "image/jpeg", size: STAGE_IMAGE_MAX_BYTES + 1, dataBase64: b64(jpeg(100)) }))).toMatch(/size|too big|at most/i);
    expect(await fail(s.call("session.stagePicture", { id: s.session, mediaType: "image/jpeg", size: 100_000, dataBase64: b64(jpeg(4)) }))).toMatch(/too short/);
    // A script or a program dressed as a picture is no picture.
    expect(await fail(s.picture(s.session, "image/jpeg", new TextEncoder().encode("#!/bin/sh\nrm -rf ~\n")))).toMatch(/Only PNG, JPEG/);
    // Nothing was held for any of them: the spool was never even made.
    expect(existsSync(s.spool) ? readdirSync(s.spool) : []).toEqual([]);
    await s.b.shutdown();
  });

  test("a whole picture that fails the desktop door's own checks is dropped, whole: a cut-off or padded upload, and chunks out of order", async () => {
    const s = await setup();
    const first = await s.call("session.stagePicture", { id: s.session, mediaType: "image/jpeg", size: 600_000, dataBase64: b64(jpeg(STAGE_FILE_CHUNK_BYTES)) });
    expect(first).toMatchObject({ received: STAGE_FILE_CHUNK_BYTES, done: false });
    // The next chunk must start where the last one ended.
    expect(await fail(s.call("session.stagePicture", { id: s.session, upload: first.upload, offset: 5, dataBase64: b64(jpeg(1000)) }))).toMatch(/next chunk starts at byte/);
    // Chunks past the size said drop the upload.
    expect(await fail(s.call("session.stagePicture", { id: s.session, upload: first.upload, offset: STAGE_FILE_CHUNK_BYTES, dataBase64: b64(new Uint8Array(200_000)) }))).toMatch(/longer than/);
    expect(await fail(s.call("session.stagePicture", { id: s.session, upload: first.upload, offset: STAGE_FILE_CHUNK_BYTES, dataBase64: b64(new Uint8Array(10)) }))).toMatch(/no such upload/);
    expect(readdirSync(s.spool)).toEqual([]);
    await s.b.shutdown();
  });

  test("a picture and a file are two doors: an upload begun at one cannot be continued or cancelled at the other", async () => {
    const s = await setup();
    const p = await s.call("session.stagePicture", { id: s.session, mediaType: "image/jpeg", size: 1_000_000, dataBase64: b64(jpeg(STAGE_FILE_CHUNK_BYTES)) });
    expect(await fail(s.call("session.stageFile", { id: s.session, upload: p.upload, offset: STAGE_FILE_CHUNK_BYTES, dataBase64: b64(jpeg(1000)) }))).toMatch(/no such upload/);
    expect(await fail(s.call("session.stageFile", { id: s.session, upload: p.upload, cancel: true }))).toMatch(/no such upload/);
    const f = await s.call("session.stageFile", { id: s.session, name: "a.txt", size: 1_000_000, dataBase64: b64(new Uint8Array(STAGE_FILE_CHUNK_BYTES).fill(65)) });
    expect(await fail(s.call("session.stagePicture", { id: s.session, upload: f.upload, offset: STAGE_FILE_CHUNK_BYTES, dataBase64: b64(jpeg(1000)) }))).toMatch(/no such upload/);
    // The phone can drop its own picture.
    await s.call("session.stagePicture", { id: s.session, upload: p.upload, cancel: true });
    expect(existsSync(join(s.spool, `${p.upload}.part`))).toBe(false);
    await s.b.shutdown();
  });

  test("pictures count in the device's limits: the open uploads, the bytes a day, and the files a day", async () => {
    const s = await setup({ limits: { dayBytes: 3_000_000, dayFiles: 3, openPerDevice: 2 } });
    await s.picture(s.session, "image/jpeg", jpeg(1_200_000));
    await s.picture(s.session, "image/jpeg", jpeg(1_200_000));
    expect(await fail(s.picture(s.session, "image/jpeg", jpeg(1_200_000)))).toMatch(/at most 3 MB a day|a day/);
    // Open ones: two may be on their way at once, the third waits.
    const s2 = await setup({ limits: { openPerDevice: 2 } });
    for (let i = 0; i < 2; i++) await s2.call("session.stagePicture", { id: s2.session, mediaType: "image/jpeg", size: 1_000_000, dataBase64: b64(jpeg(STAGE_FILE_CHUNK_BYTES)) });
    expect(await fail(s2.call("session.stagePicture", { id: s2.session, mediaType: "image/jpeg", size: 1_000_000, dataBase64: b64(jpeg(STAGE_FILE_CHUNK_BYTES)) }))).toMatch(/can be on their way at once/);
    await s.b.shutdown();
    await s2.b.shutdown();
  });

  test("a picture half-sent is removed after the idle time, as a half-sent file is", async () => {
    const s = await setup();
    const first = await s.call("session.stagePicture", { id: s.session, mediaType: "image/jpeg", size: 1_000_000, dataBase64: b64(jpeg(STAGE_FILE_CHUNK_BYTES)) });
    expect(existsSync(join(s.spool, `${first.upload}.part`))).toBe(true);
    s.clock.advance(16 * 60_000);
    expect(await fail(s.call("session.stagePicture", { id: s.session, upload: first.upload, offset: STAGE_FILE_CHUNK_BYTES, dataBase64: b64(jpeg(100)) }))).toMatch(/no such upload/);
    expect(existsSync(join(s.spool, `${first.upload}.part`))).toBe(false);
    await s.b.shutdown();
  });

  test("who may: a phone paired with an answer key, to a session here; the desktop, a bot, a plugin and an unpaired phone are refused; the desktop's own door is the one it was", async () => {
    const s = await setup();
    const params = { id: s.session, mediaType: "image/jpeg", size: 100, dataBase64: b64(jpeg(100)) };
    for (const caller of [DESKTOP, { kind: "plugin", pluginId: "spy" }, { kind: "core" }, { kind: "session", sessionId: s.session, sessionKind: "bot", bot: "nova" }, { kind: "user", client: "ios" }, { kind: "user", client: "ios", device: "z".repeat(32) }] as Caller[]) {
      expect(await fail(s.call("session.stagePicture", params, caller))).not.toBe("ok");
    }
    // An unknown session, a session another computer runs and a session that isn't a conversation.
    expect(await fail(s.call("session.stagePicture", { ...params, id: "s_none" }))).toMatch(/no session/);
    s.b.host.open({ id: "s_far", kind: "coding", computer: "Laptop", backend: "claude-code" }, new FakeSessionDriver({ canFold: false }));
    expect(await fail(s.call("session.stagePicture", { ...params, id: "s_far" }))).toMatch(/runs on Laptop/);
    // The desktop's own call still stages a small picture in one request, exactly as it did.
    const png1 = png(300);
    const desk = await s.call("session.stageImage", { id: s.session, mediaType: "image/png", dataBase64: b64(png1) }, DESKTOP);
    expect(Buffer.compare(readFileSync(desk.path), Buffer.from(png1))).toBe(0);
    await s.phone.revoke();
    expect(await fail(s.call("session.stagePicture", params))).toMatch(/isn't paired with an answer key/);
    await s.b.shutdown();
  });
});

/** A photo as a phone's camera stores one held upright: 40 by 20 pixels as they lie, and a tag saying to turn them a quarter. */
async function turnedPhoto(): Promise<Uint8Array> {
  // A real 40×20 picture: red on the left, blue on the right (a plain BMP, which the engine's own decoder reads).
  const w = 40, h = 20, row = w * 3, bmp = Buffer.alloc(54 + row * h);
  bmp.write("BM", 0); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(w, 18); bmp.writeInt32LE(h, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bmp[54 + y * row + x * 3 + (x < w / 2 ? 2 : 0)] = 255;
  const straight = Buffer.from(await new Bun.Image(bmp).jpeg({ quality: 90 }).bytes());
  // The tag (EXIF 0x0112 = 6), in the segment a camera writes it in.
  const body = Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0])]);
  const tag = Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  return Buffer.concat([straight.subarray(0, 2), tag, straight.subarray(2)]);
}
/** The pixels as they lie, with no tag to turn them: what a model is shown. */
async function lies(bytes: Uint8Array): Promise<{ width: number; height: number; tagged: boolean }> {
  const { width, height } = await new Bun.Image(bytes).metadata();
  return { width, height, tagged: Buffer.from(bytes).includes("Exif") };
}

describe("a photo that says it lies turned", () => {
  test("is staged with its pixels upright, from a phone and from the desktop; one that doesn't say so is kept byte for byte", async () => {
    const s = await setup();
    const photo = await turnedPhoto();
    for (const id of [s.session, "s_code"]) {
      const sent = await s.picture(id, "image/jpeg", photo);
      expect(await lies(readFileSync(sent.path))).toEqual({ width: 20, height: 40, tagged: false });
      const own = await s.call("session.stageImage", { id, mediaType: "image/jpeg", dataBase64: b64(photo) }, DESKTOP);
      expect(await lies(readFileSync(own.path))).toEqual({ width: 20, height: 40, tagged: false });
      // The phone's message names the upright one.
      await s.call("session.send", { id, message: { text: "look [Image #1]", clientMessageId: `turned-${id}`, images: [{ n: 1, path: sent.path }] } });
    }
    const ordinary = jpeg(2_000);
    const kept = await s.picture(s.session, "image/jpeg", ordinary);
    expect(Buffer.from(readFileSync(kept.path)).equals(Buffer.from(ordinary))).toBe(true);
    await s.b.shutdown();
  });

  test("goes upright with a delegated task's picture line", async () => {
    const folder = tempDir();
    writeFileSync(join(folder, "photo.jpg"), await turnedPhoto());
    const [picture] = await taskPictures(`see\n[Image #1: ${join(folder, "photo.jpg")}]`, folder, () => true);
    expect(await lies(Buffer.from(picture!.data, "base64"))).toEqual({ width: 20, height: 40, tagged: false });
  });
});
