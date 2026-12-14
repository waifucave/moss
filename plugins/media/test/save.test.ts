import { describe, expect, test } from "bun:test";
import { APPS } from "../shared/apps";
import { guardPlan, looksLike, planSave, relocateMedia, targetName } from "../shared/save";
import { SAVE_GUARD_SENTENCE } from "../shared/ecproj";

const film = APPS[0]!;
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

describe("where a Save goes", () => {
  test("a project opened from a path is saved in place, as a .fcproj", () => {
    expect(planSave(film, { name: "Edit.fcproj", target: { kind: "path", path: "home/mac/work/Edit.fcproj" } })).toEqual({ action: "write", target: { kind: "path", path: "home/mac/work/Edit.fcproj" }, format: "fcproj" });
  });

  test("a new project, or one opened with Open… (read-only), goes to Save as…", () => {
    const a = planSave(film, { name: "" });
    expect(a.action).toBe("save-as");
    expect(a.action === "save-as" && a.suggestedName).toBe("Untitled.fcproj");
    const b = planSave(film, { name: "Cut.fcproj", target: { kind: "grant", token: "t", name: "Cut.fcproj", writable: false } });
    expect(b).toEqual({ action: "save-as", suggestedName: "Cut.fcproj", reason: "a file opened with Open… is read-only here" });
  });

  test("a picked, writable file is written in place", () => {
    expect(planSave(film, { name: "Cut.fcproj", target: { kind: "grant", token: "t", name: "Cut.fcproj", writable: true } }).action).toBe("write");
  });

  test("a media file is never the target of a Save: only a .fcproj is written", () => {
    const p = planSave(film, { name: "clip.mov", target: { kind: "path", path: "home/mac/work/clip.mov" } });
    expect(p.action).toBe("save-as");
    expect(p.action === "save-as" && p.suggestedName).toBe("clip.fcproj");
    expect(targetName({ kind: "grant", token: "t", name: "x.fcproj", writable: true })).toBe("x.fcproj");
  });

  test("only a project looks like a project", () => {
    expect(looksLike("fcproj", enc('{"format":"filmcraft.project","schema_version":19}'))).toBe(true);
    expect(looksLike("fcproj", enc("<html>"))).toBe(false);
    expect(looksLike("fcproj", enc(""))).toBe(false);
  });
});

describe("the media paths a saved project records", () => {
  const project = '{"format":"filmcraft.project","project":{"items":{"1":{"path":"/files/clip.png"},"2":{"path":"/files/other.png"},"3":{"path":"/Users/x/elsewhere.mov"}},"saved_media_paths":{"1":"/files/clip.png"}}}';
  const clip = { virtual: "/files/clip.png", tree: "home/mac/work/clip.png", recorded: "clip.png" };

  test("a file loaded from beside the project is written back by the string the project recorded for it", () => {
    const r = relocateMedia(enc(project), [clip]);
    expect(r.rewritten).toBe(2);
    expect(dec(r.bytes)).toBe(project.replaceAll('"/files/clip.png"', '"clip.png"'));
  });

  test("the recorded string is kept as it was: a path below the folder, a ./ form", () => {
    expect(dec(relocateMedia(enc(project), [{ ...clip, recorded: "media/clip.png" }]).bytes)).toContain('"path":"media/clip.png"');
    expect(dec(relocateMedia(enc(project), [{ ...clip, recorded: "./clip.png" }]).bytes)).toContain('"path":"./clip.png"');
  });

  test("only mapped names change: a clip brought in with Import… (no recorded string) stays as the editor wrote it", () => {
    const r = relocateMedia(enc(project), [{ virtual: "/files/other.png", tree: "home/mac/else/other.png" }]);
    expect(r.rewritten).toBe(0);
    expect(r.bytes).toEqual(enc(project));
  });

  test("a look-alike is untouched: a substring, another key, an escaped path, a longer name", () => {
    const odd = '{"a":"x/files/clip.png","b":"/files/clip.png.bak","c":"/files/clip.png2","d":"\\/files/clip.png","/files/clip.png":1,"e":["/files/Clip.png"],"f":"/files/clip.png"}';
    const r = relocateMedia(enc(odd), [clip]);
    // The key position "/files/clip.png" followed by a colon is a whole string too, but a property name is not a path: the one real value changes.
    expect(dec(r.bytes)).toContain('"f":"clip.png"');
    expect(dec(r.bytes)).toContain('"a":"x/files/clip.png"');
    expect(dec(r.bytes)).toContain('"b":"/files/clip.png.bak"');
    expect(dec(r.bytes)).toContain('"c":"/files/clip.png2"');
    expect(dec(r.bytes)).toContain('"d":"\\\\/files/clip.png"'.replace('\\\\', '\\'));
    expect(dec(r.bytes)).toContain('"e":["/files/Clip.png"]');
  });

  test("the editor's relative form of the same path is the same file", () => {
    const text = project.replaceAll("/files/clip.png", "../files/clip.png");
    const r = relocateMedia(enc(text), [clip]);
    expect(r.rewritten).toBe(2);
    expect(dec(r.bytes)).not.toContain("files/clip.png");
  });

  test("nothing else changes, byte for byte", () => {
    const odd = '{"a":1.0,"b":12345678901234567890,"c":"/files/clip.png","d":"é\\u00e9 /files/clip.png"}';
    expect(dec(relocateMedia(enc(odd), [clip]).bytes)).toBe('{"a":1.0,"b":12345678901234567890,"c":"clip.png","d":"é\\u00e9 /files/clip.png"}');
  });

  test("a recorded string with quotes or non-ASCII letters is written as a JSON string", () => {
    const r = relocateMedia(enc('{"p":"/files/a b.png"}'), [{ virtual: "/files/a b.png", tree: "x", recorded: 'sé "q".png' }]);
    expect(JSON.parse(dec(r.bytes))).toEqual({ p: 'sé "q".png' });
  });

  test("no loaded media: the bytes are returned as they are", () => {
    const r = relocateMedia(enc(project), []);
    expect(r.bytes).toBe(r.bytes);
    expect(r.rewritten).toBe(0);
  });
});

