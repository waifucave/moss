// The core's own pages, drawn in a window's root over whatever fills it (spec §5.8): the welcome setup guide (§3.3)
// and safe mode's plugin manager. Core code only, as the rest of the root: plain DOM, no plugin's, no inline styles
// (the root's CSP), and the daemon only through the main process's checked calls (`mossRoot.call`). A key the user
// pastes goes from its field to that call and nowhere else: never stored here, never shown again, never logged.

import { createElement } from "react";
import { createPortal, flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ShardCreator } from "@waifucave/moss-plugin-sdk/shard-creator";
import { readShard, type ShardDesign } from "@waifucave/moss-plugin-sdk/ui/shards";
import { previewShard, levels, paths, pathHint, reactionFor, sharedStep, sunrise, supportsPath, type Path } from "@waifucave/moss-plugin-sdk/daybreak";
import { relativeTime, renewsKind } from "./key-origin-text";
import { orderProviders, SEARCH_FROM } from "@waifucave/moss-protocol/provider-order";

export type Translate = (key: string, params?: Record<string, string | number>) => string;
export type Call = (name: string, params?: unknown) => Promise<unknown>;

interface ProviderView {
  id: string;
  name: string;
  terms?: { url: string } | { text: string };
  auth: { index: number; method: "api-key" | "oauth-pkce" | "custom"; state: string; account?: string; help?: string; from?: { computer: string; at: number }; renewsOn?: { computer: string; self: boolean; waiting?: "off"; id?: string } }[];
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
  return err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, "") : String(err);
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

/** The setup guide (§3.3, the owner's 2026-11-20 ruling): add a provider, then the default model (already chosen when
 *  one provider was added, a picker when several), then done, which lands on a new code session. Skippable at every
 *  step; the engine keeps what is set up and whether it was skipped, so finishing or skipping here holds for MOSS too. */
