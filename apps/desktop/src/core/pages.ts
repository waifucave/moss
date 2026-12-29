import { errorWords, windowLanguage } from "@waifucave/moss-plugin-sdk/ui/bridge";
// The core's own pages, drawn in a window's root over whatever fills it (spec §5.8): the welcome setup guide (§3.3)
// and safe mode's plugin manager. Core code only, as the rest of the root: plain DOM, no plugin's, no inline styles
// (the root's CSP), and the daemon only through the main process's checked calls (`mossRoot.call`). A key the user
// pastes goes from its field to that call and nowhere else: never stored here, never shown again, never logged.

import { createElement } from "react";
import { createPortal, flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ShardCreator } from "@waifucave/moss-plugin-sdk/shard-creator";
import { readShard, type ShardDesign } from "@waifucave/moss-plugin-sdk/ui/shards";
import { previewShard, reactionFor, sunrise } from "@waifucave/moss-plugin-sdk/daybreak";
import { relativeTime, renewsKind } from "./key-origin-text";
import { ModelChoice, ProviderChoices } from "@waifucave/moss-plugin-sdk/daybreak/choices";

export type Translate = (key: string, params?: Record<string, string | number>) => string;
export type Call = (name: string, params?: unknown) => Promise<unknown>;

interface ProviderView {
  id: string;
  name: string;
  terms?: { url: string } | { text: string };
  auth: { index: number; method: "api-key" | "oauth-pkce" | "custom" | "core"; state: string; saved?: number; account?: string; help?: string; reason?: string; from?: { computer: string; at: number }; renewsOn?: { computer: string; self: boolean; waiting?: "off"; id?: string } }[];
  /** The catalog providers it serves: added when the engine's setup counts one (a local server that answers). */
  providers?: string[];
  /** A local server's plugin: whether it answers now. */
  local?: { running: boolean; models: number };
}

interface ManagedPlugin {
  id: string;
  name: string;
  state: string;
  enabled: boolean;
  source: string;
  reason?: string;
  child: boolean;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string | null | undefined)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined) e.append(c);
  return e;
}

function button(label: string, run: () => void | Promise<void>, attrs: Record<string, string> = {}): HTMLButtonElement {
  const b = el("button", { type: "button", ...attrs }, label);
  b.addEventListener("click", () => {
    b.disabled = true;
    void Promise.resolve(run()).finally(() => {
      if (b.isConnected) b.disabled = false;
    });
  });
  return b;
}

function message(err: unknown): string {
  return errorWords(err);
}

const creators = new WeakMap<HTMLElement, Root>();
export function unmountCreator(host: HTMLElement) {
  creators.get(host)?.unmount();
  creators.delete(host);
}

/** A page's frame: a dialog over the window with a title, a body and its actions. */
function frame(host: HTMLElement, title: string, onClose: (() => void) | undefined, t: Translate): { body: HTMLElement; actions: HTMLElement; status: HTMLElement } {
  unmountCreator(host);
  host.replaceChildren();
  host.hidden = false;
  const body = el("div", { class: "moss-page__body" });
  const actions = el("div", { class: "moss-page__actions" });
  const status = el("p", { class: "moss-page__status", role: "status", "aria-live": "polite" });
  const head = el("header", { class: "moss-page__head" }, el("h1", {}, title));
  if (onClose !== undefined) head.append(button(t("safe.close"), onClose, { class: "moss-page__close" }));
  host.append(el("section", { class: "moss-page", role: "dialog", "aria-modal": "true", "aria-label": title }, head, body, status, actions));
  return { body, actions, status };
}

// -------------------------------------------------------------------------------------------------
// The welcome setup guide
// -------------------------------------------------------------------------------------------------

interface SetupView {
  shared?: boolean;
  paired?: number;
  signedOut?: string;
  ready: boolean;
  missing: ("provider" | "model" | "default-provider")[];
  providers: string[];
  default?: { model: string; source: "chosen" | "computed"; effort?: string };
  recommended?: Record<string, { model: string; effort?: string }>;
  /** The local servers that answered, with how many models each lists (0: none pulled yet). */
  local?: Record<string, number>;
  /** The model MOSS runs itself, where this environment has it: it answers while nothing is set up. */
  localModel?: { model: string; name: string };
  /** While its files aren't on this environment yet: where they stand, in the engine's sentence. */
  localNotHere?: string;
  dismissed: boolean;
  /** The default model whose provider is signed out, in names a person knows (`welcome.setup`). */
  signedOutAs?: { model: string; provider: string };
  /** `not-running`: the default's provider is a local server that isn't running. */
  signedOutWhy?: "not-running";
}

interface PickView {
  id: string;
  name: string;
  provider: string;
  providerName: string;
  efforts?: string[];
  defaultEffort?: string;
}

/** Where the Windows sandbox for bots' commands stands (the engine's `sandbox.state`): its sentences and button are drawn as they are. */
interface SandboxView {
  supported: boolean;
  kind: "ready" | "missing" | "needs-update" | "unavailable" | "unsupported";
  say: string;
  button?: string;
  working: boolean;
  last?: { result: "done" | "declined" | "failed"; say: string };
}

