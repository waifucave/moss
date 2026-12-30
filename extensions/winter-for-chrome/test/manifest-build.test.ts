// The manifest per flavor, the build, and what neither may ever contain.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALLOWED_EXACT_CALLS, build, devKey, FORBIDDEN_IN_BUNDLE, forbiddenHits } from "../scripts/build";
import { extensionManifest, FLAVORS, HOST_NAME, MINIMUM_CHROME_VERSION, OPENSKY_HOST_NAME, PRODUCT_NAMES } from "../src/manifest";
import { OPENSKY_CLIENT, WINTER_CLIENT } from "../src/controller";
import { groupTitle } from "../src/groups";
import { drawOverlay, OVERLAY_TAG, WAITING_LABEL } from "../src/overlay";

const idFromKey = (key: string): string =>
  [...createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32)].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join("");

describe("the manifest", () => {
  test("exactly the spine's permissions (and the optional ones), all sites, no content scripts, never in private windows", () => {
    for (const flavor of FLAVORS) {
      const m = extensionManifest(flavor, devKey());
      expect(m.manifest_version).toBe(3);
      expect(m.permissions).toEqual(["debugger", "tabs", "tabGroups", "nativeMessaging", "scripting", "storage"]);
      expect(m.host_permissions).toEqual(["<all_urls>"]);
      expect(m.content_scripts).toBeUndefined();
      // 1.1.0: the optional permissions, asked for in the popup only (an update from 1.0.0 carries no new warning).
      expect(m.optional_permissions).toEqual(["history", "bookmarks", "downloads"]);
      expect(m.incognito).toBe("not_allowed");
      expect(m.version).toBe("1.3.0");
      expect(m.minimum_chrome_version).toBe(MINIMUM_CHROME_VERSION);
    }
    expect(MINIMUM_CHROME_VERSION).toBe("125");
  });

  test("dev carries the key that fixes its id; the store builds carry none", () => {
    const dev = extensionManifest("dev", devKey());
    expect(idFromKey(String(dev.key))).toBe("jikdcokcpbacalfeipkognejnlnobbbf");
    expect("key" in extensionManifest("store")).toBe(false);
    expect("key" in extensionManifest("edge")).toBe(false);
    expect(() => extensionManifest("dev")).toThrow(/key/);
    expect(HOST_NAME).toEqual({ dev: "com.winter.browser.dev", store: "com.winter.browser", edge: "com.winter.browser" });
    expect(OPENSKY_HOST_NAME).toEqual({ dev: "com.opensky.browser.dev", store: "com.opensky.browser", edge: "com.opensky.browser" });
  });

  test("the name the user sees: OpenSky for Chrome, and OpenSky for Edge on Edge Add-ons", () => {
    expect(PRODUCT_NAMES).toEqual({ dev: "OpenSky for Chrome", store: "OpenSky for Chrome", edge: "OpenSky for Edge" });
    expect(extensionManifest("dev", devKey()).name).toBe("OpenSky for Chrome (Dev)");
    for (const flavor of ["store", "edge"] as const) {
      const m = extensionManifest(flavor);
      expect(m.name).toBe(PRODUCT_NAMES[flavor]);
      expect((m.action as { default_title: string }).default_title).toBe(PRODUCT_NAMES[flavor]);
      // The stores take at most 132 characters, and Edge's no other browser's name.
      expect(String(m.description).length).toBeLessThanOrEqual(132);
      expect(String(m.description)).toContain("MOSS");
      expect(JSON.stringify([m.short_name, m.description])).not.toMatch(/Chrome|Edge/);
    }
  });

  test("the two privacy texts say the same, and Edge's names no other browser", () => {
    const [chrome, edge] = ["PRIVACY.md", "PRIVACY-EDGE.md"].map((file) => readFileSync(join(import.meta.dir, "..", file), "utf8")) as [string, string];
    const parts = (text: string) => text.split(/^## /m).slice(1);
    expect(edge).not.toMatch(/Chrome|Google/i);
    expect(parts(edge).map((p) => p.split("\n")[0])).toEqual(parts(chrome).map((p) => p.split("\n")[0]));
    // Word for word but for the browser's own debugging interface's name and the other store's own rule.
    const plain = (text: string) => text.replace(" (`chrome.debugger`)", "").replace(/The use of information received[^]*?requirements\.\s*/, "").replace(/\s+/g, " ").trim();
    expect(parts(edge).map(plain)).toEqual(parts(chrome).map(plain));
  });

  test("nothing the user reads names the app it was first made for", () => {
    const src = join(import.meta.dir, "..", "src");
    for (const file of ["popup.html", "page.html", "words.ts", "status.ts"]) expect({ file, named: /winter/i.test(readFileSync(join(src, file), "utf8")) }).toEqual({ file, named: false });
    expect(JSON.stringify([extensionManifest("store"), extensionManifest("edge"), WAITING_LABEL])).not.toMatch(/winter/i);
    expect(drawOverlay.toString()).toContain("An agent is working");
    expect(groupTitle("x".repeat(90))).toBe("Agent · " + "x".repeat(40));
    expect([groupTitle("Fix it", WINTER_CLIENT.group), groupTitle("Fix it", OPENSKY_CLIENT.group)]).toEqual(["Agent · Fix it", "OpenSky · Fix it"]);
  });
});

describe("the build", () => {
  test("every flavor builds, each bound to its own host, with nothing the extension must never do", async () => {
    const out = mkdtempSync(join(tmpdir(), "wfc-build-"));
    try {
      const [devDir, storeDir, edgeDir] = await build(["dev", "store", "edge"], out);
      for (const [dir, host, sky] of [[devDir!, HOST_NAME.dev, OPENSKY_HOST_NAME.dev], [storeDir!, HOST_NAME.store, OPENSKY_HOST_NAME.store], [edgeDir!, HOST_NAME.edge, OPENSKY_HOST_NAME.edge]] as const) {
        expect(readdirSync(dir).sort()).toEqual(["background.js", "icons", "look.css", "manifest.json", "page.html", "page.js", "popup.html", "popup.js"]);
        expect(readdirSync(join(dir, "icons")).sort()).toEqual(["128.png", "16.png", "32.png", "48.png"]);
        // Each is OpenSky's logo painted for its size (scripts/opensky-logo.ts), taken over as it is.
        for (const size of [16, 32, 48, 128]) {
          const png = readFileSync(join(dir, "icons", `${size}.png`));
          expect(png.equals(readFileSync(join(import.meta.dir, "..", "assets", "icons", `${size}.png`)))).toBe(true);
          expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
        }
        const bundle = readFileSync(join(dir, "background.js"), "utf8");
        expect(bundle).toContain(JSON.stringify(host));
        expect(bundle).toContain(JSON.stringify(sky));
        expect(bundle).not.toContain("__OPENSKY_HOST_NAME__");
        for (const file of ["background.js", "popup.js", "page.js"]) {
          const text = readFileSync(join(dir, file), "utf8");
          expect({ file, hits: forbiddenHits(text).map((f) => f.why) }).toEqual({ file, hits: [] });
        }
        // Each allowed exact call is in the service worker once (never stale), and not in the popup.
        for (const a of ALLOWED_EXACT_CALLS) {
          expect({ call: a.text, count: bundle.split(a.text).length - 1 }).toEqual({ call: a.text, count: 1 });
          for (const file of ["popup.js", "page.js"]) expect(readFileSync(join(dir, file), "utf8")).not.toContain(a.text);
        }
        // The allowlist is the daemon's own, bundled from source.
        expect(bundle).toContain("Emulation.setFocusEmulationEnabled");
        expect(bundle).toContain("Page.setInterceptFileChooserDialog");
      }
      expect(JSON.parse(readFileSync(join(devDir!, "manifest.json"), "utf8")).key).toBe(devKey());
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);

  test("the edge build is the store build with only the visible name changed", async () => {
    const out = mkdtempSync(join(tmpdir(), "wfc-build-"));
    try {
      const [storeDir, edgeDir] = await build(["store", "edge"], out);
      const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort();
      expect(files(edgeDir!)).toEqual(files(storeDir!));
      const storeManifest = JSON.parse(readFileSync(join(storeDir!, "manifest.json"), "utf8")) as Record<string, unknown>;
      const edgeManifest = JSON.parse(readFileSync(join(edgeDir!, "manifest.json"), "utf8")) as Record<string, unknown>;
      expect(edgeManifest.name).toBe("OpenSky for Edge");
      expect((edgeManifest.action as { default_title: string }).default_title).toBe("OpenSky for Edge");
      // Everything else in the manifest — permissions, hosts, version, description, icons — is the store build's.
      const renamed: Record<string, unknown> = { ...edgeManifest, name: storeManifest.name, action: { ...(edgeManifest.action as object), default_title: "OpenSky for Chrome" } };
      expect(renamed).toEqual(storeManifest);
      for (const file of files(storeDir!)) {
        if (file === "manifest.json") continue;
        const store = readFileSync(join(storeDir!, file));
        const edge = readFileSync(join(edgeDir!, file));
        if (file.endsWith(".png")) {
          expect({ file, same: edge.equals(store) }).toEqual({ file, same: true });
          continue;
        }
        const edgeText = edge.toString("utf8");
        // The Edge build never calls itself the Chrome one, and differs from it in nothing but that name.
        expect({ file, chromeName: edgeText.includes("OpenSky for Chrome") }).toEqual({ file, chromeName: false });
        expect({ file, text: edgeText.replaceAll("OpenSky for Edge", "OpenSky for Chrome") }).toEqual({ file, text: store.toString("utf8") });
        if (file.endsWith(".html")) expect(edgeText).toContain("OpenSky for Edge");
      }
      expect(readFileSync(join(edgeDir!, "background.js"), "utf8")).toContain("OpenSky for Edge");
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);

  test("the build refuses a bundle that would (the scan covers popup.js too)", async () => {
    const { FORBIDDEN_IN_BUNDLE: forbidden } = await import("../scripts/build");
    expect(forbidden.some((f) => f.pattern.test("chrome.tabs.update(1, { active: true })"))).toBe(true);
    expect(forbidden.some((f) => f.pattern.test("chrome.windows.update(2, { focused: true })"))).toBe(true);
    expect(forbidden.some((f) => f.pattern.test("x.executeScript({ world: \"MAIN\" })"))).toBe(true);
    // An allowed exact call is allowed only as spelled: anything more around it still fails.
    expect(forbiddenHits("chrome.tabs.update(tabId, { muted })")).toEqual([]);
    expect(forbiddenHits("chrome.tabs.update(tabId, { muted, active: true })").length).toBeGreaterThan(0);
    expect(forbiddenHits("chrome.tabs.update(tabId, { muted }); chrome.tabs.update(1, {})").length).toBeGreaterThan(0);
    expect(readFileSync(join(import.meta.dir, "..", "scripts", "build.ts"), "utf8")).toContain('for (const file of ["background.js", "popup.js", "page.js"])');
  });

  test("the sources never call what would move the user's view or read a site's data — the allowed exact calls only in background.ts", () => {
    const dir = join(import.meta.dir, "..", "src");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const code = readFileSync(join(dir, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect({ file, hits: forbiddenHits(code).map((f) => f.why) }).toEqual({ file, hits: [] });
      for (const a of ALLOWED_EXACT_CALLS) expect({ file, call: a.text, count: code.split(a.text).length - 1 }).toEqual({ file, call: a.text, count: file === "background.ts" ? 1 : 0 });
    }
  });

  test("the worker starts with the browser: it listens for onStartup and onInstalled at the top level", () => {
    const bg = readFileSync(join(import.meta.dir, "..", "src", "background.ts"), "utf8");
    expect(bg).toMatch(/^chrome\.runtime\.onStartup\.addListener\(/m);
    expect(bg).toMatch(/^chrome\.runtime\.onInstalled\.addListener\(/m);
  });

  test("the overlay function stands alone (Chrome serializes it) and draws under one tag", () => {
    const fn = new Function(`return (${drawOverlay.toString()});`)() as unknown;
    expect(typeof fn).toBe("function");
    expect(drawOverlay.toString()).toContain(`"${OVERLAY_TAG}"`);
    const src = drawOverlay.toString();
    expect(src).toContain('mode: "closed"');
    // An indicator only: nothing in it takes a pointer event (Stop is the toolbar button), and a page cannot restyle it.
    expect(src).not.toMatch(/createElement\(["']button["']\)|addEventListener/);
    expect(src).toContain("pointer-events: none !important");
    expect(src).toContain('host.style.setProperty(k, v, "important")');
    expect(src).toMatch(/\["pointer-events", "none"\]/);
  });
});
