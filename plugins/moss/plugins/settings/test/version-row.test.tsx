// Settings › Account's version line: the engine's release, and when it was built and the dev copy's commit where the engine says them.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { builtLine, VersionRow } from "../client/VersionRow";

afterEach(cleanup);

async function drawn(answer: () => Promise<unknown>) {
  const r = render(<VersionRow call={answer} />);
  await act(async () => { await new Promise((done) => setTimeout(done, 10)); });
  return r.container;
}

describe("the version line", () => {
  test("a dev copy: the release, the time it was built and its commit", async () => {
    const at = new Date(2026, 11, 23, 0, 48).getTime();
    const c = await drawn(async () => ({ engine: { release: "0.124.0", path: "/x", builtAt: at, mark: "lane/x · abc1234" } }));
    expect(c.querySelector("[data-version]")?.textContent).toBe("0.124.0");
    expect(c.querySelector("[data-version-built]")?.textContent).toMatch(/^Built .*2026.* · lane\/x · abc1234$/);
    expect(builtLine({ builtAt: at }, "en-GB")).toMatch(/^Built 23 Dec 2026(,| at) 00:48$/);
  });

  test("a build that knows no time or commit shows its release alone; no answer draws nothing", async () => {
    const plain = await drawn(async () => ({ engine: { release: "0.124.0", path: "/x" } }));
    expect(plain.querySelector("[data-version]")?.textContent).toBe("0.124.0");
    expect(plain.querySelector("[data-version-built]")).toBeNull();
    cleanup();
    expect((await drawn(async () => ({ waiting: true }))).textContent).toBe("");
    cleanup();
    expect((await drawn(async () => { throw new Error("not served"); })).textContent).toBe("");
  });
});
