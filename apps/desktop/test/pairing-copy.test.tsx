import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { CopyPairingText } from "../../../plugins/moss/plugins/settings/client/SettingsModal";
import { frameAllow } from "../src/core/frame-allow";
import { CLIPBOARD_WRITE, clipboardWriteAllowed, CopyPresses } from "../src/main/ui/clipboard";

GlobalRegistrator.register();
const { act, fireEvent, render } = await import("@testing-library/react/pure");
afterAll(async () => { await GlobalRegistrator.unregister(); });

test("Copy pairing text writes the full text through the window's permission check after a press", async () => {
  const presses = new CopyPresses();
  const writes: string[] = [];
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = async (value: string) => {
    const details = { permission: CLIPBOARD_WRITE, requestingUrl: "moss-plugin://moss/settings/index.html", windowId: 7 };
    if (!frameAllow({ layer: "moss" }).includes("clipboard-write") || !clipboardWriteAllowed(details, "moss-plugin", presses)) throw new Error("not allowed");
    writes.push(value);
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const text = "clover-pair:1:fixture";
  const view = render(<CopyPairingText text={text} />);
  try {
    const click = () => act(async () => { fireEvent.click(view.container.querySelector("[data-pair-copy]")!); });
    await click();
    expect(writes).toEqual([]);
    presses.input(7);
    await click();
    expect(writes).toEqual([text]);
  } finally {
    view.unmount();
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});
