// Windows: a bot's file tools under its own `home\<Computer>` work through the live folder. The folder's junction resolves
// to the WinFsp volume's own name (`\\?\Volume{…}\…`), a device path the fence refuses anywhere else; under the
// session's own live folder (the engine's record of the mounts it made) it is the session's own. Another bot's live
// folder, a volume path written as such, and a volume path with no live folder stay refused.
import { describe, expect, test } from "bun:test";
import { windowsRefusal, type FileFence } from "../../../src/runtime-sdk/turn-loop/file-fence";
import type { LiveMount } from "../../../src/fence/live-mounts";
import { pathWithin } from "../../../src/fence/fold";

const OWN = "C:\\Users\\p\\.moss\\scratch\\luna";
const OTHER = "C:\\Users\\p\\.moss\\scratch\\sol";
const VOLUME = "\\\\?\\Volume{0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b}\\notes\\a.txt";

function fence(points: LiveMount[]): FileFence {
  return {
    check: () => ({ allowed: true }), home: "C:\\Users\\p\\.moss", os: "windows",
    live: { holding: (path, os) => points.find((m) => pathWithin(path, m.point, os)) },
  };
}

describe("the session's own live folder on Windows", () => {
  const own: LiveMount = { point: `${OWN}\\home\\Studio`, computer: "Studio", session: "b_luna" };
  const other: LiveMount = { point: `${OTHER}\\home\\Studio`, computer: "Studio", session: "b_sol" };

  test("Read and Write under its own home\\<Environment> work, written absolute or relative", () => {
    const f = fence([own, other]);
    expect(windowsRefusal(`${OWN}\\home\\Studio\\notes\\a.txt`, f, OWN, VOLUME)).toBeUndefined();
    expect(windowsRefusal("home\\Studio\\notes\\a.txt", f, OWN, VOLUME)).toBeUndefined();
    expect(windowsRefusal(`${OWN}\\HOME\\studio\\notes\\a.txt`, f, OWN, VOLUME)).toBeUndefined();
  });

  test("another bot's live folder stays refused", () => {
    expect(windowsRefusal(`${OTHER}\\home\\Studio\\notes\\a.txt`, fence([own, other]), OWN, VOLUME)).toBe("device");
  });

  test("a volume path written as such, or one with no live folder, stays refused", () => {
    expect(windowsRefusal(VOLUME, fence([own]), OWN, VOLUME)).toBe("device");
    expect(windowsRefusal(`${OWN}\\home\\Studio\\notes\\a.txt`, fence([]), OWN, VOLUME)).toBe("device");
    expect(windowsRefusal(`${OWN}\\home\\notes.txt`, fence([own]), OWN, VOLUME)).toBe("device");
  });

  test("a path that resolves to a drive is judged as before", () => {
    expect(windowsRefusal(`${OWN}\\work\\a.txt`, fence([own]), OWN, `${OWN}\\work\\a.txt`)).toBeUndefined();
  });
});