/** How often the sandbox's state is read again while Windows' permission prompt or the setup behind it is going. */
const SANDBOX_POLL_MS = 3_000;

/** The sandbox's sentence, its button and what a No left, in a box that asks the engine again while the setup goes. One piece for the guide's
 *  Windows step and the Settings row's twin (plugins/moss/plugins/settings). Nothing is drawn while the engine says it is not Windows. */
export function sandboxBox(t: Translate, call: Call, onRow?: (row: SandboxView) => void): HTMLElement {
  const box = el("div", { class: "moss-page__sandbox", "data-moss-sandbox": "" });
  box.hidden = true;
  let timer: ReturnType<typeof setInterval> | undefined;
  const draw = (row: SandboxView): void => {
    onRow?.(row);
    box.hidden = !row.supported;
    box.dataset.mossSandbox = row.working ? "working" : row.kind;
    box.replaceChildren(el("p", {}, row.say));
    if (row.last !== undefined && !row.working) box.append(el("p", { class: "moss-page__note", role: "status", "data-moss-sandbox-last": row.last.result }, row.last.say));
    if (row.button !== undefined) {
      box.append(button(row.button, async () => {
        try { draw((await call("welcome.sandboxSetup")) as SandboxView); } catch (err) { box.append(el("p", { class: "moss-page__note", role: "status" }, t("welcome.failed", { error: message(err) }))); }
      }, { "data-moss-sandbox-button": "" }));
    }
    if (row.working && timer === undefined) timer = setInterval(() => { if (!box.isConnected) { clearInterval(timer); timer = undefined; return; } void load(); }, SANDBOX_POLL_MS);
    if (!row.working && timer !== undefined) { clearInterval(timer); timer = undefined; }
  };
  const load = async (): Promise<void> => { try { draw((await call("welcome.sandbox")) as SandboxView); } catch { /* an engine without it shows nothing */ } };
  void load();
  return box;
}

/** The pauses before the tries that follow a read of the providers that got no answer in time (a read already waited 10 s). */
export const WELCOME_REREAD_WAITS: readonly number[] = [2_000, 5_000, 10_000, 30_000];

