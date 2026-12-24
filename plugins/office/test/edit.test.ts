// Where the save of a file of the person's own goes (`file.edit`), and that no bot's call reaches its editor.
import { expect, test } from "bun:test";
import { EditPlace, type EditProps } from "../../../vendor/craft/edit";
import { Frames } from "../host/frames";

const setup = (props: Partial<EditProps> = {}, overwrites = false) => {
  const asked: [string, number, string][] = [], picked: unknown[] = [];
  const p: EditProps = { id: "d", extension: "docx", onPlace: (id, ask, ext) => void asked.push([id, ask, ext]), ...props };
  const place = new EditPlace(() => p, () => overwrites);
  const api = place.api({ other: 1, files: { url: () => "u", pickSave: async (o: unknown) => { picked.push(o); return { grants: [{ token: "grant:1", name: "x.docx" }] }; } } });
  return { place, api, asked, picked, save: (name = "Untitled document.docx") => api.files.pickSave({ suggestedName: name }) as Promise<{ grants?: { token: string }[]; cancelled?: true }> };
};

test("a new document's first save asks the page for a place, and stays there until it was written; after that Save as is a picker's again", async () => {
  const s = setup();
  const first = s.save();
  expect([s.asked.length, s.asked[0]![2], s.api.other, s.api.files.url()]).toEqual([1, "docx", 1, "u"]);
  s.place.given({ ask: s.asked[0]![1] - 1, path: "home/S/other.docx" });
  s.place.given({ ask: s.asked[0]![1], path: "home/S/MOSS/Library/Plan.docx" });
  expect((await first).grants![0]!.token).toBe("home/S/MOSS/Library/Plan.docx");
  expect((await s.save()).grants![0]!.token).toBe("home/S/MOSS/Library/Plan.docx");
  s.place.saved();
  expect([(await s.save()).grants![0]!.token, s.asked.length, s.picked.length]).toEqual(["grant:1", 1, 1]);
});

test("no place: nothing is saved, and the next save asks again; an editor with only a Save as writes the same file each time", async () => {
  const s = setup();
  const first = s.save();
  s.place.given({ ask: s.asked[0]![1] });
  expect(await first).toEqual({ cancelled: true });
  void s.save();
  expect(s.asked.length).toBe(2);
  const drawing = setup({ path: "home/S/MOSS/Library/Logo.svg", extension: "svg" }, true);
  expect([(await drawing.save("Logo.svg")).grants![0]!.token, drawing.asked]).toEqual(["home/S/MOSS/Library/Logo.svg", []]);
});

test("a file renamed in its editor: the page is told where it lies, and saves go there", async () => {
  const told: string[][] = [];
  const s = setup({ path: "home/S/MOSS/Library/Logo.svg", extension: "svg", onRenamed: (id, path) => void told.push([id, path]) }, true);
  s.place.renamed("home/S/MOSS/Library/Mark.svg");
  expect([told, (await s.save("Mark.svg")).grants![0]!.token]).toEqual([[["d", "home/S/MOSS/Library/Mark.svg"]], "home/S/MOSS/Library/Mark.svg"]);
});

test("a bot's call never goes to the person's own file; an open that names its document does", async () => {
  const frames = new Frames();
  const sent: unknown[] = [];
  const channel = (id: string) => ({ id, on: () => () => undefined, onClose: () => () => undefined, close: async () => undefined, request: async (m: unknown) => { sent.push([id, m]); return { msg: { opened: true } }; } }) as never;
  const own = frames.add(channel("own"), { app: "wordcraft", documentId: "d1", aside: true })!;
  own.state = { app: "wordcraft", fetched: "ready", ready: true, hidden: false, dirty: false, activeAt: 9 };
  expect([frames.list(), await frames.choose("wordcraft"), frames.mostRecent("wordcraft")]).toEqual([[], undefined, undefined]);
  const app = (await import("../shared/apps")).appById("wordcraft")!;
  expect(await frames.open(app, { name: "a.docx", bytes: new Uint8Array() })).toMatchObject({ delivered: false, kept: true });
  expect(await frames.open(app, { name: "b.docx", bytes: new Uint8Array() }, undefined, false, "d1")).toMatchObject({ delivered: true });
  expect(sent).toHaveLength(1);
});
