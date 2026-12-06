// A removal that stopped part-way (the registry's `partlyRemoved`): the Plugins page says so in one plain line, on the list's
// row and on the plugin's detail, and the plugin's Remove button is still there to finish it. Headless: nothing is drawn.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { toDetail, toInstalled } from "../client/entry";
import { Detail, Installed } from "../client/Installed";
import { S } from "../client/strings";
import { INSTALLED } from "../gallery/fixtures";

afterEach(cleanup);

const LINE = "Partly removed: remove again to finish";
const partly = { ...INSTALLED.find((p) => p.id === "moss/shell")!, id: "tarot", name: "Tarot", parent: undefined, children: [], state: "off", enabled: false, partlyRemoved: true } as never;

describe("a plugin whose removal stopped part-way", () => {
  test("the line's words are the page's convention: plain, one colon, no blue", () => {
    expect(S.partlyRemoved).toBe(LINE);
  });

  test("the core's mark reaches the list's row, and only that plugin's", () => {
    const rows = toInstalled([partly, { ...(partly as object), id: "other", name: "Other", partlyRemoved: undefined }] as never);
    expect(rows.find((r) => r.id === "tarot")!.partlyRemoved).toBe(true);
    expect(rows.find((r) => r.id === "other")!.partlyRemoved).toBeUndefined();
    render(<Installed plugins={rows} query="" onQuery={() => {}} onOpen={() => {}} />);
    expect(screen.getAllByText(LINE).length).toBe(1);
    expect(document.querySelectorAll("[data-partly-removed]").length).toBe(1);
  });

  test("its detail says it, and Remove is still there to finish the job", () => {
    const row = toInstalled([partly])[0]!;
    let removed = 0;
    const d = { ...row, provenance: "", oks: [], tools: [], servers: [], settings: [], signIns: [], log: [], pinned: false, updates: false, agents: [], notifies: false, muted: false };
    render(<Detail plugin={d as never} onBack={() => {}} onSwitch={() => {}} onRestart={() => {}} onRemove={() => void removed++} onKey={() => {}} onSignIn={() => {}} onSignOut={() => {}} />);
    expect(screen.getByText(LINE)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: S.remove }));
    expect(removed).toBe(1);
  });

  test("it comes through toDetail from plugin.get's answer", () => {
    const d = { ...(partly as object), manifest: {}, provenance: { by: "user-app", at: 0 }, capabilities: [], networkHosts: [], helperPermissions: [], issues: [] };
    expect(toDetail(d as never, {}).partlyRemoved).toBe(true);
  });
});