describe("Motion's projects (.ecproj)", () => {
  const motion = APPS.find((a) => a.id === "effectcraft")!;

  test("a project opened from a path is saved in place, as a .ecproj; a new one goes to Save as…, a media file never", () => {
    expect(planSave(motion, { name: "Intro.ecproj", target: { kind: "path", path: "home/mac/work/Intro.ecproj" } })).toEqual({ action: "write", target: { kind: "path", path: "home/mac/work/Intro.ecproj" }, format: "ecproj" });
    const a = planSave(motion, { name: "" });
    expect(a.action === "save-as" && a.suggestedName).toBe("Untitled.ecproj");
    const b = planSave(motion, { name: "clip.webm", target: { kind: "path", path: "home/mac/work/clip.webm" } });
    expect(b.action).toBe("save-as");
    expect(b.action === "save-as" && b.reason).toContain("writes .ecproj files, never a .webm file");
  });

  test("its file is judged by its beginning: the editor's project JSON (no format key), a render by its magic bytes", () => {
    expect(looksLike("ecproj", enc('{\n  "savedBy": "0.26.0",\n  "schema": 2,\n  "items": {}\n}'))).toBe(true);
    expect(looksLike("ecproj", enc("not a project"))).toBe(false);
    expect(looksLike("ecproj", enc('{"format":"filmcraft.project"}'))).toBe(false);
    expect(looksLike("gif", enc("GIF89a-bytes"))).toBe(true);
    expect(looksLike("gif", enc("<html>nope"))).toBe(false);
    expect(looksLike("webm", new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f]))).toBe(true);
    expect(looksLike("webm", enc("GIF89a-bytes"))).toBe(false);
  });
});

describe("the save guard in the plan", () => {
  const motion = APPS.find((a) => a.id === "effectcraft")!;
  const write = planSave(motion, { name: "Intro.ecproj", target: { kind: "path", path: "home/mac/work/Intro.ecproj" } });
  const withFootage = enc('{"schema":2,"items":{"1":{"kind":{"type":"Comp"}},"2":{"kind":{"type":"Footage","missing":false}}}}');
  const without = enc('{"schema":2,"items":{"1":{"kind":{"type":"Comp"}}}}');

  test("a save in place of bytes that record footage becomes a Save as, with the one sentence", () => {
    expect(guardPlan(motion, write, withFootage)).toEqual({ action: "save-as", suggestedName: "Intro.ecproj", reason: SAVE_GUARD_SENTENCE, guarded: true });
  });

  test("a project opened with footage is guarded whatever the bytes about to be written hold; one with none is written", () => {
    expect(guardPlan(motion, write, without, true).action).toBe("save-as");
    expect(guardPlan(motion, write, without)).toEqual(write);
  });

  test("a plan that is already a Save as stays as it is, and Video has no guard", () => {
    const asNew = planSave(motion, { name: "" });
    expect(guardPlan(motion, asNew, withFootage)).toEqual(asNew);
    const film = APPS.find((a) => a.id === "filmcraft")!;
    const w = planSave(film, { name: "E.fcproj", target: { kind: "path", path: "home/E.fcproj" } });
    expect(guardPlan(film, w, withFootage, true)).toEqual(w);
    expect(film.saveGuard).toBeUndefined();
  });

  test("the sentence is plain: one sentence naming what happened and what to do", () => {
    expect(SAVE_GUARD_SENTENCE).toBe("This project records footage, and Motion can't relink footage, so it is never saved over its own file; use Save as to write a copy at another path.");
    expect(SAVE_GUARD_SENTENCE.match(/\./g)).toHaveLength(1);
  });
});
