// The dev copy's engine (src/dev-copy.ts) draws nothing beside its windows, as for a host the engine gave up on.
import { describe, expect, test } from "bun:test";
import { DEV_COPY_ENV, engineAbout, isDevCopy } from "../src/dev-copy";
import { EngineSurfaceDoor } from "../src/surfaces/door";

describe("what the engine says it is", () => {
  const env = { MOSS_DEV_COPY_MARK: "lane/x · abc1234" };
  test("a release build says when it was built; a dev copy its own file's time and its commit; anything else neither", () => {
    expect(engineAbout({ build: "20261223004809", env, devCopy: false, binary: process.execPath })).toEqual({ builtAt: Date.UTC(2026, 11, 23, 0, 48, 9) });
    const dev = engineAbout({ env, devCopy: true, binary: process.execPath });
    expect(dev.mark).toBe("lane/x · abc1234");
    expect(dev.builtAt).toBeGreaterThan(Date.UTC(2020, 0, 1));
    expect(engineAbout({ env: {}, devCopy: true, binary: "/not/here" })).toEqual({});
    expect(engineAbout({ env, devCopy: false, binary: process.execPath })).toEqual({});
  });
});

describe("the dev copy draws nothing beside its windows", () => {
  test("only with MOSS_DEV_COPY=1, on the dev profile, in a build that isn't a release", () => {
    expect(DEV_COPY_ENV).toBe("MOSS_DEV_COPY");
    expect(isDevCopy({ MOSS_DEV_COPY: "1" }, "dev", false)).toBe(true);
    expect(isDevCopy({}, "dev", false)).toBe(false);
    expect(isDevCopy({ MOSS_DEV_COPY: "true" }, "dev", false)).toBe(false);
    expect(isDevCopy({ MOSS_DEV_COPY: "1" }, "dist", false)).toBe(false);
    expect(isDevCopy({ MOSS_DEV_COPY: "1" }, "dev", true)).toBe(false);
  });

  test("with it, MOSS Code's window mounts no surface of the screen; without it, all of them", () => {
    const points = (devCopy: boolean) => {
      const door = new EngineSurfaceDoor({ legacy: () => true, noSurfaces: () => isDevCopy(devCopy ? { MOSS_DEV_COPY: "1" } : {}, "dev", false) });
      const admitted = door.admit({ connId: 1, role: "app", surface: "code" } as Parameters<EngineSurfaceDoor["admit"]>[0]);
      return admitted.ok && "mount" in admitted ? admitted.mount.points.includes("app.surface") : undefined;
    };
    expect([points(true), points(false)]).toEqual([false, true]);
  });
});
