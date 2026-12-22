// Two real engines joined, from the viewer both apps share to the watched computer's helper and back (`joined-engines.ts`). The link is in
// memory and the helper a stand-in here; `joined-real.row.ts` is the same with the built link and the real helper, on CI.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ScreenDisplay } from "@waifucave/moss-protocol";
import type { ViewerNumbers, ViewerState } from "../../../plugin-sdk/src/screen-viewer";
import { countingDecoders, joinEngines, openView, waitFor } from "./joined-engines";
import { encodeStreamFrame } from "../../src/browser/stream";
import { configFrame, FakeHelper, frameBytes } from "./fakes";

const jpegConfig = (): Uint8Array => encodeStreamFrame({ kind: "config", codec: "jpeg", width: 1440, height: 900, codecString: "jpeg" });

setDefaultTimeout(90_000);

let stops: (() => unknown)[] = [];
let lines: string[] = [];
const said = console.error;
beforeEach(() => {
  lines = [];
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
});
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
  console.error = said;
});

/** A helper that plays: once started it sends a config, then a picture every 20 ms and its totals every 100 ms, and answers a click with nothing but the next picture. */
class PlayingHelper extends FakeHelper {
  private at = 0;
  private sent = 0;
  play(): () => void {
    const t0 = performance.now();
    this.video(configFrame());
    let key = true;
    const pictures = setInterval(() => {
      if (!this.running) return;
      this.at = Math.round((performance.now() - t0) * 1000);
      this.video(frameBytes(key || this.ops("keyframe").length > this.keysAnswered, this.at));
      this.keysAnswered = this.ops("keyframe").length;
      key = false;
      this.sent++;
    }, 20);
    const totals = setInterval(() => this.event({ ev: "stats", kbps: 6000, maxKbps: 6000, sent: this.sent, captured: this.sent, busy: 0 }), 100);
    return () => { clearInterval(pictures); clearInterval(totals); };
  }
  private keysAnswered = 0;
}

describe("two engines joined: the shared viewer on one, the screen helper on the other", () => {
  test("take over shows video, input reaches the helper, the delay and the pictures a second are measured, and both logs say them", async () => {
    const helper = new PlayingHelper();
    const joined = await joinEngines({ root: realpathSync(mkdtempSync(join(tmpdir(), "moss-joined-"))), helper: { spawn: helper.spawn } });
    stops.push(() => joined.stop());
    const listed = await joined.desk.app.call<{ displays: ScreenDisplay[]; os?: string }>("screen.remote.displays", { computer: "Studio" });
    expect({ reason: (listed as { reason?: string }).reason, ids: listed.displays.map((d) => d.id) }).toEqual({ reason: undefined, ids: [1, 2] });

    const numbers: ViewerNumbers[] = [];
    const states: ViewerState[] = [];
    let drawn = 0;
    const view = await openView(joined.desk.app, "Studio", listed.displays[0]!, { draw: () => { drawn++; }, onState: (s) => states.push(s), onNumbers: (n) => numbers.push(n), decoders: countingDecoders() });
    stops.push(() => view.viewer.close());
    expect(view.stills).toBe(false);
    stops.push(helper.play());
    await waitFor("ten pictures drawn", () => drawn >= 10);

    // The first numbers say which way the link runs; from then on a press is measured.
    await waitFor("the numbers with the link's way", () => numbers.some((n) => n.path !== undefined));
    view.viewer.move(100, 60);
    view.viewer.down(0, 100, 60);
    view.viewer.up(0, 100, 60);
    await waitFor("the press at the helper", () => helper.ops("input").some((i) => i.kind === "up"));
    expect(helper.ops("input").map((i) => [i.kind, i.x, i.y])).toEqual([["move", 100, 60], ["down", 100, 60], ["up", 100, 60]]);
    const measured = await waitFor("a delay", () => numbers.find((n) => n.delayMs !== undefined));
    expect(measured.delayMs!).toBeGreaterThanOrEqual(0);
    expect(measured.delayMs!).toBeLessThan(2000);
    expect(measured).toMatchObject({ width: 2880, height: 1800 });
    expect(numbers.some((n) => n.fps > 5)).toBe(true);
    expect(states.at(-1)?.phase).toBe("live");

    await view.viewer.close();
    await waitFor("both logs' last words", () => lines.some((l) => /\[screen\] watch sc_\S+ ended after \d+ s: \d+ pictures sent/.test(l)) && lines.some((l) => /\[screen\] remote screen sr_\S+ of Studio: [\d.]+ pictures a second, \d+ ms from input to picture, 2880x1800/.test(l)));

  });

  test("watching without taking over is stills, says so, and no input reaches the helper", async () => {
    const helper = new FakeHelper();
    const joined = await joinEngines({ root: realpathSync(mkdtempSync(join(tmpdir(), "moss-joined-"))), helper: { spawn: helper.spawn } });
    stops.push(() => joined.stop());
    const { displays } = await joined.desk.app.call<{ displays: ScreenDisplay[] }>("screen.remote.displays", { computer: "Studio" });
    let drawn = 0;
    const view = await openView(joined.desk.app, "Studio", displays[0]!, { draw: () => { drawn++; }, decoders: countingDecoders() }, true);
    stops.push(() => view.viewer.close());
    expect(view).toMatchObject({ stills: true, relayed: false });
    helper.video(jpegConfig());
    helper.video(frameBytes(true, 1));
    await waitFor("the still", () => drawn === 1);
    view.viewer.down(0, 5, 5);
    await view.viewer.settled();
    expect(helper.ops("input")).toEqual([]);
  });

  test("a helper with no video encoder answers a take-over with stills, and they are shown", async () => {
    const helper = new FakeHelper();
    const joined = await joinEngines({ root: realpathSync(mkdtempSync(join(tmpdir(), "moss-joined-"))), helper: { spawn: helper.spawn } });
    stops.push(() => joined.stop());
    const { displays } = await joined.desk.app.call<{ displays: ScreenDisplay[] }>("screen.remote.displays", { computer: "Studio" });
    const numbers: ViewerNumbers[] = [];
    let drawn = 0;
    const view = await openView(joined.desk.app, "Studio", displays[0]!, { draw: () => { drawn++; }, onNumbers: (n) => numbers.push(n), decoders: countingDecoders() });
    stops.push(() => view.viewer.close());
    helper.video(jpegConfig());
    helper.video(frameBytes(true, 1));
    await waitFor("the still", () => drawn === 1);
    await waitFor("why it is a still", () => { helper.event({ ev: "stats", captured: 1, busy: 0 }); return numbers.at(-1)?.limit === "encoder"; });
    expect(view.viewer.state.stills).toBe(true);
  });
});