/** A model as the guide names it: "Claude Opus 5.5 · medium" when it has an effort. */
function withEffort(name: string, effort: string | undefined): string {
  return effort === undefined || effort === "" ? name : `${name} · ${effort}`;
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
  // Windows only: a step between the model and the end, for a computer whose sandbox for bots' commands isn't set up (or needs setting up again).
  // Counted once, when the guide opens, so the numbers don't move under the person.
  const sandboxState = await (call("welcome.sandbox") as Promise<SandboxView>).catch(() => undefined);
  const sandboxStepOn = sandboxState !== undefined && sandboxState.supported && (sandboxState.kind === "missing" || sandboxState.kind === "needs-update");
  const total = sandboxStepOn ? 4 : 3;
  const guideFrame = (step: string, title: string) => {
    if (firstRun) void call("welcome.step", { step });
    const page = frame(host, title, undefined, t);
    const section = host.querySelector("section")!;
    section.classList.add("day-guide");
    section.dataset.mossWelcomeStep = step;
    const scene = el("div", { class: "day-illustration" });
    section.prepend(scene);
    sunrise(scene, "MOSS Code", reactionFor(step));
    const heading = section.querySelector("h1")!;
    heading.tabIndex = -1;
    heading.focus();
    return page;
  };
  const skip = async () => {
    await call("welcome.skip");
    done();
  };
  const skipButton = () => button(t("welcome.skip"), skip, { "data-moss-welcome": "skip" });
  const stepNote = (n: number) => el("p", { class: "moss-page__step", "data-moss-step": String(n) }, t("welcome.step", { n, total }));

  // Step 1: a provider, each with its own way in (its terms first, then a key or a sign-in).
  const providersStep = async (initialPath?: Path): Promise<void> => {
    const page = guideFrame("providers", t("welcome.title"));
    const providerNote = el("p", { class: "moss-page__note" }, t("welcome.no-claude"));
    page.body.append(stepNote(1), el("p", {}, t("welcome.intro")), providerNote);
    const search = el("input", { type: "search", class: "moss-page__search", autocomplete: "off", spellcheck: "false", "aria-label": t("welcome.search"), placeholder: t("welcome.search"), "data-moss-search": "" });
    search.hidden = true;
    const list = el("div", { class: "moss-page__list" }, el("p", {}, t("welcome.loading")));
    // The default model's provider signed out (a key removed, a sign-in that lapsed): said once, plainly, before the list.
    const signedOut = el("p", { class: "moss-page__note", role: "status", "data-moss-signed-out": "" });
    signedOut.hidden = true;
    page.body.append(signedOut, search, list);
    void (call("welcome.setup") as Promise<SetupView>).then((s) => {
      if (s.signedOutAs === undefined) return;
      signedOut.textContent = t(s.signedOutWhy === "not-running" ? "welcome.not-running" : "welcome.signed-out", { model: s.signedOutAs.model, provider: s.signedOutAs.provider });
      signedOut.hidden = false;
      signedOut.after(button(s.signedOutWhy ? "Check again" : "Repair sign-in", () => {
        const id = s.signedOut?.split("/")[0];
        const provider = all.find(p => id && p.providers?.includes(id));
        if (!provider || s.signedOutWhy) return draw();
        path = undefined;
        for (const b of filters.querySelectorAll("button")) b.setAttribute("aria-pressed", "false");
        details.textContent = "";
        search.value = provider.name;
        opened.add(provider.id);
        show();
      }));
    }, () => undefined);
    let all: ProviderView[] = [];
    // The engine's setup state, read with the rows: it asks the local servers (on demand), so one that answers is added.
    let setup: SetupView | undefined;
    const isAdded = (p: ProviderView): boolean => p.auth.some((a) => a.state === "signed-in" || a.state === "refreshing") || (p.providers ?? []).some((id) => setup?.providers.includes(id) === true);
    const localEmpty = (p: ProviderView): boolean => (p.providers ?? []).some((id) => setup?.local?.[id] === 0);
    // Each provider is a closed row that opens to its terms and its ways in when clicked (the one shown alone is open).
    const opened = new Set<string>();
    let path = initialPath;
    const filters = el("div", { class: "day-paths" });
    const details = el("p", { class: "moss-page__note", role: "status" });
    for (const [id, label, hint] of paths) {
      const filter = button(label, () => {
        path = path === id ? undefined : id;
        for (const b of filters.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === filter && path !== undefined));
        const count = Object.values(setup?.local ?? {}).reduce((a, b) => a + b, 0);
        details.textContent = !path ? "" : path !== "local" ? hint : count ? `${count} local ${count === 1 ? "model" : "models"} found` : "No local model found yet.";
        search.value = "";
        show();
      }, { "aria-pressed": String(initialPath === id) });
      filters.append(filter);
    }
    search.before(filters, details);
    const show = () => {
      const heading = page.body.parentElement?.querySelector("h1");
      if (heading) heading.textContent = path === "key" ? "Use your API key" : path === "sign" ? "Sign in with your provider" : path === "local" ? "Local models" : t("welcome.title");
      providerNote.hidden = !!path && path !== "sign";
      if (path) details.textContent = pathHint(path, setup?.local);
      const shown = orderProviders(all.filter(p => supportsPath(p, path)).map(p => path
        ? { ...p, auth: p.auth.filter(a => supportsPath({ auth: [a] }, path)) } : p), search.value);
      list.replaceChildren(...(shown.length > 0 ? shown.map((p) => provider(p, shown.length === 1)) : [el("p", {}, t("welcome.no-match"))]));
    };
    search.addEventListener("input", show);
    const next = button(t("welcome.next"), () => modelStep(), { class: "moss-page__primary", "data-moss-welcome": "next" });
    next.disabled = true;
    page.actions.append(button("Relay options", () => relayStep("", undefined, undefined), { class: "moss-page__link", "data-moss-welcome": "relay" }), skipButton(), next);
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
        if (mine === newestDraw) list.replaceChildren(el("p", {}, t("welcome.failed", { error: message(err) })));
        return;
      }
      if (mine !== newestDraw) return;
      if (lost !== undefined) {
        // Asked again after each pause while this page is here; a newer draw starts afresh. After the last try the text stays.
        if (attempt < rereadWaits.length) {
          again = setTimeout(() => { again = undefined; if (mine === newestDraw && list.isConnected) void draw(attempt + 1); }, rereadWaits[attempt]);
        } else list.replaceChildren(el("p", {}, t("welcome.failed", { error: lost })));
        return;
      }
      setup = state;
      if (providers.length === 0) {
        list.replaceChildren(el("p", {}, t("welcome.none")));
        return;
      }
      const ready = providers.filter(isAdded).length;
      page.status.textContent = ready > 0 ? t("welcome.ready", { count: ready }) : t("welcome.need-provider");
      next.disabled = ready === 0;
      all = providers;
      search.hidden = providers.length < SEARCH_FROM;
      show();
    };
    // The ways in, as one small line under a provider's name: "Sign in", "API key", both, or "No key needed" for a server with none.
    const how = (p: ProviderView): string => {
      if (p.auth.length === 0) return t("welcome.how-none");
      const ways = [p.auth.some((a) => a.method !== "api-key") ? t("welcome.how-sign-in") : undefined, p.auth.some((a) => a.method === "api-key") ? t("welcome.how-api-key") : undefined];
      return ways.filter((w) => w !== undefined).join(" · ");
    };
    const provider = (p: ProviderView, alone: boolean): HTMLElement => {
      const isReady = isAdded(p);
      const open = alone || opened.has(p.id);
      const head = el("button", { type: "button", class: "moss-page__item-head", "aria-expanded": String(open), "data-moss-open": p.id }, el("span", {}, p.name, el("span", { class: "moss-page__how", "data-moss-how": p.id }, how(p))), isReady ? el("span", { class: "moss-page__ok" }, t("welcome.signed-in")) : null);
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
      // The terms come first (§5.7): each sign-in waits until they are accepted.
      let accepted = p.terms === undefined;
      const signIns: HTMLElement[] = [];
      if (p.terms !== undefined) {
        const tick = el("input", { type: "checkbox", id: `terms-${p.id}`, "data-moss-terms": p.id });
        tick.addEventListener("change", () => {
          accepted = tick.checked;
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
        if (a.state === "signed-in" || a.state === "refreshing") {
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
          row.append(el("label", { class: "moss-page__field" }, t("welcome.key-label", { provider: p.name }), field), save);
        } else {
          const go = button(t("welcome.sign-in"), async () => {
            try {
              const r = (await call("welcome.signIn", { id: p.id, index: a.index })) as { state: string; opened: boolean };
              page.status.textContent = r.opened ? t("welcome.waiting") : "";
              await draw();
            } catch (err) {
              page.status.textContent = t("welcome.failed", { error: message(err) });
            }
          }, { "data-needs-terms": "", "data-moss-signin": `${p.id}#${a.index}` });
          go.disabled = !accepted;
          row.append(go);
        }
        // Where this key came from, and which computer renews the sign-in (key sync): quiet lines under the row.
        if (a.from !== undefined) row.append(el("p", { class: "moss-page__note", "data-moss-key-from": `${p.id}#${a.index}` }, t("welcome.added-on", { computer: a.from.computer, when: relativeTime(a.from.at, Date.now()) })));
        const renews = renewsKind(a.renewsOn);
        if (renews === "other") row.append(el("p", { class: "moss-page__note", "data-moss-key-renews": `${p.id}#${a.index}` }, t("welcome.renews-on", { computer: a.renewsOn!.computer })));
        if (renews === "off") {
          // "Renews on <Computer>, which is off. Renew here instead, or sign in here.": this computer takes the renewing over
          // (`signins.renewHere`, by the sign-in's record id), or the row's own sign-in action (the Sign in button's call).
          // An engine that doesn't name the record offers the sign-in alone.
          const record = a.renewsOn!.id;
          const here = button(t(record !== undefined ? "welcome.sign-in-here-inline" : "welcome.sign-in-here"), async () => {
            try {
              const r = (await call("welcome.signIn", { id: p.id, index: a.index })) as { state: string; opened: boolean };
              page.status.textContent = r.opened ? t("welcome.waiting") : "";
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
    // A key's origin or a sign-in changed (key sync): the rows read again, unless a key is being typed (it would be lost).
    const keysChanged = () => {
      if (!list.isConnected) { host.removeEventListener("moss-keys-changed", keysChanged); return; }
      if ([...host.querySelectorAll<HTMLInputElement>("input")].some((i) => i.type === "password" && i.value !== "")) return;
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
    const select = el("select", { class: "moss-page__select", "aria-label": t("welcome.model-label"), "data-moss-model-picker": "" });
    let group: HTMLOptGroupElement | undefined;
    for (const m of models) {
      if (group?.label !== m.providerName) select.append(group = el("optgroup", { label: m.providerName }));
      group.append(el("option", { value: m.id }, m.name));
    }
    const current = models.find(m => m.id === setup.default?.model)?.id;
    const only = setup.providers.length === 1 ? setup.providers[0] : undefined;
    const first = current ?? (only ? setup.recommended?.[only]?.model : undefined);
    if (first && named(first)) select.value = first;
    else {
      select.prepend(el("option", { value: "", disabled: "" }, "Choose a model"));
      select.value = "";
    }
    const pickerRow = el("label", { class: "moss-page__field" }, t("welcome.model-label"), select);
    const effortSelect = el("select", { class: "moss-page__select", "aria-label": "First session effort", "data-moss-effort": "" });
    const effortRow = el("label", { class: "moss-page__field" }, "First session effort", effortSelect);
    const refreshEffort = () => {
      const row = named(select.value);
      const levels = row?.efforts ?? [];
      effortRow.hidden = levels.length === 0;
      effortSelect.replaceChildren(...levels.map(level => el("option", { value: level }, level)));
      const preferred = (select.value === current ? setup.default?.effort : undefined) ?? row?.defaultEffort;
      if (preferred && levels.includes(preferred)) effortSelect.value = preferred;
      else effortSelect.prepend(el("option", { value: "", selected: "" }, "Default"));
    };
    select.addEventListener("change", refreshEffort);
    refreshEffort();
    const next = button(t("welcome.next"), async () => {
      const chosen = select.value;
      if (chosen === "") return;
      try {
        const effort = chosen !== current ? ((await call("welcome.setDefault", { model: chosen })) as SetupView).default?.effort : setup.default?.effort;
        await afterModel(chosen, named(chosen), effortSelect.value || effort);
      } catch (err) {
        page.status.textContent = t("welcome.failed", { error: message(err) });
      }
    }, { class: "moss-page__primary", "data-moss-welcome": "next" });
    next.disabled = select.value === "";
    select.addEventListener("change", () => { next.disabled = select.value === ""; });
    if (models.length === 0) {
      page.body.append(el("p", { class: "moss-page__note" }, t("welcome.model-none")));
      next.disabled = true;
    } else {
      page.body.append(pickerRow, effortRow);
      const summary = el("p", { class: "moss-page__note" });
      const update = () => {
        const selected = named(select.value);
        summary.hidden = !selected;
        if (!selected) return;
        summary.dataset.mossDefault = selected.id;
        const effort = effortSelect.value || (selected.id === current ? setup.default?.effort : undefined);
        summary.textContent = withEffort(selected.name, effort) + " · " + selected.providerName;
      };
      select.addEventListener("change", update);
      effortSelect.addEventListener("change", update);
      update();
      page.body.append(summary);
    }
    // A model on a local server: one honest line (2026-11-24: its listing says nothing of tool use).
    const localTools = el("p", { class: "moss-page__note", "data-moss-local-tools": "" }, t("welcome.local-tools"));
    const showLocal = () => { const id = select.value; localTools.hidden = setup.local?.[id.slice(0, Math.max(0, id.indexOf("/")))] === undefined; };
    select.addEventListener("change", showLocal);
    showLocal();
    if (models.length > 0) page.body.append(localTools);
    page.actions.append(button(t("welcome.back"), () => providersStep(), { "data-moss-welcome": "back" }), skipButton(), next);
  };

  // Step 3 on Windows: bots' commands run in a protected area that needs setting up, with Windows' own permission prompt. Saying no is allowed.
  const review = async (model: string, m: PickView | undefined, effort: string | undefined) => {
    if (!firstRun) return doneStep(model, m, effort);
    const page = guideFrame("level", "When should I ask?");
    page.body.append(el("p", {}, "Both apps follow this environment’s level."));
    let selected: string | undefined;
    let current: string | undefined;
    const choices = el("div", { class: "moss-page__list" });
    page.body.append(choices);
    const proceed = button("Continue", async () => {
      if (selected && selected !== current) {
        try { await call("welcome.level", { level: selected }); }
        catch { page.status.textContent = "Couldn’t change the level. Try again or keep your current level."; return; }
      }
      await doneStep(model, m, effort);
    }, { class: "moss-page__primary", "data-moss-welcome": "level" });
    proceed.disabled = true;
    page.actions.append(button("Back", modelStep), skipButton(), proceed);
    try {
      current = (await call("welcome.level") as { level: string }).level;
      for (const [value, label, hint] of levels) {
        const choice = button(label, () => {
          selected = value;
          for (const b of choices.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === choice));
        }, { class: "day-choice", "aria-pressed": String(current === value) });
        choice.append(el("small", {}, hint));
        choices.append(choice);
      }
    } catch {
      page.status.replaceChildren("Continue to keep the current level. ", button("Check again", () => review(model, m, effort)));
    } finally { proceed.disabled = false; }
  };
  const afterModel = (model: string, m: PickView | undefined, effort: string | undefined): Promise<void> => (sandboxStepOn ? sandboxStep(model, m, effort) : review(model, m, effort));
  const sandboxStep = async (model: string, m: PickView | undefined, effort: string | undefined): Promise<void> => {
    const page = guideFrame("sandbox", t("welcome.sandbox-title"));
    page.body.append(stepNote(3), el("p", {}, t("welcome.sandbox-intro")), sandboxBox(t, call));
    page.actions.append(button(t("welcome.back"), () => modelStep(), { "data-moss-welcome": "back" }), skipButton(), button(t("welcome.next"), () => review(model, m, effort), { class: "moss-page__primary", "data-moss-welcome": "next" }));
  };

  // The last step: done: the window lands on a new code session.
  const doneStep = async (model: string, m: PickView | undefined, effort: string | undefined): Promise<void> => {
    const page = guideFrame("done", "Make your shard");
    const scene = host.querySelector<HTMLImageElement>(".day-hero img")!;
    const container = el("div", { class: "day-creator" });
    page.body.append(stepNote(total), container);
    const back = () => firstRun ? review(model, m, effort) : sandboxStepOn ? sandboxStep(model, m, effort) : modelStep();
    page.actions.append(button(t("welcome.back"), back, { "data-moss-welcome": "back" }), skipButton());
    const read = async () => {
      const value = readShard(await call("welcome.shard"));
      if (!host.contains(container)) return;
      const root = createRoot(container);
      creators.set(host, root);
      flushSync(() => root.render(createElement(ShardCreator, {
        value, saveLabel: "Use this", onCancel: back,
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
      catch { page.status.replaceChildren("Couldn’t load your shard. ", button("Try again", load)); }
    };
    await load();
  };

  // The relay page (spec §8.3), reached from the done step: what a relay is for, n0's public relays on by default, the person's
  // own server, or none. A relay plugin the links don't take yet is not listed (the owner, 2026-12-16: no "coming later" lines).
  const relayStep = async (model: string, m: PickView | undefined, effort: string | undefined): Promise<void> => {
    const page = guideFrame("relay", t("welcome.relay-title"));
    let saved: { mode: string; url?: string; plugins?: { id: string; name: string; why?: string }[] } | undefined;
    let mode = "n0";
    const plugins = el("div", {});
    const url = el("input", { type: "url", placeholder: "https://relay.example.com", "aria-label": t("welcome.relay-custom-label"), "data-moss-relay-url": "" });
    url.hidden = true;
    const save = button(t("welcome.relay-save"), async () => {
      try {
        const r = (await call("welcome.setRelay", { mode, ...(mode === "custom" ? { url: url.value.trim() } : {}) })) as { mode: string; url?: string };
        saved = r;
        url.value = r.url ?? "";
        page.status.textContent = t("welcome.relay-saved");
      } catch (err) {
        page.status.textContent = t("welcome.failed", { error: message(err) });
      }
      refresh();
    }, { class: "moss-page__primary", "data-moss-welcome": "relay-save" });
    const refresh = (): void => {
      url.hidden = mode !== "custom";
      save.disabled = saved === undefined || (saved.mode === mode && (mode !== "custom" || (saved.url ?? "") === url.value.trim())) || (mode === "custom" && url.value.trim() === "");
    };
    const choice = (value: string, title: string, detail: string, off = false): HTMLElement => {
      const input = el("input", { type: "radio", name: "relay", value });
      input.disabled = off;
      input.checked = !off && mode === value;
      input.addEventListener("click", () => { mode = value; page.status.textContent = ""; refresh(); });
      return el("label", { class: "moss-page__field", "data-moss-relay": value }, input, el("strong", {}, ` ${title} `), el("span", {}, detail));
    };
    page.body.append(
      el("p", {}, t("welcome.relay-intro")),
      el("p", { class: "moss-page__note" }, t("welcome.relay-privacy")),
      choice("n0", t("welcome.relay-n0"), t("welcome.relay-n0-detail")),
      choice("custom", t("welcome.relay-custom"), t("welcome.relay-custom-detail")),
      url,
      plugins,
      choice("off", t("welcome.relay-off"), t("welcome.relay-off-detail")),
    );
    url.addEventListener("input", () => { page.status.textContent = ""; refresh(); });
    page.actions.append(button(t("welcome.back"), () => model ? doneStep(model, m, effort) : providersStep(), { "data-moss-welcome": "back" }), skipButton(), save);
    save.disabled = true;
    try {
      saved = (await call("welcome.relay")) as NonNullable<typeof saved>;
      mode = saved.mode;
      url.value = saved.url ?? "";
      for (const input of host.querySelectorAll<HTMLInputElement>("input[name=relay]")) input.checked = !input.disabled && input.value === mode;
    } catch (err) {
      page.status.textContent = t("welcome.failed", { error: message(err) });
    }
    refresh();
  };

  if (firstRun) {
    const state = await call("welcome.setup").catch(() => undefined) as SetupView | undefined;
    if (state?.shared) {
      const page = guideFrame("inherit", "Welcome to MOSS Code");
      const level = await call("welcome.level").catch(() => undefined) as { level: string } | undefined;
      const label = levels.find(([value]) => value === level?.level)?.[1] ?? level?.level;
      page.body.append(el("p", {}, "MOSS shares its sign-ins, default model, approval level and paired devices here."),
        el("p", {}, [state.default?.model, label, state.paired === undefined ? undefined : `Paired devices · ${state.paired}`].filter(Boolean).join(" · ")));
      page.actions.append(skipButton(), button("Meet your shard", async () => {
        try {
          const fresh = await call("welcome.setup") as SetupView;
          const { models } = await call("welcome.models") as { models: PickView[] };
          const model = models.find(m => m.id === fresh.default?.model);
          const next = sharedStep(fresh, !!model, !!level);
          if (next === "providers") return providersStep();
          if (next === "model" || !model) return modelStep();
          if (sandboxStepOn) return sandboxStep(model.id, model, fresh.default?.effort);
          return next === "level" ? review(model.id, model, fresh.default?.effort) : doneStep(model.id, model, fresh.default?.effort);
        } catch { page.status.textContent = "Couldn’t check your setup. Try again."; }
      }, { class: "moss-page__primary" }));
      return;
    }
    const resume = await call("welcome.step");
    if (resume === "join" && state?.ready && state.default) {
      return afterModel(state.default.model, undefined, state.default.effort);
    }
    if (state?.ready && state.default && (resume === "level" || resume === "done" || resume === "model" || resume === "sandbox")) {
      const { model, effort } = state.default;
      if (resume === "model") return modelStep();
      if (resume === "sandbox" && sandboxStepOn) return sandboxStep(model, undefined, effort);
      return resume === "done" ? doneStep(model, undefined, effort) : review(model, undefined, effort);
    }
    if (resume !== "join" && state && !state.dismissed && state.providers?.length === 0 && !state.signedOutAs) {
      const welcome = () => {
        const page = guideFrame("welcome", "I’m your first shard.");
        page.body.append(el("p", {}, "Let’s choose a model and find your first project."));
        if (joinComputer) page.body.append(button("Join another environment", async () => {
          await call("welcome.step", { step: "join" });
          await call("page.close");
          done();
          joinComputer();
        }, { class: "day-choice", "data-moss-welcome": "join" }));
        const chooseSource = () => {
          const source = guideFrame("source", "What powers replies?");
          source.body.append(el("p", {}, "Use a provider you already have. No MOSS account needed."));
          for (const [id, label] of paths) {
            const choice = button(label, () => providersStep(id), { class: "day-choice" });
            choice.append(el("small", {}, pathHint(id, state.local)));
            source.body.append(choice);
          }
          source.actions.append(button("Back", welcome), skipButton(), button("All providers", () => providersStep(), { "data-moss-welcome": "all" }));
        };
        page.actions.append(skipButton(), button("Get started", chooseSource, { class: "moss-page__primary", "data-moss-welcome": "begin" }));
      };
      welcome();
      return;
    }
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