export async function showWelcome(host: HTMLElement, t: Translate, call: Call, done: () => void, rereadWaits: readonly number[] = WELCOME_REREAD_WAITS, firstRun = false, joinComputer?: () => void): Promise<void> {
  /** A press the engine or the app didn't take is said at the foot of the step, and the step stays. */
  const refused = (): void => {
    const status = host.querySelector(".moss-page__status");
    if (status !== null) status.textContent = t("welcome.try-again");
  };
  const pairButton = (first: boolean) => button(t("guide.join"), async () => {
    if (!joinComputer) return;
    try {
      await call("welcome.step", { step: "join" });
      await call("page.close");
    } catch { return refused(); }
    done();
    joinComputer();
  }, { class: first ? "day-choice" : "day-quiet day-pair", "data-moss-welcome": "join" });
  const guideFrame = (step: string, title: string) => {
    if (firstRun) void call("welcome.step", { step });
    const page = frame(host, title, undefined, t);
    const section = host.querySelector("section")!;
    section.classList.add("day-guide");
    section.dataset.mossWelcomeStep = step;
    const scene = el("div", { class: "day-illustration" });
    section.prepend(scene);
    if (joinComputer && step !== "welcome") page.actions.before(pairButton(false));
    sunrise(scene, "MOSS Code", reactionFor(step));
    const heading = section.querySelector("h1")!;
    heading.tabIndex = -1;
    heading.focus();
    return page;
  };
  const skip = async () => {
    try { await call("welcome.skip"); } catch { return refused(); }
    done();
  };
  const skipButton = () => button(t("welcome.skip"), skip, { "data-moss-welcome": "skip" });
  const stepNote = (n: number) => el("p", { class: "moss-page__step", "data-moss-step": String(n) }, t("welcome.step", { n, total: 3 }));

  // Step 1: a provider, each with its own way in (its terms first, then a key or a sign-in).
  const providersStep = async (): Promise<void> => {
    const page = guideFrame("providers", t("guide.provider"));
    page.body.append(stepNote(1), el("p", {}, t("welcome.intro")));
    const list = el("div", { class: "moss-page__list" }, el("p", {}, t("welcome.loading")));
    // The default model's provider signed out (a key removed, a sign-in that lapsed): said once, plainly, before the list.
    const signedOut = el("p", { class: "moss-page__note", role: "status", "data-moss-signed-out": "" });
    signedOut.hidden = true;
    page.body.append(signedOut, list);
    void (call("welcome.setup") as Promise<SetupView>).then((s) => {
      if (s.signedOutAs === undefined) return;
      signedOut.textContent = s.localNotHere !== undefined && s.signedOut?.startsWith("local/") === true ? s.localNotHere : t(s.signedOutWhy === "not-running" ? "welcome.not-running" : "welcome.signed-out", { model: s.signedOutAs.model, provider: s.signedOutAs.provider });
      signedOut.hidden = false;
      signedOut.after(button(s.signedOutWhy ? t("guide.check") : t("guide.repair"), () => {
        const id = s.signedOut?.split("/")[0];
        const provider = all.find(p => id && p.providers?.includes(id));
        if (!provider || s.signedOutWhy) return draw();
        repair = provider.name;
        opened.add(provider.id);
        show();
      }));
    }, () => undefined);
    let all: ProviderView[] = [];
    // The engine's setup state, read with the rows: it asks the local servers (on demand), so one that answers is added.
    let setup: SetupView | undefined;
    // A sign-in that has only been started (`refreshing`) is not one the person has.
    const isAdded = (p: ProviderView): boolean => p.auth.some((a) => a.state === "signed-in") || (p.providers ?? []).some((id) => setup?.providers.includes(id) === true);
    const localEmpty = (p: ProviderView): boolean => (p.providers ?? []).some((id) => setup?.local?.[id] === 0);
    // Each provider is a closed row that opens to its terms and its ways in when clicked (the one shown alone is open).
    const opened = new Set<string>();
    /** The providers whose terms were accepted here: a row drawn again stays accepted. */
    const agreed = new Set<string>();
    let repair: string | undefined;
    let picker: Root | undefined;
    const replaceList = (message: string, retry = false) => {
      if (!host.contains(list)) return;
      // Rows that can't be read again stay as they are shown, with what is being typed into one.
      if (retry && picker !== undefined) { page.status.textContent = message; return; }
      unmountCreator(host);
      picker = undefined;
      list.replaceChildren(el("p", {}, message));
      if (retry) list.append(button(t("guide.retry"), () => draw(), { "data-moss-welcome": "read-again" }));
    };
    /** Draws a provider's row anew: what is typed into its key fields stays, and so does the place of the keyboard. */
    const redrawRow = (node: HTMLLIElement, row: HTMLElement): void => {
      const typed = [...node.querySelectorAll<HTMLInputElement>("[data-moss-key]")].filter((f) => f.value !== "").map((f) => [f.dataset.mossKey, f.value] as const);
      const at = node.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
      const focused = at?.dataset.mossOpen !== undefined ? "[data-moss-open]" : at?.dataset.mossKey !== undefined ? `[data-moss-key="${at.dataset.mossKey}"]` : at?.dataset.mossTerms !== undefined ? "[data-moss-terms]" : undefined;
      const caret = at instanceof HTMLInputElement && at.type === "password" ? [at.selectionStart, at.selectionEnd] as const : undefined;
      node.replaceChildren(row);
      for (const [key, value] of typed) {
        const field = node.querySelector<HTMLInputElement>(`[data-moss-key="${key}"]`);
        if (field !== null) field.value = value;
      }
      if (focused === undefined) return;
      const now = node.querySelector<HTMLElement>(focused);
      now?.focus();
      if (caret !== undefined && now instanceof HTMLInputElement) now.setSelectionRange(caret[0], caret[1]);
    };
    const show = () => {
      if (!host.contains(list)) return;
      if (!picker) {
        list.replaceChildren();
        picker = createRoot(list);
        creators.set(host, picker);
      }
      flushSync(() => picker!.render(createElement(ProviderChoices<ProviderView>, {
        rows: all, added: isAdded, repair,
        renderRow: (row, alone) => createElement("li", {
          key: row.id, ref: (node: HTMLLIElement | null) => { if (node) redrawRow(node, provider(row, alone)); },
        }),
      })));
    };
    const next = button(t("welcome.next"), () => modelStep(), { class: "moss-page__primary", "data-moss-welcome": "next" });
    next.disabled = true;
    const skipping = skipButton();
    page.actions.append(button(t("guide.back"), () => welcomeStep(), { "data-moss-welcome": "back" }), skipping, next);
    // The newest read wins: an older one (started before a sign-in finished elsewhere) that answers late draws nothing.
    let newestDraw = 0;
    let again: ReturnType<typeof setTimeout> | undefined;
    const draw = async (attempt = 0): Promise<void> => {
      const mine = ++newestDraw;
      if (again !== undefined) { clearTimeout(again); again = undefined; }
      let providers: ProviderView[];
      let state: SetupView | undefined;
      let lost = undefined as string | undefined;
      try {
        [providers, state] = await Promise.all([
          call("welcome.providers").then((r) => {
            // Main's marked result: no answer in time, or the connection dropped (an engine's refusal is thrown instead).
            if ((r as { lost?: unknown }).lost === true) { lost = String((r as { error?: unknown }).error ?? ""); return [] as ProviderView[]; }
            return (r as { providers: ProviderView[] }).providers;
          }),
          (call("welcome.setup") as Promise<SetupView>).catch(() => undefined),
        ]);
      } catch (err) {
        if (mine === newestDraw) replaceList(t("welcome.failed", { error: message(err) }), true);
        return;
      }
      if (mine !== newestDraw) return;
      if (lost !== undefined) {
        // Asked again after each pause while this page is here; a newer draw starts afresh. After the last try the text stays.
        if (attempt < rereadWaits.length) {
          again = setTimeout(() => { again = undefined; if (mine === newestDraw && list.isConnected) void draw(attempt + 1); }, rereadWaits[attempt]);
        } else replaceList(t("welcome.failed", { error: lost }), true);
        return;
      }
      setup = state;
      if (providers.length === 0) {
        // An engine still opening its plugins lists none for a moment: asked again, slower each time, while the page is here.
        replaceList(t("welcome.none"));
        again = setTimeout(() => { again = undefined; if (mine === newestDraw && list.isConnected) void draw(attempt + 1); }, rereadWaits[Math.min(attempt, rereadWaits.length - 1)]);
        return;
      }
      const ready = providers.filter(isAdded).length;
      page.status.textContent = ready > 1 && setup?.default ? t("welcome.model-picked", { model: setup.default.model })
        : ready > 0 ? t("welcome.ready", { count: ready })
        : setup?.localModel !== undefined ? t("welcome.without-one", { model: setup.localModel.name }) : t("welcome.need-provider");
      skipping.textContent = t(ready === 0 && setup?.localModel !== undefined ? "welcome.start-without" : "welcome.skip");
      next.disabled = ready === 0;
      all = providers;
      show();
    };
    // The ways in, as one small line under a provider's name: "Sign in", "API key", both, or "No key needed" for a server on this computer.
    const how = (p: ProviderView): string => {
      if (p.auth.length === 0) return p.local !== undefined ? t("welcome.how-none") : "";
      const ways = [p.auth.some((a) => a.method === "core") ? t("welcome.how-account") : undefined, p.auth.some((a) => a.method !== "api-key" && a.method !== "core") ? t("welcome.how-sign-in") : undefined, p.auth.some((a) => a.method === "api-key") ? t("welcome.how-api-key") : undefined];
      return ways.filter((w) => w !== undefined).join(" · ");
    };
    const provider = (p: ProviderView, alone: boolean): HTMLElement => {
      const isReady = isAdded(p);
      const open = alone || opened.has(p.id);
      const head = el("button", { type: "button", class: "moss-page__item-head", "aria-expanded": String(open), "data-moss-open": p.id }, el("span", {}, p.name, el("span", { class: "moss-page__how", "data-moss-how": p.id }, how(p))), isReady ? el("span", { class: "moss-page__ok" }, t("welcome.added")) : null);
      head.addEventListener("click", () => {
        if (opened.has(p.id)) opened.delete(p.id);
        else opened.add(p.id);
        show();
      });
      const row = el("article", { class: `moss-page__item moss-page__item--row${open ? " is-open" : ""}`, "data-moss-provider": p.id }, head);
      if (localEmpty(p)) row.append(el("p", { class: "moss-page__note", "data-moss-local-empty": p.id }, t("welcome.local-empty", { provider: p.name })));
      if (p.local !== undefined && !p.local.running && !isAdded(p)) {
        row.append(el("p", { class: "moss-page__note", "data-moss-local-stopped": p.id }, t("welcome.local-stopped", { provider: p.name }), " ", button(t("welcome.check-again"), () => void draw(), { class: "moss-page__link", "data-moss-welcome": "check-again" })));
      }
      if (!open) return row;
      const box = el("div", { class: "moss-page__item-body" });
      row.append(box);
      if (p.id === "moss/model-anthropic") box.append(el("p", { class: "moss-page__note" }, t("welcome.no-claude")));
      // The terms come first (§5.7): each sign-in waits until they are accepted.
      let accepted = p.terms === undefined || agreed.has(p.id);
      const signIns: HTMLElement[] = [];
      if (p.terms !== undefined) {
        const tick = el("input", { type: "checkbox", id: `terms-${p.id}`, "data-moss-terms": p.id });
        tick.checked = accepted;
        tick.addEventListener("change", () => {
          accepted = tick.checked;
          if (accepted) agreed.add(p.id);
          else agreed.delete(p.id);
          for (const s of signIns) s.toggleAttribute("data-disabled", !accepted);
          for (const c of box.querySelectorAll<HTMLButtonElement | HTMLInputElement>("[data-needs-terms]")) c.disabled = !accepted;
        });
        const terms = "url" in p.terms
          ? button(t("welcome.terms", { provider: p.name }), () => call("welcome.openTerms", { id: p.id }).then(() => undefined, (err) => void (page.status.textContent = t("welcome.failed", { error: message(err) }))), { class: "moss-page__link" })
          : el("blockquote", { class: "moss-page__terms" }, p.terms.text);
        box.append(terms, el("label", { class: "moss-page__check", for: `terms-${p.id}` }, tick, t("welcome.terms-accept", { provider: p.name })));
      }
      for (const a of p.auth) {
        const row = el("div", { class: "moss-page__auth", "data-moss-auth": `${p.id}#${a.index}` });
        signIns.push(row);
        if (a.method === "core" && a.state !== "signed-in") {
          // Reached with the person's MOSS account: where the messages go first, then the one press. It goes on by itself once they have signed in.
          if (a.help !== undefined) row.append(el("p", { class: "moss-page__note" }, a.help));
          const use = (label: string, account?: "discord" | "google") => {
            const go = button(label, async () => {
              try {
                const r = (await call("welcome.signIn", { id: p.id, index: a.index, ...(account !== undefined ? { account } : {}) })) as { state: string; opened: boolean };
                await draw();
                if (r.opened) page.status.textContent = t("welcome.waiting");
              } catch (err) {
                page.status.textContent = t("welcome.failed", { error: message(err) });
              }
            }, { "data-needs-terms": "", "data-moss-account-use": account ?? "on" });
            go.disabled = !accepted;
            return go;
          };
          row.append(...(a.account !== undefined ? [use(t("welcome.use-provider", { provider: p.name }))] : [use(t("welcome.account-discord"), "discord"), use(t("welcome.account-google"), "google")]));
          if (a.state === "refreshing") row.append(el("p", { class: "moss-page__note", role: "status" }, t("welcome.waiting")));
          else if (a.reason !== undefined) row.append(el("p", { class: "moss-page__note", role: "status" }, a.reason));
        } else if (a.state === "signed-in") {
          row.append(el("p", { class: "moss-page__ok" }, `${t("welcome.signed-in")}${a.account !== undefined ? ` (${a.account})` : ""}`));
        } else if (a.method === "api-key") {
          const field = el("input", { type: "password", autocomplete: "off", spellcheck: "false", "aria-label": t("welcome.key-label", { provider: p.name }), placeholder: t("welcome.paste-key"), "data-needs-terms": "", "data-moss-key": `${p.id}#${a.index}` });
          field.disabled = !accepted;
          const save = button(t("welcome.save-key"), async () => {
            const key = field.value;
            if (key.trim() === "") return;
            try {
              await call("welcome.signIn", { id: p.id, index: a.index, key });
              field.value = "";
              await draw();
              page.status.textContent = t("welcome.key-saved");
            } catch (err) {
              field.value = "";
              page.status.textContent = t("welcome.failed", { error: message(err) });
            }
          }, { "data-needs-terms": "", "data-moss-save": `${p.id}#${a.index}` });
          save.disabled = !accepted;
          if (a.help !== undefined) row.append(el("p", { class: "moss-page__note" }, a.help));
          if (a.saved !== undefined) {
            const use = button(t("welcome.use-saved-key"), async () => {
              try {
                await call("welcome.signIn", { id: p.id, index: a.saved });
                await draw();
                page.status.textContent = t("welcome.key-saved");
              } catch (err) {
                page.status.textContent = t("welcome.failed", { error: message(err) });
              }
            }, { "data-needs-terms": "", "data-moss-use-saved": `${p.id}#${a.saved}` });
            use.disabled = !accepted;
            row.append(use);
          }
          row.append(el("label", { class: "moss-page__field" }, t("welcome.key-label", { provider: p.name }), field), save);
        } else {
          const go = button(t("welcome.sign-in"), async () => {
            try {
              await call("welcome.signIn", { id: p.id, index: a.index });
              // The row says what is going on: the page is open in the browser, or the sign-in ended without one.
              await draw();
            } catch (err) {
              page.status.textContent = t("welcome.failed", { error: message(err) });
            }
          }, { "data-needs-terms": "", "data-moss-signin": `${p.id}#${a.index}` });
          go.disabled = !accepted;
          row.append(go);
          // Pressed again while it waits, the button opens the same page once more.
          const says = a.state === "refreshing" ? t("welcome.waiting") : a.state === "failed" ? t("welcome.not-finished") : undefined;
          if (says !== undefined) row.append(el("p", { class: "moss-page__note", role: "status", "data-moss-signin-state": a.state }, says));
        }
        // Where this key came from, and which computer renews the sign-in (key sync): quiet lines under the row.
        if (a.from !== undefined) row.append(el("p", { class: "moss-page__note", "data-moss-key-from": `${p.id}#${a.index}` }, t("welcome.added-on", { computer: a.from.computer, when: relativeTime(a.from.at, Date.now(), windowLanguage()) })));
        const renews = renewsKind(a.renewsOn);
        if (renews === "other") row.append(el("p", { class: "moss-page__note", "data-moss-key-renews": `${p.id}#${a.index}` }, t("welcome.renews-on", { computer: a.renewsOn!.computer })));
        if (renews === "off") {
          // "Renews on <Computer>, which is off. Renew here instead, or sign in here.": this computer takes the renewing over
          // (`signins.renewHere`, by the sign-in's record id), or the row's own sign-in action (the Sign in button's call).
          // An engine that doesn't name the record offers the sign-in alone.
          const record = a.renewsOn!.id;
          const here = button(t(record !== undefined ? "welcome.sign-in-here-inline" : "welcome.sign-in-here"), async () => {
            try {
              await call("welcome.signIn", { id: p.id, index: a.index });
              await draw();
            } catch (err) {
              page.status.textContent = t("welcome.failed", { error: message(err) });
            }
          }, { "data-moss-sign-in-here": `${p.id}#${a.index}` });
          if (record !== undefined) {
            const renew = button(t("welcome.renew-here"), async () => {
              try {
                const r = (await call("welcome.renewHere", { signIn: record })) as { state: string };
                // The rows read again first (the line changes), then what came of it.
                await draw();
                page.status.textContent = t(r.state === "renewed" ? "welcome.renewed-here" : r.state === "sign-in" ? "welcome.renew-ended" : "welcome.renew-failed");
              } catch (err) {
                page.status.textContent = t("welcome.failed", { error: message(err) });
              }
            }, { "data-moss-renew-here": `${p.id}#${a.index}` });
            row.append(el("p", { class: "moss-page__note", "data-moss-key-renews": `${p.id}#${a.index}` }, t("welcome.renews-off-here", { computer: a.renewsOn!.computer }), renew, t("welcome.renew-or"), here, t("welcome.renew-end")));
          } else row.append(el("p", { class: "moss-page__note", "data-moss-key-renews": `${p.id}#${a.index}` }, t("welcome.renews-off", { computer: a.renewsOn!.computer }), here));
        }
        box.append(row);
      }
      return row;
    };
    // A key's origin or a sign-in changed (key sync): the rows read again; what is being typed stays (`redrawRow`).
    const keysChanged = () => {
      if (!list.isConnected) { host.removeEventListener("moss-keys-changed", keysChanged); return; }
      void draw();
    };
    host.addEventListener("moss-keys-changed", keysChanged);
    await draw();
  };

  // Step 2: the default model: shown already chosen (one provider added), with the picker one click away; a picker
  // when several were added and none is chosen.
  const modelStep = async (): Promise<void> => {
    const page = guideFrame("model", t("welcome.model-title"));
    page.body.append(stepNote(2), el("p", {}, t("welcome.model-intro")));
    let setup: SetupView;
    let models: PickView[];
    try {
      [setup, models] = await Promise.all([call("welcome.setup") as Promise<SetupView>, call("welcome.models").then((r) => (r as { models: PickView[] }).models)]);
    } catch (err) {
      page.body.append(el("p", {}, t("welcome.failed", { error: message(err) })));
      page.actions.append(button(t("welcome.back"), () => providersStep(), { "data-moss-welcome": "back" }), skipButton());
      return;
    }
    const named = (id: string) => models.find((m) => m.id === id);
    const current = named(setup.default?.model ?? "")?.id;
    if (current && setup.providers.length > 1) page.status.textContent = t("welcome.model-picked", { model: current });
    const only = setup.providers.length === 1 ? setup.providers[0] : undefined;
    const recommended = only ? setup.recommended?.[only]?.model : undefined;
    let chosen = current ?? named(recommended ?? "")?.id ?? "";
    let picked: string | undefined;
    const next = button(t("welcome.next"), async () => {
      if (!chosen) return;
      try {
        const saved = chosen !== current ? await call("welcome.setDefault", { model: chosen }) as SetupView : setup;
        await shardStep(chosen, picked ?? saved.default?.effort);
      } catch { page.status.textContent = t("guide.saveFailed"); }
    }, { class: "moss-page__primary", "data-moss-welcome": "next" });
    next.disabled = !chosen;
    if (!models.length) page.body.append(el("p", { class: "moss-page__note" }, t("welcome.model-none")));
    else if (host.contains(page.body)) {
      const field = el("div");
      const local = el("p", { class: "moss-page__note", "data-moss-local-tools": "" }, t("welcome.local-tools"));
      page.body.append(field, local);
      const refresh = () => { local.hidden = setup.local?.[named(chosen)?.provider ?? ""] === undefined; };
      refresh();
      const root = createRoot(field);
      creators.set(host, root);
      flushSync(() => root.render(createElement(ModelChoice, {
        models: models.map(m => ({ ...m, title: m.name, provider: m.providerName })),
        initial: chosen, initialEffort: current ? setup.default?.effort : undefined, scope: "First session",
        onPick: (model, effort) => { chosen = model; picked = effort; next.disabled = false; refresh(); },
      })));
    }
    page.actions.append(button(t("welcome.back"), () => providersStep(), { "data-moss-welcome": "back" }), skipButton(), next);
  };

  // Step 3 saves the personal shard. The shell opens Home directly.
  const shardStep = async (model: string, effort?: string): Promise<void> => {
    const page = guideFrame("shard", t("guide.shard"));
    const scene = host.querySelector<HTMLImageElement>(".day-hero img")!;
    const container = el("div", { class: "day-creator" });
    page.body.append(stepNote(3), container);
    const back = modelStep;
    page.actions.append(button(t("welcome.back"), back, { "data-moss-welcome": "back" }), skipButton());
    const read = async () => {
      const value = readShard(await call("welcome.shard"));
      if (!host.contains(container)) return;
      const root = createRoot(container);
      creators.set(host, root);
      flushSync(() => root.render(createElement(ShardCreator, {
        value, saveLabel: t("guide.use"), onCancel: back,
        guide: {
          preview: (design, mood) => previewShard(scene, design, mood),
          actions: submit => createPortal(submit, page.actions),
        },
        onSave: async (design: ShardDesign) => {
          await call("welcome.shard", { value: JSON.stringify(design) });
          if (!host.contains(container)) return;
          await call("welcome.done", { model, effort });
          done();
        },
      })));
    };
    const load = async () => {
      try { page.status.replaceChildren(); await read(); }
      catch { page.status.replaceChildren(t("guide.failed"), button(t("guide.retry"), load)); }
    };
    await load();
  };

  const welcomeStep = () => {
    const page = guideFrame("welcome", t("guide.welcome"));
    page.body.append(el("p", {}, t("guide.intro")));
    if (joinComputer) page.body.append(pairButton(true));
    page.actions.append(skipButton(), button(t("guide.new"), providersStep, { class: "moss-page__primary", "data-moss-welcome": "begin" }));
  };

  if (firstRun) {
    const state = await call("welcome.setup").catch(() => undefined) as SetupView | undefined;
    const resume = await call("welcome.step");
    if (state?.ready && state.default && resume === "shard") return shardStep(state.default.model, state.default.effort);
    if (state?.ready && resume === "model") return modelStep();
    if (resume !== "join" && state && !state.dismissed && !state.ready && !state.signedOutAs) return welcomeStep();
  }
  await providersStep();
}

