import { expect, test } from "bun:test";
import { readFuses } from "./fuse-check";

const S = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
const wire = (version: number, states: string): Buffer => Buffer.concat([Buffer.from("junk"), Buffer.from(S), Buffer.from([version, states.length]), Buffer.from(states), Buffer.from("tail")]);

test("the fuse wire is read, and anything unusable fails closed", () => {
  expect(readFuses(wire(1, "01001110"))).toEqual({ fuses: { RunAsNode: "off", EnableCookieEncryption: "on", EnableNodeOptionsEnvironmentVariable: "off", EnableNodeCliInspectArguments: "off", EnableEmbeddedAsarIntegrityValidation: "on", OnlyLoadAppFromAsar: "on", LoadBrowserProcessSpecificV8Snapshot: "on", GrantFileProtocolExtraPrivileges: "off" } });
  expect("error" in readFuses(Buffer.from("no sentinel here"))).toBe(true);
  expect("error" in readFuses(wire(2, "00000000"))).toBe(true);
  expect("error" in readFuses(Buffer.concat([wire(1, "00000000"), wire(1, "11111111")]))).toBe(true); // twice: a "no"
  const short = readFuses(wire(1, "0")) as { fuses: Record<string, string> };
  expect(short.fuses.EnableNodeOptionsEnvironmentVariable).toBeUndefined(); // a short wire leaves the fuses unread, which the check takes as "not off"
});
