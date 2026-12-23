// The dev copy's side in both apps (src/dev-copy.ts): read only unpackaged on the dev profile, its mark in the window's title.
import { describe, expect, test } from "bun:test";
import { DEV_COPY_ENV as CORE_DEV_COPY_ENV, DEV_COPY_MARK_ENV as CORE_DEV_COPY_MARK_ENV } from "../../core/src/dev-copy";
import { DEV_COPY_ENV, DEV_COPY_LINE_ID, DEV_COPY_MARK_ENV, devCopyLineScript, devCopyOf, devCopyTitle } from "../src/dev-copy";
import { updatesItself } from "../src/updater";

const env = { MOSS_DEV_COPY: "1", MOSS_DEV_COPY_MARK: "lane/x · abc1234" };

describe("the dev copy in the apps", () => {
  test("the same variable as the engine's", () => {
    expect(DEV_COPY_ENV).toBe(CORE_DEV_COPY_ENV);
    expect(DEV_COPY_MARK_ENV).toBe(CORE_DEV_COPY_MARK_ENV);
  });

  test("only unpackaged, on the dev profile, with MOSS_DEV_COPY=1: a packaged build never takes it", () => {
    expect(devCopyOf(env, { packaged: false, profile: "dev" })).toEqual({ mark: "lane/x · abc1234" });
    expect(devCopyOf(env, { packaged: true, profile: "dev" })).toBeUndefined();
    expect(devCopyOf(env, { packaged: false, profile: "dist" })).toBeUndefined();
    expect(devCopyOf({ MOSS_DEV_COPY_MARK: "abc1234" }, { packaged: false, profile: "dev" })).toBeUndefined();
  });

  test("the title: the product name, the branch and the short commit; a mark that isn't one is left out", () => {
    expect(devCopyTitle("MOSS Code Dev", devCopyOf(env, { packaged: false, profile: "dev" }))).toBe("MOSS Code Dev · lane/x · abc1234");
    expect(devCopyTitle("MOSS Dev", devCopyOf({ MOSS_DEV_COPY: "1", MOSS_DEV_COPY_MARK: "abc1234" }, { packaged: false, profile: "dev" }))).toBe("MOSS Dev · abc1234");
    expect(devCopyOf({ MOSS_DEV_COPY: "1", MOSS_DEV_COPY_MARK: "<b>x</b>" }, { packaged: false, profile: "dev" })).toEqual({});
    expect(devCopyOf({ MOSS_DEV_COPY: "1", MOSS_DEV_COPY_MARK: "x".repeat(200) }, { packaged: false, profile: "dev" })).toEqual({});
    expect(devCopyTitle("MOSS Code", undefined)).toBe("MOSS Code");
  });

  test("the corner line carries the text as a JSON string, once", () => {
    const script = devCopyLineScript("MOSS Dev · abc1234");
    expect(script).toContain(JSON.stringify("MOSS Dev · abc1234"));
    expect(script).toContain(`getElementById(${JSON.stringify(DEV_COPY_LINE_ID)})`);
  });

  test("an unpackaged app (the dev copy's) never checks for updates", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) expect(updatesItself(false, platform, { APPIMAGE: "/x.AppImage" })).toBe(false);
  });
});
