import { expect, test } from "bun:test";
import { visibleOnXvfb, visibleSurface, xServerOf } from "../src/xvfb-visible";

const ALL = { platform: "linux" as NodeJS.Platform, env: { CI: "true", MOSS_TEST_VISIBLE_ON_XVFB: "1", DISPLAY: ":99" }, server: () => "Xvfb" };

test("every condition holds: visible, and the log says which fact", () => {
  const d = visibleOnXvfb(ALL);
  expect(d.on).toBe(true);
  expect(d.line).toContain(":99 is served by Xvfb");
});

test("each condition missing keeps the windows as they were, with one line when the variable was set", () => {
  const cases: [string, Parameters<typeof visibleOnXvfb>[0]][] = [
    ["not linux", { ...ALL, platform: "darwin" }],
    ["no CI", { ...ALL, env: { ...ALL.env, CI: "" } }],
    ["CI not true", { ...ALL, env: { ...ALL.env, CI: "1" } }],
    ["no DISPLAY", { ...ALL, env: { CI: "true", MOSS_TEST_VISIBLE_ON_XVFB: "1" } }],
    ["a real Xorg", { ...ALL, server: () => "Xorg" }],
    ["an unknown server", { ...ALL, server: () => undefined }],
  ];
  for (const [name, input] of cases) {
    const d = visibleOnXvfb(input);
    expect([name, d.on]).toEqual([name, false]);
    expect(d.line).toContain("stay as a headless run has them");
  }
});

test("without the workflow's variable nothing changes and nothing is said", () => {
  for (const v of [undefined, "", "0", "true"]) expect(visibleOnXvfb({ ...ALL, env: { CI: "true", DISPLAY: ":99", ...(v === undefined ? {} : { MOSS_TEST_VISIBLE_ON_XVFB: v }) } })).toEqual({ on: false, line: undefined });
});

test("the server is the process listening on the display's socket", () => {
  const ss = [
    "u_str LISTEN 0 1 /tmp/.X11-unix/X98 123 * 0 users:((\"Xorg\",pid=5,fd=3))",
    "u_str LISTEN 0 1 /tmp/.X11-unix/X99 456 * 0 users:((\"Xvfb\",pid=77,fd=4))",
  ].join("\n");
  expect(xServerOf(ss, ":99")).toBe("Xvfb");
  expect(xServerOf(ss, ":99.0")).toBe("Xvfb");
  expect(xServerOf(ss, ":98")).toBe("Xorg");
  expect(xServerOf(ss, ":9")).toBeUndefined();
  expect(xServerOf(ss, "localhost:10")).toBeUndefined();
});

test("of the host's surfaces only the island and the pill are made visible; any other stays under the check", () => {
  expect(visibleSurface(true, "island")).toBe(true);
  expect(visibleSurface(true, "pill")).toBe(true);
  for (const id of ["cover", "hold", "mirror-island", undefined, ""]) expect(visibleSurface(true, id as string | undefined)).toBe(false);
  expect(visibleSurface(false, "island")).toBe(false);
});
