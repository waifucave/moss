// A service the person sets up once by hand, on its plugin's page in Settings: its place in the list, its steps from the manifest, Turn on with the engine's
// sentence where something is missing, and its sign-ins by name.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { type ListedEnvironment, settingsDoor } from "../client/door";
import { SettingsModal } from "../client/SettingsModal";
import type { SettingsModalProps } from "../client/types";
import { VALUES } from "../gallery/fixtures";

afterEach(cleanup);
const settle = () => act(async () => { await Bun.sleep(5); });
const manifest = (id: string) => JSON.parse(readFileSync(join(import.meta.dir, `../../${id}/moss.json`), "utf8")) as { guide: { text: string; url?: string }[] };

async function mount(o: { enabled?: boolean; turn?: () => unknown; auth?: object[]; item?: string } = {}) {
  const calls: { method: string; params: unknown }[] = [], links: string[] = [];
  const text = (key: string, title: string, kind: "text" | "secret") => ({ id: `plugin:moss/google.${key}`, section: "plugins", title, kind, belongs: "person", change: "yes", ...(kind === "secret" ? { set: false } : { value: "" }) });
  const environments = [{ computer: "Studio", self: true, entries: [text("appId", "App id", "text"), text("appSecret", "App secret", "secret")] }] as ListedEnvironment[];
  const answers: Record<string, () => unknown> = {
    "plugin.connector.list": () => ({ connectors: [], parts: [{ id: "google", name: "Google", about: "Gmail, Google Calendar and Google Drive.", plugin: "moss/google", on: o.enabled === true, setUp: true }, { id: "apple-mail", name: "Apple Mail", about: "Mail.", plugin: "moss/mac-mail", on: false }] }),
    "plugin.get": () => ({ plugin: { manifest: manifest("google") } }), "plugin.auth.list": () => ({ auth: o.auth ?? [] }), "plugin.setEnabled": o.turn ?? (() => ({ applied: true })), "plugin.auth.signIn": () => ({ state: "refreshing" }), "notify.mutes": () => ({ muted: [] }),
  };
  const door = settingsDoor(async (method, params) => { calls.push({ method, params }); return answers[method]?.(); }, { environments, changed: async () => undefined, openLink: (u) => { links.push(u); } });
  const plugins: SettingsModalProps["values"]["plugins"] = [{ id: "moss/web", name: "Web", source: "Bundled", state: "running", enabled: true, bundled: true }, { id: "moss/google", name: "Google", source: "Bundled", state: o.enabled ? "running" : "off", enabled: o.enabled === true, bundled: true }];
  render(<SettingsModal {...({ open: true, section: "plugins", onSection: () => undefined, onClose: () => undefined, onChange: () => undefined, values: { ...VALUES, plugins }, door, app: "moss", ...(o.item !== undefined ? { item: o.item } : {}) } as unknown as SettingsModalProps)} />);
  await settle();
  return { calls, links };
}

describe("a service set up by hand", () => {
  test("stands first in the list with Set up, once, and leads to its page: the manifest's steps in order, its two fields, Turn on", async () => {
    const { links } = await mount();
    expect(screen.getByText("Set up once")).toBeTruthy();
    expect(screen.queryAllByText("Google")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Set up Google" }));
    await settle();
    const steps = [...document.querySelectorAll("[data-guide] li")];
    expect(steps.map((l) => l.textContent!.replace(/ Open the page$/, ""))).toEqual(manifest("google").guide.map((g) => g.text));
    fireEvent.click(screen.getByRole("button", { name: "Open the page" }));
    expect(links).toEqual([manifest("google").guide[0]!.url!]);
    // The words the steps speak of are on the page, in the places they name.
    const at = (t: string) => document.body.textContent!.indexOf(t);
    expect([screen.getByText("App id"), screen.getByText("App secret"), screen.getByRole("button", { name: "Turn on" })].length).toBe(3);
    expect(at("Turn on") < at("Before it works") && at("Before it works") < at("App id")).toBe(true);
    // Nothing to sign in to before it is on.
    expect(screen.queryByText("Sign-ins")).toBeNull();
  });

  test("Turn on too early says what is missing, in the engine's words", async () => {
    const { calls } = await mount({ item: "plugin:moss/google.", turn: () => { throw new Error("Fill in App id first: the steps on Google's page say where it comes from."); } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await settle();
    expect(calls.find((c) => c.method === "plugin.setEnabled")?.params).toEqual({ id: "moss/google", enabled: true });
    expect(screen.getByText(/^Fill in App id first/)).toBeTruthy();
  });

  test("once it is on, each service has its own sign-in by its name", async () => {
    const { calls } = await mount({ enabled: true, item: "plugin:moss/google.", auth: [{ index: 0, name: "Gmail", state: "signed-out" }, { index: 1, name: "Google Calendar", state: "signed-in" }] });
    expect(screen.getByText("Sign-ins")).toBeTruthy();
    expect([screen.getByRole("button", { name: "Sign in to Gmail" }), screen.getByRole("button", { name: "Sign out of Google Calendar" })]).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Gmail" }));
    await settle();
    expect(calls.find((c) => c.method === "plugin.auth.signIn")?.params).toEqual({ id: "moss/google", index: 0 });
    expect(screen.getByText("Finish signing in in your browser.")).toBeTruthy();
  });
});
