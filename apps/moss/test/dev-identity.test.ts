// MOSS Dev's identity and icon (src/main/identity.ts): never the release app's, and the icon only in an unpackaged dev run.
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { devAppIcon, mossIdentity } from "../src/main/identity";

describe("MOSS Dev", () => {
  test("its own bundle id and name (its user-data folder), never MOSS's", () => {
    expect(mossIdentity("dev")).toEqual({ profile: "dev", appId: "com.waifucave.moss.dev", productName: "MOSS Dev" });
    expect(mossIdentity("dist")).toEqual({ profile: "dist", appId: "com.waifucave.moss", productName: "MOSS" });
  });

  test("wears its own icon unpackaged on the dev profile: the Dock's on macOS, the window's elsewhere; none packaged or dist", () => {
    expect(devAppIcon({ profile: "dev", packaged: false, platform: "darwin" })).toEqual({ dock: "build/dev-dock.png" });
    expect(devAppIcon({ profile: "dev", packaged: false, platform: "linux" })).toEqual({ window: "build/dev-window.png" });
    expect(devAppIcon({ profile: "dev", packaged: true, platform: "darwin" })).toEqual({});
    expect(devAppIcon({ profile: "dist", packaged: false, platform: "darwin" })).toEqual({});
    for (const f of ["build/dev-dock.png", "build/dev-window.png"]) expect(existsSync(join(import.meta.dir, "..", f))).toBe(true);
  });
});
