import { TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ConversationView } from "../client/ConversationView";
import { BOT, DEVICE, FORMAT, NOW, at, tool } from "../gallery/fixtures";
import { mockRuntime } from "../gallery/mock-runtime";

afterEach(cleanup);

const LONG = "/private/var/folders/q2/p1t6rgxj5fj32/T/web-app/src/auth/session.ts";

describe("an expanded tool row's header", () => {
  test("shows a long path as its last two parts, the whole path in the tooltip", () => {
    for (const call of [{ name: `Edit ${LONG}` }, { name: "Edit", detail: LONG }]) {
      const { container } = render(
        <TestLayer runtime={mockRuntime({ cards: {} })}>
          <ConversationView bot={BOT} now={NOW} device={DEVICE} format={FORMAT} items={[tool(at(0, 1, 0), { ...call, output: "ok" })]} onOpenFile={() => undefined} />
        </TestLayer>,
      );
      fireEvent.click(container.querySelector(".cl-conv-tools__summary")!);
      const head = container.querySelector(".cl-conv-call__head")!;
      expect(head.textContent).toContain("…/auth/session.ts");
      expect(head.textContent).not.toContain("/private/var");
      const full = [...head.querySelectorAll("[title]")].map((e) => e.getAttribute("title"));
      expect(full.some((t) => t?.includes(LONG))).toBe(true);
      cleanup();
    }
  });
});
