// The feed guard (scripts/release/feed-guard.ts) over fixture apps: a clean real build passes; a planted seam marker, a
// planted local feed address, a foreign or test feed key, a missing release key, or a test twin id (in the code, the core or
// as the bundle id) is refused. Temp folders only; nothing is built or signed.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateFeedKey } from "../../packages/update-feed/src/index";
import { FEED_SEAM_STRINGS, TEST_TWIN_IDENTIFIERS } from "../test-build";
import { feedConfigProblems, feedGuardOnDisk, feedGuardProblems } from "./feed-guard";
import { ENGINE_NAME } from "./lib";

const utf8 = (s: string) => new TextEncoder().encode(s);
const RELEASE_KEY = generateFeedKey().publicKey;
const YML = "owner: waifucave\nrepo: moss\nprovider: github\nupdaterCacheDirName: moss-code-updater\n";

/** An `app.asar` as Electron packs one (scripts/test-build.test.ts's layout). */
function packAsar(files: Record<string, string>): Uint8Array {
  const tree: { files: Record<string, unknown> } = { files: {} };
  const blobs: Uint8Array[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split("/");
    let at = tree;
    for (const dir of parts.slice(0, -1)) at = ((at.files[dir] ??= { files: {} }) as typeof tree);
    const bytes = utf8(text);
    at.files[parts.at(-1)!] = { size: bytes.length, offset: String(offset) };
    blobs.push(bytes);
    offset += bytes.length;
  }
  const json = utf8(JSON.stringify(tree));
  const padded = Math.ceil(json.length / 4) * 4;
  const header = new Uint8Array(8 + padded);
  new DataView(header.buffer).setUint32(0, 4 + padded, true);
  new DataView(header.buffer).setUint32(4, json.length, true);
  header.set(json, 8);
  const out = new Uint8Array(8 + header.length + offset);
  new DataView(out.buffer).setUint32(0, 4, true);
  new DataView(out.buffer).setUint32(4, header.length, true);
  out.set(header, 8);
  let at = 8 + header.length;
  for (const b of blobs) { out.set(b, at); at += b.length; }
  return out;
}

const plist = (id: string) => `<?xml version="1.0"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleIdentifier</key>\n\t<string>${id}</string>\n</dict>\n</plist>\n`;
const main = (extra = "") => `const key = "${RELEASE_KEY}"; verify(key);${extra}`;
const base = (o: { main?: string; other?: Record<string, string>; core?: string; yml?: string | undefined; id?: string; refused?: string[] } = {}) => feedGuardProblems({
  label: "MOSS Code.app", program: "code", productionKey: RELEASE_KEY,
  asar: packAsar({ "out/main/index.js": o.main ?? main(), ...(o.other ?? {}) }),
  core: utf8(o.core ?? "engine bytes"),
  appUpdateYml: "yml" in o ? o.yml : YML,
  infoPlist: plist(o.id ?? "com.waifucave.moss.code"),
  refusedKeys: o.refused ?? [],
});

describe("the feed guard", () => {
  test("a clean real build passes", () => {
    expect(base()).toEqual([]);
    expect(feedGuardProblems({ label: "MOSS.app", program: "moss", productionKey: RELEASE_KEY, asar: packAsar({ "out/main/index.js": main() }), core: utf8("core"), appUpdateYml: YML, infoPlist: plist("com.waifucave.moss") })).toEqual([]);
  });

  test("a planted seam marker or variable in the app's code is refused; in a source map it is not code", () => {
    for (const t of FEED_SEAM_STRINGS) {
      expect(base({ main: main(` process.env.${t}`) }).join(" ")).toContain(`carries the test feed seam (${t})`);
      expect(base({ other: { "out/window/x.js": `"${t}"` } }).join(" ")).toContain(t);
      expect(base({ other: { "out/main/index.js.map": t } })).toEqual([]);
    }
  });

  test("a planted local feed address, or any feed but the release's GitHub one, is refused", () => {
    for (const yml of [`${YML}url: http://127.0.0.1:43123/\n`, YML.replace("provider: github", "provider: generic") + "url: http://localhost:8080/\n", YML.replace("owner: waifucave", "owner: someone"), `${YML}# [::1]\n`, undefined]) {
      expect([yml, base({ yml }).length > 0]).toEqual([yml, true]);
    }
    expect(feedConfigProblems("x", `${YML}url: http://127.0.0.1:1/\n`).join(" ")).toContain("local address");
  });

  test("a foreign key in place of the release's is refused; a test key named to it is refused wherever it is", () => {
    const foreign = generateFeedKey().publicKey;
    expect(base({ main: `const key = "${foreign}";` }).join(" ")).toContain("doesn't carry the release's feed key");
    expect(base({ main: main(` const k2 = "${foreign}";`), refused: [foreign] }).join(" ")).toContain("carries a test feed key");
    expect(base({ core: `bytes ${foreign} bytes`, refused: [foreign] }).join(" ")).toContain("engine carries a test feed key");
    expect(base({ refused: [foreign] })).toEqual([]);
    expect(base({ refused: [RELEASE_KEY] }).join(" ")).toContain("the release's own");
  });

  test("a test twin's id in the code, the core or as the bundle id is refused", () => {
    for (const id of Object.values(TEST_TWIN_IDENTIFIERS)) {
      expect(base({ main: main(` "${id}"`) }).join(" ")).toContain(`app.asar carries the test twin's bundle id ${id}`);
      expect(base({ core: `x ${id} y` }).join(" ")).toContain(`engine carries the test twin's bundle id ${id}`);
    }
    expect(base({ id: TEST_TWIN_IDENTIFIERS.code }).join(" ")).toContain(`bundle id is ${TEST_TWIN_IDENTIFIERS.code}`);
  });

  const dir = mkdtempSync(join(tmpdir(), "moss-feed-guard-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  test("on disk: an app bundle is read whole (its asar, core, feed file and Info.plist)", () => {
    const app = join(dir, "MOSS Code.app"), res = join(app, "Contents", "Resources");
    mkdirSync(join(res, "daemon"), { recursive: true });
    writeFileSync(join(res, "app.asar"), packAsar({ "out/main/index.js": main(` "${FEED_SEAM_STRINGS[2]}"`) }));
    writeFileSync(join(res, "daemon", ENGINE_NAME), "core");
    writeFileSync(join(res, "app-update.yml"), YML);
    writeFileSync(join(app, "Contents", "Info.plist"), plist(TEST_TWIN_IDENTIFIERS.code));
    const problems = feedGuardOnDisk(app, "code");
    expect(problems.join(" ")).toContain(FEED_SEAM_STRINGS[2]);
    expect(problems.join(" ")).toContain(`bundle id is ${TEST_TWIN_IDENTIFIERS.code}`);
    expect(feedGuardOnDisk(join(dir, "nothing.app"), "code")[0]).toContain("no app.asar");
  });
});
