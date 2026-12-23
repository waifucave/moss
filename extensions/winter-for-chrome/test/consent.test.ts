// The person's yes: adding the extension is one; someone who had it before is asked once, and nothing connects until they say it.
import { beforeEach, describe, expect, test } from "bun:test";
import { ASKED_KEY, begin, CONSENT_KEY } from "../src/consent";
import { StatusBoard, type ExtensionStatus } from "../src/status";
import { browserCalled, needsPerson, wordsOf } from "../src/words";
import { FakeChrome } from "./fake-chrome";

let chrome: FakeChrome;
let yes: number;
const allow = async (): Promise<void> => { yes += 1; await chrome.storage.local.set({ [CONSENT_KEY]: true }); };
const kept = async () => (await chrome.storage.local.get([CONSENT_KEY, ASKED_KEY])) as Record<string, unknown>;

beforeEach(() => { chrome = new FakeChrome(); yes = 0; });

describe("when the worker begins", () => {
  test("added now: that is the yes, and the page opens", async () => {
    await begin(chrome, "install", allow);
    expect([yes, chrome.pages]).toEqual([1, 1]);
    await begin(chrome, "startup", allow);
    await begin(chrome, "update", allow);
    expect([yes, chrome.pages]).toEqual([1, 1]);
  });

  test("had it before: asked once, never taken as a yes", async () => {
    await begin(chrome, "update", allow);
    expect([yes, chrome.pages]).toEqual([0, 1]);
    expect(await kept()).toEqual({ [ASKED_KEY]: true });
    for (const why of ["startup", "update"] as const) await begin(chrome, why, allow);
    expect([yes, chrome.pages]).toEqual([0, 1]);
  });

  test("no window for the page at the update: asked at the next start instead", async () => {
    chrome.pageFails = true;
    await expect(begin(chrome, "update", allow)).rejects.toThrow();
    expect(await kept()).toEqual({});
    chrome.pageFails = false;
    await begin(chrome, "startup", allow);
    expect([yes, chrome.pages]).toEqual([0, 1]);
  });

  test("who chose with the old switch, on or off, is not asked again", async () => {
    for (const chosen of [true, false]) {
      await chrome.storage.local.set({ [CONSENT_KEY]: chosen });
      await begin(chrome, "update", allow);
      await begin(chrome, "startup", allow);
    }
    expect([yes, chrome.pages]).toEqual([0, 0]);
  });
});

describe("what it says", () => {
  test("who works there is MOSS; each state in a title and a line; the browser by the name its switch in MOSS has", () => {
    const said = (s: ExtensionStatus | undefined) => wordsOf(s, "Brave");
    expect(said(undefined).title).toBe("Let agents in MOSS work in this browser?");
    expect(said({ state: "connected", backend: { id: "x", name: "x" } })).toEqual({ title: "Connected", line: "Agents in MOSS can work in this browser, in tabs of their own." });
    expect(said({ state: "host-missing" }).line).toContain("turn on “Connect Brave”");
    expect(said({ state: "no-daemon" }).title).toBe("Open MOSS");
    expect([browserCalled([{ brand: "Chromium" }, { brand: "Google Chrome" }]), browserCalled([{ brand: "Chromium" }, { brand: "Microsoft Edge" }]), browserCalled([{ brand: "Chromium" }, { brand: "Brave" }], true), browserCalled([{ brand: "Chromium" }]), browserCalled(undefined)])
      .toEqual(["Chrome", "Edge", "Brave", "Chromium", "browser"]);
  });

  test("the button is quiet while MOSS is closed or not connected yet, and says so when only the person can put it right", () => {
    const board = new StatusBoard(chrome, "Chrome");
    const last = (api: string) => chrome.calls.filter((c) => c.api === api).at(-1)?.args[0] as Record<string, string>;
    for (const state of ["connecting", "host-missing", "no-daemon"] as const) {
      board.moss.set({ state });
      expect([state, last("action.setBadgeText").text]).toEqual([state, ""]);
    }
    expect(last("action.setTitle").title).toStartWith("OpenSky for Chrome: MOSS isn't open");
    board.moss.set({ state: "mismatch", message: "" });
    expect(last("action.setBadgeText").text).toBe("!");
    board.moss.set({ state: "connected", backend: { id: "x", name: "x" } });
    expect([last("action.setBadgeText").text, last("action.setTitle").title]).toEqual(["", "OpenSky for Chrome: connected"]);
    // The other app going away, or not being there, is said nowhere.
    board.other.set({ state: "host-missing" });
    expect([last("action.setBadgeText").text, last("action.setTitle").title]).toEqual(["", "OpenSky for Chrome: connected"]);
    board.moss.clear();
    expect([last("action.setBadgeText").text, last("action.setTitle").title]).toEqual(["", "OpenSky for Chrome"]);
    expect(needsPerson({ state: "unverified" })).toBe(true);
  });
});
