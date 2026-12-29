// A text file's words in the library, whatever wrote it: a Japanese Excel's CSV (Shift_JIS), its "Unicode text" (UTF-16), a
// western one, and UTF-8. Sample words are made up.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NamedFilesDeps } from "../../named-files";
import { outdirPath } from "../../outdir";
import type { Library } from "../index";
import { libraryMethods } from "../rpc";
import { shownText } from "@waifucave/moss-protocol/shown-text";

const home = mkdtempSync(join(tmpdir(), "moss-shown-text-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));

// "品名,数量\nりんご,3\n" and "東京,大阪" as a Japanese Excel writes them.
const SJIS = new Uint8Array([0x95, 0x69, 0x96, 0xbc, 0x2c, 0x90, 0x94, 0x97, 0xca, 0x0a, 0x82, 0xe8, 0x82, 0xf1, 0x82, 0xb2, 0x2c, 0x33, 0x0a]);
const NAMES = new Uint8Array([0x93, 0x8c, 0x8b, 0x9e, 0x2c, 0x91, 0xe5, 0x8d, 0xe3]);
const latin = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));
const wide = (s: string) => new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, "utf16le")]));
const bigEndian = (s: string) => new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(s, "utf16le").swap16()]));

describe("the words of a text file", () => {
  test("are read as whatever wrote them: UTF-8, UTF-16, Shift_JIS, or western", () => {
    expect(shownText(new TextEncoder().encode("Größe, 数量 👍"))).toBe("Größe, 数量 👍");
    expect(shownText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toBe("a");
    expect(shownText(wide("品名\t数量"))).toBe("品名\t数量");
    expect(shownText(bigEndian("品名"))).toBe("品名");
    expect(shownText(SJIS)).toBe("品名,数量\nりんご,3\n");
    expect(shownText(NAMES)).toBe("東京,大阪");
    // Western text can pass for Shift_JIS with a lone sign in it: it stays western.
    for (const s of ["Größe;Bär;Über", "Müller, Zoë, façade", "25 °C ± 2"]) expect(shownText(latin(s))).toBe(s);
    // One damaged byte in UTF-8 costs that byte, not the whole file.
    expect(shownText(new Uint8Array([...new TextEncoder().encode("数量は三つです"), 0xff]))).toBe("数量は三つです\ufffd");
    // A beginning that ends inside a letter.
    expect(shownText(new TextEncoder().encode("abc数").subarray(0, 4), true)).toBe("abc");
    expect(shownText(SJIS.subarray(0, 11), true)).toBe("品名,数量\n");
  });

  test("a little damage, a tiny western file and EUC-JP each stay what they are", () => {
    // UTF-8 with few letters beyond ASCII and one stray byte stays UTF-8.
    for (const words of ["café naïve — end ", "build — ok — done ", "café "]) {
      expect(shownText(new Uint8Array([...new TextEncoder().encode(words), 0xff]))).toBe(`${words}\ufffd`);
    }
    // Western text whose accents could pair into signs, and curly quotes, stay western.
    for (const s of ["prénom;étés", "été;à côté", "Zoë;Éva;réservé"]) expect(shownText(latin(s))).toBe(s);
    expect(shownText(new Uint8Array([0x93, 0x68, 0x69, 0x94, 0x73, 0x3b, 0x93, 0x6f, 0x6b, 0x94]))).toBe("\u201chi\u201ds;\u201cok\u201d");
    // "品名,数量\nりんご" in EUC-JP.
    const eucJp = new Uint8Array([0xc9, 0xca, 0xcc, 0xbe, 0x2c, 0xbf, 0xf4, 0xce, 0xcc, 0x0a, 0xa4, 0xea, 0xa4, 0xf3, 0xa4, 0xb4]);
    expect(shownText(eucJp)).toBe("品名,数量\nりんご");
  });

  test("come so from the library, shown beside and as the small preview", async () => {
    mkdirSync(outdirPath(home, "s1"), { recursive: true });
    writeFileSync(join(outdirPath(home, "s1"), "stock.csv"), SJIS);
    const files: NamedFilesDeps = { history: () => [], session: () => ({ computer: "Studio" }), computer: "Studio", userHome: home, mossHome: home, ask: async () => { throw new Error("here"); } };
    const methods = libraryMethods({ library: { nameOf: () => "stock.csv" } as unknown as Library, files: () => files });
    const ctx = { caller: { kind: "user" as const, client: "app" as const } };
    expect(await methods["library.read"]!({ id: "o.s1.stock.csv" }, ctx)).toMatchObject({ name: "stock.csv", text: "品名,数量\nりんご,3\n" });
    expect(await methods["library.preview"]!({ id: "o.s1.stock.csv" }, ctx)).toEqual({ text: "品名,数量\nりんご,3\n" });
  });
});