// -------------------------------------------------------------------------------------------------
// Safe mode's plugin manager
// -------------------------------------------------------------------------------------------------

export async function showPlugins(host: HTMLElement, t: Translate, call: Call, close: () => void): Promise<void> {
  const page = frame(host, t("safe.title"), () => void call("page.close").finally(close), t);
  page.body.append(el("p", {}, t("safe.intro")));
  const list = el("div", { class: "moss-page__list" }, el("p", {}, t("safe.loading")));
  page.body.append(list);
  const draw = async () => {
    let plugins: ManagedPlugin[];
    try {
      plugins = ((await call("plugins.list")) as { plugins: ManagedPlugin[] }).plugins;
    } catch (err) {
      list.replaceChildren(el("p", {}, t("safe.failed", { error: message(err) })));
      return;
    }
    if (plugins.length === 0) {
      list.replaceChildren(el("p", {}, t("safe.none")));
      return;
    }
    list.replaceChildren(...plugins.map((p) => {
      const state = p.state === "found" ? t("safe.state.found") : p.state === "invalid" ? t("safe.state.invalid") : p.enabled ? t("safe.on") : t("safe.off");
      const row = el("article", { class: "moss-page__item", "data-moss-plugin": p.id },
        el("h2", {}, p.name),
        el("p", { class: "moss-page__note" }, `${p.id} · ${state}${p.reason !== undefined ? ` · ${p.reason}` : ""}`));
      const acts = el("div", { class: "moss-page__row" });
      const act = async (name: string) => {
        try {
          await call(name, { id: p.id });
          page.status.textContent = "";
          await draw();
        } catch (err) {
          page.status.textContent = t("safe.failed", { error: message(err) });
        }
      };
      if (p.enabled) acts.append(button(t("safe.turn-off"), () => act("plugins.turnOff"), { "data-moss-turn-off": p.id }));
      if (!p.child) acts.append(button(t("safe.remove"), () => act("plugins.remove"), { "data-moss-remove": p.id }));
      row.append(acts);
      return row;
    }));
  };
  await draw();
}

