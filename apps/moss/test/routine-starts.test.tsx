import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";
import type { MossBridge, RoutineNew, RoutineTrigger } from "../src/shared/view";

GlobalRegistrator.register();
const { act, cleanup, render, fireEvent } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Routines } = await import("../src/window/panel/SidePanel");
const { showLanguage } = await import("../src/window/window-text");
afterEach(() => { cleanup(); showLanguage("en"); });
afterAll(async () => { await GlobalRegistrator.unregister(); });

const slack: RoutineTrigger = { type: "slack", title: "When a Slack message comes", fields: {}, form: [{ key: "in", title: "Channel or person" }, { key: "words", title: "With the words" }] };
const change = async (selector: string, value: string) => act(async () => { fireEvent.change(document.querySelector(selector)!, { target: { value } }); });
const pick = (kind: string) => change("[data-routine-start]", kind);
const press = async (selector: string) => act(async () => { fireEvent.click(document.querySelector(selector)!); });
const save = () => document.querySelector<HTMLButtonElement>("[data-routine-save]")!;

async function open(starts: RoutineTrigger[]) {
  const requests: RoutineNew[] = [], plugins: string[] = [];
  window.moss = {
    routines: async () => ({ rows: [], away: [], starts }),
    createRoutine: async (_bot: string, made: RoutineNew) => { requests.push(made); return { ok: false, why: "Check the name." }; },
  } as unknown as MossBridge;
  await act(async () => { render(h(Routines, { front: true, bot: { id: "juniper", name: "Juniper", mood: "idle", unread: false }, onPlugin: id => plugins.push(id) })); });
  await press("[data-routine-new]");
  await change("[data-routine-name]", "Morning");
  await change("[data-routine-instructions]", "Tell me.");
  return { requests, plugins };
}

test("the selected start alone goes with a new routine, including a fieldless web address", async () => {
  const { requests } = await open([slack, { type: "custom", title: "A new item", form: [{ key: "item", title: "Its name", required: true, max: 30 }], fields: {} },
    { type: "webhook", title: "Web address", fields: {}, form: [] }]);
  expect(document.querySelector("[data-routine-time]")).not.toBeNull();
  await pick("slack");
  await change("[data-routine-field=in]", " Anna ");
  await pick("custom");
  expect(document.querySelector("[data-routine-time]")).toBeNull();
  expect(save().disabled).toBe(true);
  expect(document.querySelector<HTMLInputElement>("[data-routine-field=item]")?.maxLength).toBe(30);
  await change("[data-routine-field=item]", "Parcel");
  await press("[data-routine-save]");
  expect(requests[0]).toEqual({ name: "Morning", instructions: "Tell me.", thread: "fork", trigger: { type: "custom", fields: { item: "Parcel" } } });
  expect(document.querySelector("[data-routine-said]")?.textContent).toBe("Check the name.");
  await pick("slack");
  await press("[data-routine-save]");
  expect(requests[1]?.trigger).toEqual({ type: "slack", fields: { in: "Anna" } });
  await pick("webhook");
  await press("[data-routine-save]");
  expect(requests[2]?.trigger).toEqual({ type: "webhook", fields: {} });
  await pick("schedule");
  await press("[data-routine-save]");
  expect(requests[3]).toEqual({ name: "Morning", instructions: "Tell me.", thread: "fork", schedule: "0 9 * * *" });
});

test("the disconnected service leads to its setup page and the form refreshes without losing the draft", async () => {
  showLanguage("ja");
  const starts: RoutineTrigger[] = [{ ...slack, connect: { plugin: "moss/slack", name: "Slack" } }];
  const { plugins, requests } = await open(starts);
  await pick("slack");
  expect(document.querySelector("option[value=slack]")?.textContent).toBe("Slackにメッセージが届いたとき");
  expect(document.querySelector("[data-routine-connect] button")?.textContent).toBe("接続");
  expect(save().disabled).toBe(true);
  await press("[data-routine-connect] button");
  expect(plugins).toEqual(["plugin:moss/slack."]);
  starts[0] = slack;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(document.querySelector("[data-routine-field=in]")?.parentElement?.textContent).toBe("チャンネルまたは相手");
  await press("[data-routine-save]");
  expect(requests[0]).toEqual({ name: "Morning", instructions: "Tell me.", thread: "fork", trigger: { type: "slack", fields: {} } });
});
