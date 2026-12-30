import { afterEach, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MarkdownText } from "../client/Markdown";
import { drawable, openUIFence, ReplyLibrary } from "../client/openui/Block";
import { codeLibrary, codeRenderers } from "../client/openui/code/library";
import { codeCatalog, codePrompt } from "../client/openui/code/catalog";
import { openuiBlock } from "../gallery/fixtures";
import { expression, trajectory } from "../client/openui/code/expression";
import { ReplyPictures, SpeechTurns } from "../client/openui/block-context";
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { ConversationEntry } from "../client/entry";
import { SettingsFeed } from "../client/openui/code/connected";

afterEach(cleanup);

test("Listen waits for device speech, releases it at the end and stops on unmount", async () => {
  const spoken: SpeechSynthesisUtterance[] = [];
  const cancel = mock(() => {});
  const done = mock(async () => {});
  const grant = Promise.withResolvers<void>();
  const take = mock(async (_name: string) => {
    await grant.promise;
    return { id: "sample", until: 10000, lost: new Promise<never>(() => {}), done, extend: async () => 0 };
  });
  const original = Object.getOwnPropertyDescriptor(window, "speechSynthesis");
  const constructor = Object.getOwnPropertyDescriptor(globalThis, "SpeechSynthesisUtterance");
  try {
    Object.defineProperty(globalThis, "SpeechSynthesisUtterance", { configurable: true, value: class {} });
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
      getVoices: () => [{ localService: true, lang: "en" }], speak: (u: SpeechSynthesisUtterance) => spoken.push(u), cancel,
    } });
    const view = render(<SpeechTurns.Provider value={{ take }}><ReplyLibrary.Provider value={codeLibrary}>
      <MarkdownText text={openuiBlock('root = Card([Pronounce("Lead pipe","en","led")])')} renderFence={openUIFence} />
    </ReplyLibrary.Provider></SpeechTurns.Provider>);
    press(screen.getByText("Listen"));
    expect(take.mock.calls[0]?.[0]).toBe("device/speech");
    expect(spoken).toHaveLength(0);
    await act(async () => { grant.resolve(); await settle(); });
    expect(spoken).toHaveLength(1);
    expect(done).not.toHaveBeenCalled();
    await act(async () => { spoken[0]!.onend?.call(spoken[0]!, {} as SpeechSynthesisEvent); await settle(); });
    expect(done).toHaveBeenCalledTimes(1);
    press(screen.getByText("Listen"));
    await act(() => settle());
    view.unmount();
    expect(cancel).toHaveBeenCalledTimes(1);
  } finally {
    if (original) Object.defineProperty(window, "speechSynthesis", original);
    else Reflect.deleteProperty(window, "speechSynthesis");
    if (constructor) Object.defineProperty(globalThis, "SpeechSynthesisUtterance", constructor);
    else Reflect.deleteProperty(globalThis, "SpeechSynthesisUtterance");
  }
});

function draw(parts: string, onAction = mock((_text: string) => {})) {
  render(<ReplyLibrary.Provider value={codeLibrary}>
    <MarkdownText text={openuiBlock("root = Card([" + parts + "])")} renderFence={openUIFence} onAction={onAction} />
  </ReplyLibrary.Provider>);
  return onAction;
}
function press(el: Element) {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "isTrusted", { value: true });
  act(() => { el.dispatchEvent(event); });
}

test("coding sessions carry the exact rendered catalogue, separate from bot and phone components", () => {
  expect(Object.keys(codeRenderers).sort()).toEqual(Object.keys(codeLibrary.components).sort());
  expect(codeLibrary.toSpec().components).toEqual(codeCatalog.toSpec().components);
  expect(readFileSync(join(import.meta.dir, "../../../../../packages/core/src/agents/code-answers.md"), "utf8").trim()).toBe(codePrompt().trim());
  const program = 'root = Card([Badge("Ready")])';
  expect(drawable(program)).toBe(false);
  expect(drawable(program, codeLibrary)).toBe(true);
});

test("segmented choices, dates, suggestions and switches submit their current values", () => {
  const send = draw('Form("Plan", [FormControl("Day", DatePicker("day", "2026-03-29")), FormControl("City", Suggest("city", ["Porto"], "Porto")), FormControl("Mode", Segments("mode", [Option("a","One"), Option("b","Two")], "a")), FormControl("Notify", Toggle("notify", false))], Buttons([Button("Continue")]))');
  fireEvent.click(screen.getByRole("radio", { name: "Two" }));
  fireEvent.click(screen.getByRole("switch"));
  press(screen.getByText("Continue"));
  expect(send.mock.calls).toEqual([["Day: 2026-03-29\nCity: Porto\nMode: Two\nNotify: Yes"]]);
});

