// WinFsp's credit at the bottom of MOSS's Settings (src/window/settings/OpenSourceCard.tsx): on Windows its notice and a
// link to its repository; elsewhere nothing.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OpenSourceCard, WINFSP_CREDIT, WINFSP_REPOSITORY } from "../src/window/settings/OpenSourceCard";
import * as pin from "../../../packages/core/src/mount/winfsp-pin";

describe("the open-source software card", () => {
  test("on Windows: WinFsp's notice and its repository", () => {
    const html = renderToStaticMarkup(<OpenSourceCard windows />);
    expect(html).toContain(WINFSP_CREDIT);
    expect(html).toContain(`>${WINFSP_REPOSITORY}</button>`);
  });

  test("in the pinned words (the core's one pin)", () => {
    expect(WINFSP_CREDIT).toBe(pin.WINFSP_CREDIT);
    expect(WINFSP_REPOSITORY).toBe(pin.WINFSP_REPOSITORY);
  });

  test("elsewhere: nothing", () => {
    expect(renderToStaticMarkup(<OpenSourceCard windows={false} />)).toBe("");
  });
});