// -------------------------------------------------------------------------------------------------
// The app's own key dialog (the Plugins page's `ui.secret`): one plugin's one key, entered, replaced or removed here and
// nowhere else. The plugin and the key are main's; the key goes from the field to main's call and is never shown again.
// -------------------------------------------------------------------------------------------------

/** How long the key dialog's acting buttons ignore presses after it is drawn, re-drawn or comes back into view (the
 *  sealed cards' rule): the dialog opens right after a click on the Plugins page, so a double-click's second press, or
 *  a press the page timed, must land on nothing. */
export const KEY_ARM_MS = 500;

/** When the dialog's acting buttons take a press: a real one (`isTrusted`), the dialog in view, and `KEY_ARM_MS` after
 *  the last draw and after it last came into view. "In view" is this document's: it doesn't see another window covering
 *  the dialog (the sealed cards' occlusion checks aren't here; low risk, on the backlog). */
export class PressGuard {
  #drawnAt: number;
  #visibleAt: number;
  #visible = true;
  constructor(private readonly now: () => number = () => Date.now()) {
    this.#drawnAt = now();
    this.#visibleAt = this.#drawnAt;
  }
  /** The dialog was drawn again: every acting button waits again. */
  rearm(): void {
    this.#drawnAt = this.now();
  }
  seen(visible: boolean): void {
    if (visible && !this.#visible) this.#visibleAt = this.now();
    this.#visible = visible;
  }
  takes(e: { isTrusted: boolean }): boolean {
    const t = this.now();
    return e.isTrusted && this.#visible && t - this.#drawnAt >= KEY_ARM_MS && t - this.#visibleAt >= KEY_ARM_MS;
  }
}

function guarded(label: string, guard: PressGuard, run: () => void | Promise<void>, attrs: Record<string, string> = {}): HTMLButtonElement {
  const b = el("button", { type: "button", ...attrs }, label);
  b.addEventListener("click", (e) => {
    if (b.disabled || !guard.takes(e)) return;
    b.disabled = true;
    void Promise.resolve(run()).finally(() => {
      if (b.isConnected) b.disabled = false;
    });
  });
  return b;
}

type KeyView = { session: string; plugin: string; label: string; set: boolean };

export async function showKey(host: HTMLElement, t: Translate, call: Call, close: () => void, now: () => number = () => Date.now()): Promise<void> {
  const closeIt = () => void call("page.close").finally(close);
  const named = (v: KeyView): KeyView => (v.label === "" ? { ...v, label: t("key.api-key") } : v);
  let view: KeyView;
  try {
    view = named((await call("key.view")) as KeyView);
  } catch (err) {
    const page = frame(host, t("key.title-plain"), closeIt, t);
    page.body.append(el("p", {}, t("key.failed", { error: message(err) })));
    return;
  }
  const page = frame(host, t("key.title", { plugin: view.plugin }), closeIt, t);
  const guard = new PressGuard(now);
  const section = host.querySelector("section");
  if (section !== null && typeof IntersectionObserver === "function") {
    new IntersectionObserver((entries) => {
      for (const e of entries) guard.seen(e.isIntersecting && e.intersectionRatio > 0);
    }).observe(section);
  }
  const onVisibility = () => guard.seen(document.visibilityState === "visible");
  document.addEventListener("visibilitychange", onVisibility);
  const state = el("p", { class: "moss-page__note", "data-moss-key-state": view.set ? "set" : "unset" });
  const field = el("input", { type: "password", autocomplete: "off", spellcheck: "false", "aria-label": view.label, placeholder: t("key.paste"), "data-moss-key-field": "" });
  // The removal's second step: its own row above the field, never where Remove was.
  const confirmRow = el("div", { class: "moss-page__row", role: "group", "data-moss-key-confirm": "" });
  confirmRow.hidden = true;
  const act = async (name: "key.save" | "key.remove", params: Record<string, unknown>, done: string) => {
    try {
      draw(named((await call(name, { ...params, session: view.session })) as KeyView));
      page.status.textContent = t(done);
    } catch (err) {
      draw(view);
      page.status.textContent = t("key.failed", { error: message(err) });
    }
  };
  const save = guarded(t("key.save"), guard, async () => {
    const value = field.value;
    field.value = "";
    await act("key.save", { value }, "key.saved");
  }, { class: "moss-page__primary", "data-moss-key-save": "" });
  const remove = guarded(t("key.remove"), guard, () => {
    confirmRow.hidden = false;
    remove.hidden = true;
    save.hidden = true;
    guard.rearm();
    keep.focus();
  }, { "data-moss-key-remove": "" });
  const keep = guarded(t("key.keep"), guard, () => draw(view), { "data-moss-key-keep": "" });
  const really = guarded(t("key.remove"), guard, () => act("key.remove", {}, "key.removed"), { class: "moss-page__danger", "data-moss-key-remove-confirm": "" });
  // Keep comes first in the row; it is where focus goes, so a stray Enter keeps the key.
  confirmRow.append(el("span", {}, t("key.remove-ask")), keep, really);
  function draw(v: KeyView): void {
    view = v;
    state.textContent = v.set ? t("key.is-set", { label: v.label }) : t("key.not-set", { label: v.label });
    state.setAttribute("data-moss-key-state", v.set ? "set" : "unset");
    confirmRow.hidden = true;
    remove.hidden = !v.set;
    save.hidden = false;
    save.textContent = v.set ? t("key.replace") : t("key.save");
    guard.rearm();
    field.focus();
  }
  page.body.append(el("p", {}, t("key.intro", { plugin: view.plugin })), state, confirmRow, el("label", { class: "moss-page__field" }, view.label, field));
  page.actions.append(remove, save);
  draw(view);
}

/** The core's page steps aside for a card waiting in this window, or comes back: kept as it is (its step, what was typed),
 *  only not drawn (root.css: `#moss-page[data-aside]`). */
export function stepAside(host: HTMLElement, aside: boolean): void {
  if (aside) host.dataset.aside = "yes";
  else delete host.dataset.aside;
}
