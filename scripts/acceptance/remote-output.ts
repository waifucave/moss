// screen-joined.yml, only=output. Alpha's window, Beta's command. Each run has its own output so a stale card can't count.
import type { Cdp } from "./cdp";

interface Window {
  cdp: Cdp;
  until<T>(what: string, ms: number, probe: () => Promise<T | undefined | false>): Promise<T>;
  press(what: string, selector: string): Promise<void>;
  check(name: string, ok: boolean, detail?: string): void;
  rests(): Promise<unknown>;
  approve(): Promise<void>;
  inspect(): Promise<void>;
  disconnect(): void;
  offline(): Promise<boolean>;
}

export async function remoteOutput({ cdp, until, press, check, rests, approve, inspect, disconnect, offline }: Window) {
  const box = ".cl-composer__field";
  const doc = await until("the composer", 30_000, async () => {
    for (const d of await cdp.documents()) if (await cdp.centerOf(d.session, box).catch(() => undefined)) return d.session;
  });
  const link = ".cl-conv-tools__live";
  const page = async <T>(js: string) => await cdp.evaluate(doc, js) as T;
  const shot = async (name: string) => {
    const root = (await cdp.documents()).find((d) => d.url === "moss-core://app/");
    if (!root) throw new Error("Missing window");
    const { data } = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 85 }, root.session);
    console.log(`@@OUTPUT ${name}`);
    for (const line of data.match(/.{1,3000}/g) ?? []) console.log("@@D " + line);
    console.log("@@ENDOUTPUT " + name);
  };
  for (const [fruit, count] of [["pear", 24], ["apple", 90]] as const) {
    await rests();
    const description = "Wait for the " + fruit + " harvest";
    const command = `for i in $(seq 1 ${count}); do echo "${fruit} $i"; sleep 1; done`;
    const text = "ACCEPTANCE-CALLS " + JSON.stringify([{ tool: "Bash", input: { command, description, run_in_background: true } }]);
    await press("the box", box);
    await cdp.send("Input.insertText", { text }, doc);
    await press("Send", ".cl-composer__send:not(:disabled)");
    await approve();
    const read = () => page<{ link: string; lines: string[]; heading: string; visible: boolean; tasks: string }>(`(() => {
      const tasks = document.querySelector(".cl-tasks");
      const card = [...document.querySelectorAll(".cl-tasks__card[data-open]")].find(c => c.querySelector(".cl-tasks__name")?.innerText === ${JSON.stringify(description)});
      const rect = card?.getBoundingClientRect();
      return { link: document.querySelector(".cl-conv-tools__live")?.innerText ?? "", heading: card?.closest("section")?.getAttribute("aria-label") ?? "",
        lines: (card?.querySelector(".cl-tasks__output")?.innerText ?? "").split("\\n").filter(Boolean), visible: !!rect && rect.width > 0 && rect.top < innerHeight && rect.bottom > 0, tasks: tasks?.innerText ?? "" };
    })()`);
    const observed = setTimeout(() => { void inspect().catch(() => console.log("No command snapshot")); }, 4_000);
    const step = await until("the live output link", 25_000, async () => (await read()).link === "View live output").catch(() => false);
    check(fruit + "_step_has_its_link_on_alpha", step);
    await shot(fruit + "-link");
    if (!step) {
      clearTimeout(observed);
      await inspect();
      throw new Error("Missing live output link");
    }
    await press("View live output", link);
    const first = await until("printed lines in the right task", 15_000, async () => {
      const card = await read();
      return card.visible && card.heading.startsWith("Running") && card.lines[0] === fruit + " 1" ? card.lines.length : undefined;
    });
    check(fruit + "_opened_its_command", first > 0);
    const later = await until("more live lines", 10_000, async () => {
      const card = await read();
      return card.heading.startsWith("Running") && card.lines.length >= first + 2 ? card.lines : undefined;
    });
    check(fruit + "_new_lines_arrived_in_order", later.every((l, i) => l === fruit + " " + (i + 1)), `${first} to ${later.length}`);
    await shot(fruit + "-running");
    if (fruit === "pear") {
      const end = await until("last line under Finished", 50_000, async () => {
        const card = await read();
        return card.visible && card.heading.startsWith("Finished") && !card.link && card.lines.at(-1) === "pear 24" ? card.lines : undefined;
      });
      check("the_link_went_and_the_right_command_finished", end.length === count && end.every((l, i) => l === "pear " + (i + 1)));
      await shot("finished");
    } else {
      disconnect();
      await until("Beta offline on Alpha", 90_000, offline);
      const said = await until("the panel says Beta is away", 15_000, async () => /Beta.*(off|reach|disconnect)/i.test((await read()).tasks)).catch(() => false);
      const now = await read();
      check("the_panel_says_beta_is_away", said === true);
      check("the_last_output_stays_without_a_false_end", now.visible && now.lines.length >= later.length && !now.heading.startsWith("Finished"));
      await shot("away");
    }
  }
}