test("a local edit is preserved exactly in an explicit run request", () => {
  const send = draw('Draft("code","Task","pass")');
  fireEvent.change(screen.getByLabelText("Code"), { target: { value: "def f():\n    return 3" } });
  expect(send).not.toHaveBeenCalled();
  press(screen.getByText("Ask to run"));
  expect(send.mock.calls).toEqual([["Run this code:\ndef f():\n    return 3"]]);
});

test("search, filter and details preserve a separate selection and checklist", () => {
  const send = draw('Explorer("Plans", [Item("Basic","Free","Local","Personal"),Item("Team","Shared","Hosted","Business")], "grid"), Checklist(["Build","Test"],["Build"])');
  fireEvent.click(screen.getByText("Team"));
  fireEvent.change(screen.getByLabelText("Search"), { target: { value: " FREE " } });
  expect(screen.queryByText("Team")).toBeNull();
  fireEvent.click(screen.getByText("Details"));
  expect(screen.getByText("Selected · Team")).toBeTruthy();
  fireEvent.click(screen.getByText("Test"));
  expect(screen.getByText("2 of 2")).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

test("numeric sorting keeps missing values separate from zero", () => {
  draw('DataTable(["Price"], [[100],[null],[9],[0]])');
  const price = screen.getByRole("button", { name: "Price" });
  expect(price.querySelector("[data-moss-icon]")).toBeNull();
  fireEvent.click(price);
  expect(screen.getAllByRole("cell").map(e => e.textContent)).toEqual(["0", "9", "100", "Unavailable"]);
  expect(price.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
  expect(price.querySelector("[data-moss-icon]")?.getAttribute("data-moss-icon")).toBe("arrow-up");
  fireEvent.click(price);
  expect(screen.getAllByRole("cell").map(e => e.textContent)).toEqual(["100", "9", "0", "Unavailable"]);
  expect(price.closest("th")?.getAttribute("aria-sort")).toBe("descending");
  expect(price.querySelector("[data-moss-icon]")?.getAttribute("data-moss-icon")).toBe("arrow-down");
});

test("graph expressions intersect, leave a gap at zero and show invalid rows", () => {
  for (const x of [-1, 3]) expect(expression("x^2")!(x)).toBe(expression("2*x+3")!(x));
  expect(expression("-2^2")!(0)).toBe(-4);
  draw('Grapher(["1/x","sin("])');
  expect(screen.getByText("Check expression")).toBeTruthy();
  expect(document.querySelector("path")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
  const shot = trajectory(20, 45);
  expect(shot.distance).toBeCloseTo(40.77, 2);
  expect(shot.height).toBeCloseTo(10.19, 2);
  expect(shot.duration).toBeCloseTo(2.88, 2);
});

test("points include measured zeros, gaps and coincident readings in their original order", () => {
  draw('Plot("Readings", [Point(1,0,"Start"), Point(2,null), Point(5,2,"A"), Point(5,2,"B")], "line")');
  expect(document.querySelectorAll("circle")).toHaveLength(3);
  expect(screen.getByText("1 missing")).toBeTruthy();
  fireEvent.change(screen.getByRole("slider"), { target: { value: "3" } });
  expect(screen.getByText("B x 5 · y 2")).toBeTruthy();
});

test("horizontal bars share a zero baseline, empty pies have no ring", () => {
  draw('Breakdown("Totals",[Slice("A",95),Slice("B",100),Slice("C",null)],"bars"), Breakdown("Shares",[Slice("A",0)],"pie")');
  expect(Array.from(document.querySelectorAll("rect"), r => r.getAttribute("width"))).toEqual(["95", "100"]);
  expect(screen.getByText("Unavailable")).toBeTruthy();
  expect(document.querySelector("circle")).toBeNull();
});

test("a hint preserves the answer and review does not send a turn", () => {
  const send = draw('Quiz([Question("Capital?",["Porto","Lisbon"],"Lisbon","Portugal","Look south")]), Deck([Flashcard("Olá","Hello")]), Flow([Step("Start","Review",["Finish"]),Step("Finish","Complete",[])])');
  fireEvent.click(screen.getByText("Lisbon"));
  fireEvent.click(screen.getByText("Hint"));
  fireEvent.click(screen.getByText("Check answer"));
  expect(screen.getByText("Correct Portugal")).toBeTruthy();
  fireEvent.click(screen.getByText("Show answer"));
  fireEvent.click(screen.getByText("Got it"));
  expect(screen.getByText("Review complete")).toBeTruthy();
  const next = screen.getByRole("button", { name: "Go to Finish" });
  expect(next.querySelector("[data-moss-icon]")?.getAttribute("data-moss-icon")).toBe("arrow-right");
  fireEvent.click(next);
  expect(screen.getByText("Complete")).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

test("the carousel uses the reply's previews, retains alt text and stops at the last slide", () => {
  render(<ReplyPictures.Provider value={[{ kind: "picture", state: "ok", n: 1, name: "fern.jpg", previewUrl: "data:image/jpeg;base64,QUJD" }]}>
    <ReplyLibrary.Provider value={codeLibrary}>
      <MarkdownText text={openuiBlock('root = Card([Gallery([Picture("fern.jpg","Fern"),Picture("sea.jpg","Sea")],"carousel")])')} renderFence={openUIFence} />
    </ReplyLibrary.Provider>
  </ReplyPictures.Provider>);
  expect(screen.getByAltText("Fern")).toBeTruthy();
  fireEvent.click(screen.getByText("Next"));
  expect(screen.getByText("Preview unavailable")).toBeTruthy();
  expect(screen.getByText("Sea")).toBeTruthy();
  expect((screen.getByText("Next") as HTMLButtonElement).disabled).toBe(true);
});

test("video and pronunciation wait for a press and retain written cues", () => {
  draw('Video("Talk",null,[18],"Opening"), Pronounce("Lead pipe","en","led"), Entity("Copper","Metal",null,"book")');
  expect(document.querySelector("video")).toBeNull();
  expect(screen.getByText("led")).toBeTruthy();
  expect(screen.getByText("Copper")).toBeTruthy();
  expect((screen.getByText("0:18") as HTMLButtonElement).disabled).toBe(true);
});

test("two-way conversion accepts decimal commas and clearing either amount", () => {
  const send = draw('Exchange("EUR","GBP",0.8,"Friday")');
  const eur = screen.getByLabelText("EUR") as HTMLInputElement;
  const gbp = screen.getByLabelText("GBP") as HTMLInputElement;
  fireEvent.change(eur, { target: { value: "12,50" } });
  expect(gbp.value).toBe("10");
  fireEvent.change(gbp, { target: { value: "" } });
  expect(eur.value).toBe("");
  expect(send).not.toHaveBeenCalled();
  press(screen.getByText("Ask for update"));
  expect(send.mock.calls[0]?.[0]).toContain("EUR · GBP");
});

test("stock periods use known readings, unplayed fixtures omit scores and missing observations preserve forecasts", () => {
  draw('Stock("Price",[Point(0,5),Point(1,7),Point(2,2),Point(3,5),Point(4,6),Point(5,9)],"Monday"), Scoreboard("East","West","Scheduled","Today"), Weather("Porto","",[Reading("Friday","Showers")],"Today")');
  fireEvent.click(screen.getByText("Last five"));
  expect(document.querySelectorAll("circle")).toHaveLength(5);
  expect(screen.getByText("Scheduled")).toBeTruthy();
  expect(screen.getByText("Observation unavailable")).toBeTruthy();
  expect(screen.getByText("Showers")).toBeTruthy();
  expect(document.querySelectorAll(".cl-conv-ui__stat-value")).toHaveLength(1);
});

test("late scans are ordered by event time, fixed times retain their offsets", () => {
  draw('Tracking("package","Parcel",[Reading("2026-10-25T01:15:00Z","Delivered"),Reading("2026-10-25T01:45:00+01:00","Dispatched")],"Sunday"), Clock(["Europe/Lisbon"],"2026-10-25T01:15:00Z")');
  expect(Array.from(document.querySelectorAll(".cl-code-list strong"), e => e.textContent)).toEqual(["Dispatched","Delivered"]);
  expect(screen.getByText("Fixed time")).toBeTruthy();
});

test("coincident pins remain individually selectable, route selection and offers stay local", () => {
  const send = draw('Places([Pin("A",40,1,"Shop"),Pin("B",40,1,"Cafe")],"Thursday"), Route("Trip",[Item("Rail","Leg unavailable")],"Thursday"), Offers("flights","Options",[Item("Morning","09:00"), Item("Evening","19:00")],"Thursday")');
  fireEvent.click(screen.getByText("2 · B"));
  expect(screen.getByText(/Cafe ·/)).toBeTruthy();
  fireEvent.click(screen.getByText("Rail"));
  expect(screen.getByText("Selected · Rail")).toBeTruthy();
  fireEvent.click(screen.getByText("Next"));
  expect(screen.getByText("Evening")).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
});

test("every coding transcript picture uses a drawable program", async () => {
  const fixtures = join(import.meta.dir, "../../../../../apps/desktop/scripts/code-reply-examples.ts");
  const { codeReplies } = await import(fixtures) as { codeReplies: { program: string; title: string }[] };
  for (const { program, title } of codeReplies) {
    const view = render(<ReplyLibrary.Provider value={codeLibrary}>
      <MarkdownText text={openuiBlock(program)} renderFence={openUIFence} />
    </ReplyLibrary.Provider>);
    expect(screen.getByText(title)).toBeTruthy();
    expect(view.container.querySelector(".cl-conv-ui__card")!.children.length).toBeGreaterThan(1);
    view.unmount();
  }
});

test.each(["coding", "agent", "bot", "side-thread"])("session kind %s selects its own catalogue at the host entry", async kind => {
  const api = fakeApi({
    sessions: {
      list: async () => [],
      watch: () => () => undefined,
      get: async (id: string) => ({ id, kind }) as never,
      history: async () => ({ events: [
        { type: "user_message", seq: 1, ts: 1_001, text: "Progress?" },
        { type: "assistant_message", seq: 2, ts: 1_002, text: openuiBlock('root = Card([Checklist(["Review changes"])])') },
      ] as never, hasMore: false }),
      follow: () => () => undefined,
    },
  });
  const core = fakeCore({} as never);
  const runtime = runtimeWith({
    api: () => api, core: () => core,
    spot: name => name === "conversation.message" ? { shape: "keyed", keep: ["approval"] } :
      name === "conversation.message.extra" || name === "conversation.message.action" ? { shape: "list" } : undefined,
  });
  render(<TestLayer runtime={runtime}><ConversationEntry props={{ bot: { id: "alpha", name: "Alpha" }, session: "s_alpha", now: 2_000 }} /></TestLayer>);
  await act(() => settle());
  expect(!!screen.queryByRole("checkbox")).toBe(kind === "coding");
  expect(!!document.querySelector(".cl-conv-code")).toBe(kind !== "coding");
});

test("a source with the person's key saved refreshes live through the host; without one it asks the agent", async () => {
  const hosted: { handler?: string; args?: unknown }[] = [];
  const api = fakeApi({
    sessions: {
      list: async () => [],
      watch: () => () => undefined,
      get: async (id: string) => ({ id, kind: "coding" }) as never,
      history: async () => ({ events: [
        { type: "user_message", seq: 1, ts: 1_001, text: "EUR to GBP?" },
        { type: "assistant_message", seq: 2, ts: 1_002, text: openuiBlock('root = Card([Exchange("EUR","GBP",0.8,"Friday")])') },
      ] as never, hasMore: false }),
      follow: () => () => undefined,
    },
    host: {
      call: async (handler: string, args?: unknown) => {
        hosted.push({ handler, args });
        return { asOf: "12:05", source: "https://api.currencyapi.com/v3/latest", fields: { base: "EUR", target: "GBP", rate: 0.9 } } as never;
      },
      on: () => () => undefined,
    },
  });
  const core = fakeCore({
    "plugin.auth.list": async () => ({ auth: [{ index: 0, method: "api-key", state: "signed-in", secret: "currency-key" }] }),
  });
  const runtime = runtimeWith({
    api: () => api, core: () => core,
    spot: name => name === "conversation.message" ? { shape: "keyed", keep: ["approval"] } :
      name === "conversation.message.extra" || name === "conversation.message.action" ? { shape: "list" } : undefined,
  });
  render(<TestLayer runtime={runtime}><ConversationEntry props={{ bot: { id: "alpha", name: "Alpha" }, session: "s_alpha", now: 2_000 }} /></TestLayer>);
  await act(() => settle());
  expect(screen.queryByText("Ask for update")).toBeNull();
  fireEvent.change(screen.getByLabelText("EUR"), { target: { value: "10" } });
  fireEvent.click(screen.getByText("Refresh"));
  await act(() => settle());
  expect(screen.getByLabelText("GBP")).toHaveProperty("value", "9");
  expect(hosted).toEqual([expect.objectContaining({ handler: "liveFeed", args: expect.objectContaining({ kind: "Exchange" }) })]);
  expect((hosted[0]!.args as { props: Record<string, unknown> }).props).toMatchObject({ base: "EUR", target: "GBP" });
});

test("a refreshed restaurant list withdraws a lost time, changing the date requires new availability", async () => {
  const send = mock((_text: string) => {});
  const feed = async () => ({ asOf: "12:02", fields: { title: "Cafe", date: "2027-01-08", party: 2, slots: [] } });
  render(<SettingsFeed.Provider value={{ Reservation: feed }}><ReplyLibrary.Provider value={codeLibrary}>
    <MarkdownText text={openuiBlock('root = Card([Reservation("Cafe","2027-01-08",2,[Item("19:30","Terrace")],"12:00")])')} renderFence={openUIFence} onAction={send} />
  </ReplyLibrary.Provider></SettingsFeed.Provider>);
  fireEvent.click(screen.getByText("19:30"));
  expect(screen.getByText("No reservation made")).toBeTruthy();
  fireEvent.click(screen.getByText("Refresh"));
  await act(() => settle());
  expect(screen.getByText(/no longer listed/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2027-01-09" } });
  expect(send).not.toHaveBeenCalled();
  press(screen.getByText("Check availability"));
  expect(send.mock.calls[0]?.[0]).toContain("2027-01-09 for 2 guests");
});

test("partial draft and graph settle with the complete reply before editing is enabled", () => {
  const view = (source: string, streaming: boolean) => <ReplyLibrary.Provider value={codeLibrary}>
    <MarkdownText text={source} streaming={streaming} renderFence={openUIFence} />
  </ReplyLibrary.Provider>;
  const source = openuiBlock('root = Card([Draft("writing","Release notes","The final paragraph"),Grapher(["x^2"])])');
  const result = render(view(source.slice(0, source.indexOf("paragraph")), true));
  result.rerender(view(source, true));
  expect((screen.getByLabelText("Draft") as HTMLTextAreaElement).disabled).toBe(true);
  result.rerender(view(source, false));
  expect((screen.getByLabelText("Draft") as HTMLTextAreaElement).value).toBe("The final paragraph");
  expect(screen.getByDisplayValue("x^2")).toBeTruthy();
});

test("a failed provider refresh keeps the last reported state and observation time", async () => {
  const feed = async () => { throw Error("offline"); };
  render(<SettingsFeed.Provider value={{ Scoreboard: feed }}><ReplyLibrary.Provider value={codeLibrary}>
    <MarkdownText text={openuiBlock('root = Card([Scoreboard("North","South","Suspended","18:14",2,1)])')} renderFence={openUIFence} />
  </ReplyLibrary.Provider></SettingsFeed.Provider>);
  fireEvent.click(screen.getByText("Refresh"));
  await act(() => settle());
  expect(screen.getByText("Suspended")).toBeTruthy();
  expect(Array.from(document.querySelectorAll(".cl-conv-ui__stat-value"), e => e.textContent)).toEqual(["2", "1"]);
  expect(screen.getByText("Refresh failed · Snapshot · 18:14")).toBeTruthy();
  expect(screen.getByText("Refresh").hasAttribute("disabled")).toBe(false);
});

test("the dashboard recalculates both endpoints without a turn", () => {
  const send = mock((_text: string) => {});
  render(<ReplyLibrary.Provider value={codeLibrary}>
    <MarkdownText text={openuiBlock('$count = 4\n$price = 20\nroot = Card([Slider("count",1,32,1,$count),Slider("price",5,100,5,$price),Stat("Month",$count*$price),Stat("Year",$count*$price*12)])')} renderFence={openUIFence} onAction={send} />
  </ReplyLibrary.Provider>);
  const totals = () => Array.from(document.querySelectorAll(".cl-conv-ui__stat-value"), e => e.textContent);
  expect(totals()).toEqual(["80","960"]);
  for (const [count,price,month,year] of [["1","5","5","60"],["32","100","3200","38400"]] as const) {
    fireEvent.change(screen.getByLabelText("count"), { target: { value: count } });
    fireEvent.change(screen.getByLabelText("price"), { target: { value: price } });
    expect(totals()).toEqual([month,year]);
  }
  expect(send).not.toHaveBeenCalled();
});

test("choosing a local image keeps it on its own slide, and removing it releases the preview", () => {
  const send = draw('Gallery([Picture("one.png","One"),Picture("two.png","Two")],"carousel")');
  const picker = document.querySelector<HTMLInputElement>('input[data-picture="one.png"]')!;
  const file = new File(["image"], "one.png", { type: "image/png" });
  fireEvent.change(picker, { target: { files: [file] } });
  expect(screen.getByAltText("One").getAttribute("src")).toStartWith("blob:");
  fireEvent.click(screen.getByText("Next"));
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(screen.getByText("Previous"));
  expect(screen.getByRole("img", { name: "One" })).toBeTruthy();
  fireEvent.click(screen.getByText("Remove local image"));
  expect(screen.queryByAltText("One")).toBeNull();
  expect(send).not.toHaveBeenCalled();
});
