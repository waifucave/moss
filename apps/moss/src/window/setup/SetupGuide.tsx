// Daybreak extends the engine-backed setup guide. Only the current step is local to this app.
// Provider terms, credentials, the default model, devices and approvals use the same calls as Settings.
import { useEffect, useMemo, useRef, useState } from "react";
import { orderProviders, SEARCH_FROM } from "@waifucave/moss-protocol/provider-order";
import { levels, paths, pathHint, reactionFor, sharedStep, sunrise, supportsPath, type Path } from "@waifucave/moss-plugin-sdk/daybreak";
import { FacePicker } from "../bots/BotPanel";
import { bridge } from "../bridge";
import { PairDevice, SignInRow } from "../settings/SettingsPage";
import { SandboxPanel } from "./SandboxPanel";
import type { BotFace, PairingRow, ModelRow, ProviderRow, RelayRow, SetupRow } from "../../shared/view";

export type SetupStep = "devices" | "source" | "join" | "inherit" | "welcome" | "level" | "face" | "providers" | "model" | "sandbox" | "done" | "relay";

/** A model as the guide names it: "Claude Opus 5.5 · medium" when it has an effort. */
function withEffort(name: string, effort: string | undefined): string {
  return effort === undefined || effort === "" ? name : `${name} · ${effort}`;
}

/** A model named as the model step names it: "Claude Opus 5.5 · medium · Anthropic". */
function named(name: string, effort: string | undefined, provider: string | undefined): string {
  const m = withEffort(name, effort);
  return provider === undefined || provider === "" ? m : `${m} · ${provider}`;
}

function providerOf(tag: string | undefined): string | undefined {
  return tag === undefined || !tag.includes("/") ? undefined : tag.slice(0, tag.indexOf("/"));
}

/** The guide's words (MOSS ships English; its other text is written in place the same way). */
const WORDS = {
  step: (n: number, of: number) => `Step ${n} of ${of}`,
  sandboxTitle: "Let bots run commands",
  sandboxIntro: "A bot can run commands on this environment. MOSS keeps them inside a protected area, which Windows needs your permission to set up.",
  skip: "Skip for now",
  next: "Next",
  back: "Back",
  welcome: "Choose a provider",
  intro: "MOSS needs a model to talk to. Add a provider: sign in to a subscription you have, or paste an API key.",
  noClaude: "Claude subscriptions can't be used here; an Anthropic Console sign-in (billed to your API account) can.",
  search: "Search providers",
  loading: "Looking for model providers…",
  none: "No model provider is installed. Add a model plugin from Plugins, then come back here.",
  noMatch: "No provider matches that.",
  added: "Added",
  terms: (name: string) => `Read ${name}'s terms`,
  accept: (name: string) => `I accept ${name}'s terms`,
  needOne: "Add one provider to go on.",
  localEmpty: (name: string) => `${name} is running but has no model yet: pull one, then come back.`,
  localStopped: (name: string) => `${name} isn't running: start it, then check again.`,
  checkAgain: "Check again",
  ready: (n: number) => (n === 1 ? "1 provider is added." : `${n} providers are added.`),
  modelTitle: "Your default model",
  modelIntro: "Your bots use this model unless you pick another for one of them in its settings.",
  chosen: "MOSS will use",
  change: "Change",
  pick: "You added more than one provider: pick the model MOSS uses by default.",
  noModels: "None of your providers has a model MOSS can use yet. Go back and add another provider.",
  modelLabel: "Default model",
  doneTitle: "You're set up",
  doneIntro: (model: string, effort: string | undefined, provider: string | undefined) =>
    `MOSS will answer with ${model}${effort === undefined || effort === "" ? "" : ` (${effort} effort)`}${provider === undefined || provider === "" ? "" : ` through ${provider}`}. You can change this, or add providers, in Settings at any time.`,
  methodSignIn: "Sign in",
  methodKey: "API key",
  methodNone: "No key needed",
  talk: (bot: string) => `Talk to ${bot}`,
  failed: "That didn't work. Try again.",
  signedOut: (model: string, provider: string) => `Your default model, ${model}, needs you signed in to ${provider}.`,
  notRunning: (model: string, provider: string) => `Your default model, ${model}, is on ${provider}, which isn't running: start it.`,
  localTools: "A local model may not be able to use tools; if a bot can't act, pick another.",
  signIn: "Sign in",
  devices: "Connect your other devices",
  relayTitle: "Connecting your devices",
  relayIntro: "Your environments and phone connect to each other directly. When two of them can't (behind strict routers, on a mobile network), a relay carries their traffic between them.",
  relayPrivacy: "Everything stays end-to-end encrypted, so a relay never sees what your devices say. It does see which of your devices are online and how much they send.",
  relayN0: "n0's public relays",
  relayN0Detail: "On by default. Run by n0, free to use.",
  relayCustom: "A server of your own",
  relayCustomDetail: "Your own relay server's address.",
  relayCustomLabel: "Relay server's address",
  relayOff: "No relay",
  relayOffDetail: "Devices that can't reach each other directly won't connect at all. A small share of pairs are like that.",
  relaySave: "Save",
  relaySaved: "Saved.",
  relayLabel: "How your devices connect",
};

/** One plain line when the default model's provider is signed out (a key removed, a sign-in that lapsed), in the model's and
 *  the provider's own names (any provider: the catalog's row for the tag, else the tag's parts). With `onSignIn`, a button that
 *  takes the person to where they sign in (the guide's provider step). */
export function SignedOutLine(props: { tag: string; notRunning?: boolean; onSignIn?: () => void }) {
  const [names, setNames] = useState<{ model: string; provider: string } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void bridge().models().then((rows) => {
      const row = "waiting" in rows ? undefined : rows.find((m) => m.id === props.tag);
      if (live) setNames({ model: row?.title ?? props.tag, provider: row?.provider ?? providerOf(props.tag) ?? props.tag });
    }, () => live && setNames({ model: props.tag, provider: providerOf(props.tag) ?? props.tag }));
    return () => { live = false; };
  }, [props.tag]);
  if (names === undefined) return null;
  return (
    <p className="setup__signed-out" role="status" data-setup-signed-out={props.tag}>
      {props.notRunning === true ? WORDS.notRunning(names.model, names.provider) : WORDS.signedOut(names.model, names.provider)}
      {props.onSignIn !== undefined && props.notRunning !== true ? <> <button type="button" className="text-button" onClick={props.onSignIn} data-setup="sign-in">{WORDS.signIn}</button></> : null}
    </p>
  );
}

/** How long the provider list waits before it is asked again, after `tries` asks that came back unserved: 1, 2, 4 s, then every
 *  5 s for as long as the guide is open (an engine on a slow computer can take a minute to serve its plugins). */
export const reaskDelayMs = (tries: number): number => Math.min(1000 * 2 ** tries, 5000);

export function SetupGuide(props: { botId?: string; pairing?: PairingRow; onStep?(step: SetupStep): void; firstRun?: boolean; setup: SetupRow | undefined; botName: string; initialStep?: SetupStep; onClose: () => void; onDone: (bot?: string) => void; /** A test's own schedule of the provider list's re-asks. */ reaskMs?: (tries: number) => number }) {
  const [step, setStep] = useState<SetupStep>(props.initialStep ?? "providers");
  const [source, setSource] = useState<Path>();
  const [model, setModel] = useState<{ row: ModelRow; effort?: string; picked?: string } | undefined>(undefined);
  const [note, setNote] = useState<string | undefined>(undefined);
  useEffect(() => { if (props.initialStep !== undefined) setStep(props.initialStep); }, [props.initialStep]);
  const skip = async (): Promise<void> => {
    if (await bridge().skipSetup()) props.onClose();
    else setNote(WORDS.failed);
  };
  // Windows only: a step between the model and the end, for a computer whose sandbox for bots' commands isn't set up (or needs setting up again).
  // Counted once, when the guide opens, so the numbers don't move under the person.
  const [sandboxStep, setSandboxStep] = useState(false);
  useEffect(() => {
    let live = true;
    void bridge().sandbox().then((r) => { if (live && !("waiting" in r)) setSandboxStep(r.supported && (r.kind === "missing" || r.kind === "needs-update")); }, () => undefined);
    return () => { live = false; };
  }, []);
  const scene = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<{ name: string; look: FirstLook }>();
  useEffect(() => {
    props.onStep?.(step);
    const node = scene.current!;
    const heading = node.parentElement?.querySelector<HTMLElement>("#setup-title");
    if (heading) { heading.tabIndex = -1; heading.focus(); }
  }, [step]);
  useEffect(() => sunrise(scene.current!, "MOSS", reactionFor(step), false, step === "face" ? preview : undefined), [step, preview]);
  const afterModel = () => setStep(props.firstRun ? "level" : "done");
  const total = sandboxStep ? 4 : 3;
  const n = step === "providers" ? 1 : step === "model" ? 2 : step === "sandbox" ? 3 : total;
  // The relay page is the guide's optional page after the last step (Connect your other devices): no step number of its own.
  return (
    <div className="setup day-guide" role="dialog" aria-modal="true" aria-labelledby="setup-title" data-setup-step={step}>
      <div className="day-illustration" ref={scene} />
      <section className="setup__card">
        <p className="setup__step muted small">{props.firstRun ? ({ devices: "Devices", source: "Model", join: "New environment", inherit: "Already set up", welcome: "Welcome", providers: "Provider", model: "Default model", level: "This environment", sandbox: "Protection", done: "First bot", face: "New bot", relay: "Devices" })[step] : WORDS.step(n, total)}</p>
        {["relay", "done"].includes(step) && <button className="setup__link" data-setup="skip" onClick={skip}>Skip</button>}
        {step === "devices" ? <>
          <h1 id="setup-title">Connect your devices</h1>
          <p>Compare the four words. Only the environment showing the code can confirm.</p>
          <PairDevice pairing={props.pairing} />
          <button type="button" className="day-choice" data-setup="relay" onClick={() => setStep("relay")}>Relay options</button>
          <Actions onSkip={skip} next={{ label: "Back to my bot", data: "return", run: () => setStep("done") }} />
        </> : step === "join" ? <Join pairing={props.pairing} onBack={() => setStep("welcome")} onSkip={skip} onNext={s => setStep(s === "level" && sandboxStep ? "sandbox" : s)} />
          : step === "inherit" ? <Inherited onNext={s => setStep(s === "done" && sandboxStep ? "sandbox" : s)} onSkip={skip} />
          : step === "welcome" ? <>
          <h1 id="setup-title" tabIndex={-1}>Hi, I’m MOSS.</h1><p>I live on your own machine. Give me a model and we can talk.</p>
          <button type="button" className="day-choice" onClick={() => setStep("join")}>Join another environment</button>
          <Actions onSkip={skip} next={{ label: "Get started", data: "begin", run: () => setStep("source") }} />
        </> : step === "source" ? <>
          <h1 id="setup-title">What powers replies?</h1>
          <p>Use a provider you already have. No MOSS account needed.</p>
          {paths.map(([id, label]) => <button key={id} className="day-choice" onClick={() => { setSource(id); setStep("providers"); }}>
            {label}<small>{pathHint(id, props.setup?.local)}</small>
          </button>)}
          <Actions onBack={() => setStep("welcome")} onSkip={skip} next={{ label: "All providers", data: "all", run: () => { setSource(undefined); setStep("providers"); } }} />
        </> : step === "level" ? <Approval onBack={() => setStep(sandboxStep ? "sandbox" : "model")} onSkip={skip} onNext={() => setStep("done")} />
          : step === "face" ? <FirstBot effort={model?.picked} onPreview={setPreview} onBack={() => setStep("done")} onSkip={skip} onDone={props.onDone} />
          : step === "relay" ? <Relay onBack={() => setStep("done")} />
          : step === "providers" ? <Providers initialPath={source} setup={props.setup} reaskMs={props.reaskMs ?? reaskDelayMs} onNext={() => { setNote(undefined); setStep("model"); }} onSkip={() => void skip()} />
          : step === "model" ? <Model previous={model} setup={props.setup} onBack={() => setStep("providers")} onSkip={() => void skip()} onNext={(m, effort, picked) => { setModel({ row: m, picked, ...(effort !== undefined ? { effort } : {}) }); setNote(undefined); if (sandboxStep) setStep("sandbox"); else afterModel(); }} />
          : step === "sandbox" ? <SandboxStep onBack={() => setStep("model")} onSkip={() => void skip()} onNext={afterModel} />
          : <Done onCreate={() => setStep("face")} onDevices={() => setStep("devices")} name={model?.row.title ?? props.setup?.default?.model ?? ""} effort={model !== undefined ? model.effort : props.setup?.default?.effort} provider={model?.row.provider ?? providerOf(props.setup?.default?.model)} bot={props.botName} onBack={() => setStep(sandboxStep ? "sandbox" : "model")} onDone={async () => {
            if (model?.picked && props.botId && !await bridge().editBot(props.botId, { effort: model.picked })) {
              setNote("Couldn’t save the bot’s effort. Try again."); return;
            }
            props.onDone();
          }} />}
        {note !== undefined ? <p className="add__note" role="status">{note}</p> : null}
      </section>
    </div>
  );
}

function Actions(props: { onBack?: () => void; onSkip?: () => void; next: { label: string; disabled?: boolean; run: () => void; data: string } }) {
  return (
    <footer className="setup__actions">
      {props.onBack !== undefined ? <button type="button" className="text-button" onClick={props.onBack} data-setup="back">{WORDS.back}</button> : null}
      <span className="setup__gap" />
      {props.onSkip !== undefined ? <button type="button" className="text-button setup__skip" onClick={props.onSkip} data-setup="skip">{WORDS.skip}</button> : null}
      <button type="button" className="text-button text-button--solid" disabled={props.next.disabled === true} onClick={() => props.next.run()} data-setup={props.next.data}>{props.next.label}</button>
    </footer>
  );
}

/** A provider is added when one of its ways in is signed in, or when the engine counts one of its providers as one the
 *  person has (2026-11-24: a local server that answers, which takes no key). */
const added = (p: ProviderRow, setup?: SetupRow) => p.auth.some((a) => a.state === "signed-in" || a.state === "refreshing")
  || (p.providers ?? []).some((id) => setup?.providers.includes(id) === true);
/** A local server that answers but lists no model yet. */
const localEmpty = (p: ProviderRow, setup?: SetupRow) => (p.providers ?? []).some((id) => setup?.local?.[id] === 0);

/** Step 1: the model providers the installed model plugins offer, each opened to its own way in. */
function Providers(props: { initialPath?: Path; setup: SetupRow | undefined; reaskMs: (tries: number) => number; onNext: () => void; onSkip: () => void }) {
  const [rows, setRows] = useState<ProviderRow[] | "waiting" | undefined>(undefined);
  const [path, setPath] = useState<Path | undefined>(props.initialPath);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | undefined>(undefined);
  // The engine's setup state read with the rows: it asks the local servers (on demand), so one that answers is added.
  const [setup, setSetup] = useState<SetupRow | undefined>(props.setup);
  useEffect(() => setSetup(props.setup), [props.setup]);
  // The newest `load` wins: an answer of an older call (one that started before a sign-in finished) never writes over the
  // rows and setup of a newer one, and a guide that is gone writes nothing (its cleanup counts as the newest call).
  const newest = useRef(0);
  useEffect(() => () => { newest.current++; }, []);
  const load = (): void => {
    const mine = ++newest.current;
    void bridge().setupProviders().then((r) => { if (mine === newest.current) setRows("waiting" in r ? "waiting" : r); });
    void bridge().setup().then((s) => { if (mine === newest.current && !("waiting" in s)) setSetup(s); });
  };
  useEffect(load, []);
  // A key or a sign-in finished elsewhere (the browser, MOSS Code): read the rows again.
  useEffect(load, [props.setup?.providers.join(",")]);
  // The engine may not serve the plugins yet when the guide opens (its start still going: `waiting`), or lists none for a moment:
  // ask again, slower each time (`reaskDelayMs`), for as long as the guide is open and until the rows come. A computer with no
  // model plugin at all is asked about every 5 s.
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!(rows === "waiting" || (Array.isArray(rows) && rows.length === 0))) return;
    const t = setTimeout(() => { setTries((n) => n + 1); load(); }, props.reaskMs(tries));
    return () => clearTimeout(t);
  }, [rows, tries]);
  // The order both apps' guides share (added, sign-ins, the big API-key providers, then by name); search over all.
  const shown = useMemo(() => (rows === undefined || rows === "waiting" ? [] : orderProviders(rows.filter(r => supportsPath(r, path)).map((r) => ({ ...r, id: r.pluginId })), query)), [rows, query, path]);
  const count = rows === undefined || rows === "waiting" ? 0 : rows.filter((r) => added(r, setup)).length;
  return (
    <>
      <h1 id="setup-title">{setup?.signedOut ? "Reconnect your provider" : path === "key" ? "Use your API key" : path === "sign" ? "Sign in with your provider" : path === "local" ? "Local models" : WORDS.welcome}</h1>
      {setup?.signedOut && <button className="day-choice" onClick={() => {
        const provider = providerOf(setup.signedOut);
        const row = Array.isArray(rows) && rows.find(r => provider && r.providers?.includes(provider));
        if (row) { setPath(undefined); setQuery(row.name); setOpen(row.pluginId); }
        else load();
      }}>{setup.signedOutWhy === "not-running" ? "Check again" : "Repair sign-in"}</button>}
      <p>Eligible keys and supported sign-ins sync to paired environments.</p>
      <div className="day-paths">{paths.map(([id, label, help]) =>
        <button key={id} title={help} aria-pressed={id === path} onClick={() => { setPath(id === path ? undefined : id); setQuery(""); }}>{label}</button>)}</div>
      {path && <p className="small">{path === "local" ? localSummary(setup?.local) : paths.find(x => x[0] === path)?.[2]}</p>}
      {setup?.signedOut !== undefined ? <SignedOutLine tag={setup.signedOut} notRunning={setup.signedOutWhy === "not-running"} /> : null}
      {(!path || path === "sign") && <p className="muted small">{WORDS.noClaude}</p>}
      {rows === undefined || rows === "waiting" ? <p className="muted">{WORDS.loading}</p> : rows.length === 0 ? <p className="muted">{WORDS.none}</p> : (
        <>
          {rows.length >= SEARCH_FROM ? (
            <label className="search setup__search">
              <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>
              <input type="search" placeholder={WORDS.search} aria-label={WORDS.search} value={query} onChange={(e) => setQuery(e.target.value)} data-setup-search />
            </label>
          ) : null}
          <ul className="setup__providers">
            {shown.length === 0 ? <li className="muted">{WORDS.noMatch}</li> : shown.map((p) => (
              <Provider key={p.pluginId} row={path ? { ...p, auth: p.auth.filter(a => supportsPath({ auth: [a] }, path)) } : p} setup={setup} onCheck={load} open={open === p.pluginId || shown.length === 1} onToggle={() => setOpen((o) => (o === p.pluginId ? undefined : p.pluginId))} onChanged={load} />
            ))}
          </ul>
        </>
      )}
      {rows === undefined || rows === "waiting" ? null : <p className="muted small" role="status" data-setup-ready={count}>{count > 0 ? WORDS.ready(count) : WORDS.needOne}</p>}
      <Actions onSkip={props.onSkip} next={{ label: WORDS.next, disabled: count === 0, run: props.onNext, data: "next" }} />
    </>
  );
}

/** How a provider is added, from the methods it has: "Sign in", "API key", both, or "No key needed" for a local server with neither. */
function waysOf(p: ProviderRow): string {
  const ways: string[] = [];
  if (p.auth.some((a) => a.method === "oauth-pkce" || a.method === "custom")) ways.push(WORDS.methodSignIn);
  if (p.auth.some((a) => a.method === "api-key")) ways.push(WORDS.methodKey);
  if (ways.length === 0 && p.local !== undefined) return WORDS.methodNone;
  return ways.join(" or ");
}

function Provider(props: { row: ProviderRow; setup?: SetupRow; onCheck?: () => void; open: boolean; onToggle: () => void; onChanged: () => void }) {
  const p = props.row;
  const [accepted, setAccepted] = useState(p.terms === undefined || added(p, props.setup));
  return (
    <li className={`setup__provider${props.open ? " is-open" : ""}`} data-setup-provider={p.pluginId}>
      <button type="button" className="setup__provider-head" onClick={props.onToggle} aria-expanded={props.open}>
        <span className="setup__provider-name"><span>{p.name}</span>{waysOf(p) !== "" ? <span className="muted small" data-setup-ways={p.pluginId}>{waysOf(p)}</span> : null}</span>
        {added(p, props.setup) ? <span className="chip chip--on">{WORDS.added}</span> : null}
      </button>
      {localEmpty(p, props.setup) ? <p className="muted small" data-setup-local-empty={p.pluginId}>{WORDS.localEmpty(p.name)}</p> : null}
      {p.local !== undefined && !p.local.running && !added(p, props.setup) ? (
        <p className="muted small" data-setup-local-stopped={p.pluginId}>
          {WORDS.localStopped(p.name)} {props.onCheck !== undefined ? <button type="button" className="text-button" onClick={props.onCheck} data-setup="check-again">{WORDS.checkAgain}</button> : null}
        </p>
      ) : null}
      {props.open ? (
        <div className="setup__provider-body">
          {p.terms !== undefined ? (
            <>
              {"link" in p.terms
                ? <button type="button" className="setup__link" onClick={() => void bridge().openTerms(p.pluginId)}>{WORDS.terms(p.name)}</button>
                : <blockquote className="setup__terms">{p.terms.text}</blockquote>}
              <label className="setup__check"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} data-setup-terms={p.pluginId} />{WORDS.accept(p.name)}</label>
            </>
          ) : null}
          <fieldset className="setup__ways" disabled={!accepted}>
            <ul className="kv ma2-keys">
              {p.auth.map((a) => (
                <SignInRow key={a.index} row={{ pluginId: p.pluginId, name: p.name, index: a.index, method: a.method, state: a.state, ...(a.account !== undefined ? { account: a.account } : {}) }} onChanged={props.onChanged} />
              ))}
            </ul>
            {p.auth.map((a) => (a.help !== undefined && a.state !== "signed-in" ? <p key={`h${a.index}`} className="muted small">{a.help}</p> : null))}
          </fieldset>
        </div>
      ) : null}
    </li>
  );
}

/** The default is shared. An explicit effort applies to the bot the person starts with. */
function Model(props: { previous?: { row: ModelRow; picked?: string }; setup: SetupRow | undefined; onBack: () => void; onSkip: () => void; onNext: (m: ModelRow, effort: string | undefined, picked?: string) => void }) {
  const [models, setModels] = useState<ModelRow[] | undefined>(undefined);
  const [setup, setSetup] = useState<SetupRow | undefined>(props.setup);
  const [picked, pick] = useState<string>();
  const [value, setValue] = useState("");
  const [why, setWhy] = useState<string | undefined>(undefined);
  useEffect(() => {
    void Promise.all([bridge().models(), bridge().setup()]).then(([m, s]) => {
      const ready = "waiting" in m ? [] : m.filter((x) => x.ready);
      const st = "waiting" in s ? props.setup : s;
      setModels(ready);
      setSetup(st);
      const only = st?.providers.length === 1 ? st.providers[0] : undefined;
      const first = st?.default?.model ?? (only ? st?.recommended?.[only]?.model : undefined) ?? "";
      setValue(ready.some(m => m.id === first) ? first : "");
      if (props.previous?.row.id === first) pick(props.previous.picked);
    });
  }, []);
  const current = models?.find(m => m.id === setup?.default?.model)?.id;
  const row = (id: string | undefined) => models?.find((m) => m.id === id);
  const groups = useMemo(() => {
    const out = new Map<string, ModelRow[]>();
    for (const m of models ?? []) out.set(m.provider, [...(out.get(m.provider) ?? []), m]);
    return [...out];
  }, [models]);
  const selected = row(value);
  const preferred = (value === current ? setup?.default?.effort : undefined) ?? selected?.defaultEffort;
  const next = async (): Promise<void> => {
    const m = row(value);
    if (m === undefined) return;
    let effort = setup?.default?.effort;
    if (value !== current) {
      const r = await bridge().setDefaultModel(value);
      if (!r.ok) { setWhy(r.why); return; }
      effort = r.setup.default?.effort;
    }
    props.onNext(m, picked ?? effort, picked);
  };
  const picker = (
    <label className="setup__field">
      <span className="muted small">{WORDS.modelLabel}</span>
      <select className="ma2-field" value={value} onChange={(e) => { setValue(e.target.value); pick(undefined); }} aria-label={WORDS.modelLabel} data-setup-model-picker>
        {!value && <option value="" disabled>Choose a model</option>}
        {groups.map(([provider, ms]) => (
          <optgroup key={provider} label={provider}>
            {ms.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
          </optgroup>
        ))}
      </select>
    </label>
  );
  return (
    <>
      <h1 id="setup-title">{WORDS.modelTitle}</h1>
      <p>{WORDS.modelIntro}</p>
      {models === undefined ? <p className="muted">{WORDS.loading}</p> : models.length === 0 ? <p className="muted">{WORDS.noModels}</p>
        : <>
          {picker}
          {selected?.efforts?.length ? <label className="setup__field">
            <span className="muted small">Bot effort</span>
            <select className="ma2-field" aria-label="Bot effort" data-setup-effort value={picked ?? ""}
              onChange={e => pick(e.target.value || undefined)}>
              <option value="">{preferred ? `Default (${preferred})` : "Default"}</option>
              {selected.efforts.map(level => <option key={level} value={level}>{level}</option>)}
            </select>
          </label> : null}
          {selected && <div className="setup__chosen" data-setup-default={value}>
            <span><strong>{withEffort(selected.title, picked ?? preferred)}</strong><span className="muted"> · {selected.provider}</span></span>
          </div>}
        </>}
      {(() => {
        // A model on a local server: one honest line (2026-11-24: its listing says nothing of tool use).
        const shown = value;
        const provider = providerOf(shown);
        return provider !== undefined && setup?.local?.[provider] !== undefined ? <p className="muted small" data-setup-local-tools>{WORDS.localTools}</p> : null;
      })()}
      {why !== undefined ? <p className="ma2-why small" role="status">{why}</p> : null}
      <Actions onBack={props.onBack} onSkip={props.onSkip} next={{ label: WORDS.next, disabled: models === undefined || models.length === 0 || value === "", run: () => void next(), data: "next" }} />
    </>
  );
}

/** The Windows step: bots' commands run in a protected area that needs setting up, with Windows' own permission prompt. Saying no leaves everything else working. */
function SandboxStep(props: { onBack: () => void; onSkip: () => void; onNext: () => void }) {
  return (
    <>
      <h1 id="setup-title">{WORDS.sandboxTitle}</h1>
      <p>{WORDS.sandboxIntro}</p>
      <SandboxPanel />
      <Actions onBack={props.onBack} onSkip={props.onSkip} next={{ label: WORDS.next, run: props.onNext, data: "next" }} />
    </>
  );
}

/** The last step: done: the default bot's conversation, ready to type. */
function Done(props: { onCreate: () => void; name: string; effort: string | undefined; provider: string | undefined; bot: string; onBack: () => void; onDone: () => void; onDevices: () => void }) {
  return (
    <>
      <h1 id="setup-title">I’m {props.bot}.</h1>
      <button className="day-choice" data-setup="create-choice" onClick={props.onCreate}>Make a bot<small>Choose a name and a face</small></button>
      <p data-setup-done-model={named(props.name, props.effort, props.provider)}>{WORDS.doneIntro(props.name, props.effort, props.provider)}</p>
      <button type="button" className="day-choice" onClick={props.onDevices} data-setup="devices">{WORDS.devices}</button>
      <Actions onBack={props.onBack} next={{ label: WORDS.talk(props.bot), run: props.onDone, data: "start" }} />
    </>
  );
}

/** The relay page (spec §8.3): what a relay is for, n0's public relays on by default, and the person's own choices. A relay plugin
 *  that is installed (the engine lists them by what they bring) is shown, and not offered: the links don't take one yet. */
function Relay(props: { onBack: () => void }) {
  const [saved, setSaved] = useState<RelayRow | undefined>(undefined);
  const [mode, setMode] = useState<RelayRow["mode"]>("n0");
  const [url, setUrl] = useState("");
  const [note, setNote] = useState<string | undefined>(undefined);
  const touched = useRef(false);
  useEffect(() => {
    // What the engine has kept, unless the person has already started choosing.
    void bridge().relay().then((r) => { if ("waiting" in r) { setNote(WORDS.failed); return; } setSaved(r); if (!touched.current) { setMode(r.mode); setUrl(r.url ?? ""); } });
  }, []);
  const save = async (): Promise<void> => {
    const r = await bridge().setRelay({ mode, ...(mode === "custom" ? { url: url.trim() } : {}) });
    if (r.ok) { setSaved(r.relay); setUrl(r.relay.url ?? ""); setNote(WORDS.relaySaved); } else setNote(r.why);
  };
  const changed = saved !== undefined && (saved.mode !== mode || (mode === "custom" && (saved.url ?? "") !== url.trim()));
  const choice = (value: string, title: string, detail: string, off = false) => (
    <label key={value} className="setup__check" data-setup-relay={value} aria-disabled={off || undefined}>
      <input type="radio" name="relay" value={value} disabled={off} checked={!off && mode === value} onChange={() => undefined} onClick={() => { touched.current = true; setNote(undefined); setMode(value as RelayRow["mode"]); }} />
      <span><strong>{title}</strong> <span className="muted small">{detail}</span></span>
    </label>
  );
  return (
    <>
      <h1 id="setup-title">{WORDS.relayTitle}</h1>
      <p>{WORDS.relayIntro}</p>
      <p className="muted small">{WORDS.relayPrivacy}</p>
      <fieldset className="setup__ways" aria-label={WORDS.relayLabel}>
        {choice("n0", WORDS.relayN0, WORDS.relayN0Detail)}
        {choice("custom", WORDS.relayCustom, WORDS.relayCustomDetail)}
        {mode === "custom" ? <input className="ma2-field" type="url" placeholder="https://relay.example.com" aria-label={WORDS.relayCustomLabel} value={url} onChange={(e) => { touched.current = true; setNote(undefined); setUrl(e.target.value); }} data-setup-relay-url /> : null}
        {choice("off", WORDS.relayOff, WORDS.relayOffDetail)}
      </fieldset>
      {note !== undefined ? <p className="muted small" role="status" data-setup-relay-note>{note}</p> : null}
      <Actions onBack={props.onBack} next={{ label: WORDS.relaySave, disabled: !changed || (mode === "custom" && url.trim() === ""), run: () => void save(), data: "relay-save" }} />
    </>
  );
}

function localSummary(local?: Record<string, number>) {
  const count = Object.values(local ?? {}).reduce((a, b) => a + b, 0);
  return count ? `${count} local ${count === 1 ? "model" : "models"} found` : "No local model found yet.";
}

function Approval(props: { onNext(): void; onSkip(): void; onBack(): void }) {
  const [here, setHere] = useState<{ name: string; level: string }>();
  const [picked, pick] = useState<string>();
  const [failed, fail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    void bridge().settings().then(({ computers }) => {
      if (live && computers !== "waiting") setHere(computers.find(c => c.self));
    }).catch(() => {}).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [attempt]);
  const next = async () => {
    if (!here || !picked || picked === here.level) return props.onNext();
    setBusy(true);
    try {
      if (await bridge().setLevel(here.name, picked)) props.onNext();
      else fail(true);
    } catch { fail(true); } finally { setBusy(false); }
  };
  return <>
    <h1 id="setup-title" tabIndex={-1}>When should I ask?</h1>
    <p>Both apps follow this environment’s level.</p>
    {levels.map(([value, label, note]) => <button key={value} className="day-choice" disabled={!here || busy}
      aria-pressed={(picked ?? here?.level) === value} onClick={() => pick(value)}>{label}<small>{note}</small></button>)}
    {!here && (loading ? <p role="status">Checking your current level</p> :
      <button className="day-choice" onClick={() => retry(n => n + 1)}>Check again<small>Continue to keep the current level.</small></button>)}
    {failed && <p role="alert">Couldn’t change the level. Try again or keep your current level.</p>}
    <Actions {...props} next={{ label: "Continue", disabled: busy || loading, run: next, data: "level" }} />
  </>;
}

type FirstLook = BotFace;

function FirstBot(props: { effort?: string; onPreview(value: { name: string; look: FirstLook }): void; onDone(id: string): void; onSkip(): void; onBack(): void }) {
  const [name, setName] = useState("");
  const [look, pick] = useState<FirstLook>({ shape: "tile", color: "coral", eyes: "round", material: "flat" });
  useEffect(() => props.onPreview({ name: name.trim() || "Pip", look }), [name, look]);
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const result = await bridge().createBot(name.trim(), undefined, look, props.effort);
      if (result.ok) props.onDone(result.id);
      else fail(true);
    } catch { fail(true); } finally { setBusy(false); }
  };
  return <>
    <h1 id="setup-title" tabIndex={-1}>What should I look like?</h1>
    <input className="ma2-field" aria-label="Bot name" placeholder="Bot name" value={name} maxLength={80} onChange={e => setName(e.target.value)} />
    <FacePicker name={name.trim() || "Pip"} face={look} onPick={pick} />
    <p>This environment’s existing tool permissions and approval rules apply.</p>
    {failed && <p role="alert">Couldn’t create this bot. Check its name and try again.</p>}
    <Actions {...props} next={{ label: "Create bot", disabled: busy || !name.trim(), run: create, data: "create" }} />
  </>;
}

function Inherited(props: { onNext(step: SetupStep): void; onSkip(): void }) {
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void bridge().settings().then(({ computers, devices }) => {
      if (!live) return;
      const level = computers === "waiting" ? undefined : computers.find(c => c.self)?.level;
      setDetail([levels.find(([value]) => value === level)?.[1] ?? level,
        devices === "waiting" ? undefined : `Paired devices · ${devices.filter(d => !d.here).length}`].filter(Boolean).join(" · "));
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  const check = async () => {
    setBusy(true);
    try {
      const [state, models, settings] = await Promise.all([bridge().setup(), bridge().models(), bridge().settings()]);
      if ("waiting" in state || "waiting" in models) { setDetail("Still checking your model. Try again."); return; }
      props.onNext(sharedStep(state, models.some(m => m.ready && m.id === state.default?.model),
        settings.computers !== "waiting" && settings.computers.some(c => c.self && c.level)));
    } catch { setDetail("Couldn’t check your setup. Try again."); } finally { setBusy(false); }
  };
  return <>
    <h1 id="setup-title">Welcome to MOSS</h1>
    <p>MOSS Code shares its sign-ins, default model, approval level and paired devices here.</p>
    <p role="status">{detail}</p>
    <Actions onSkip={props.onSkip} next={{ label: "Meet your bot", data: "inherit", run: check, disabled: busy }} />
  </>;
}

function Join(props: { pairing?: PairingRow; onBack(): void; onSkip(): void; onNext(step: SetupStep): void }) {
  const field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState(false);
  const pairing = props.pairing;
  const joined = pairing?.joined === true;
  const join = async () => {
    const input = field.current;
    if (!input || !input.value.trim() || busy) return;
    setBusy(true);
    fail(false);
    try {
      const result = bridge().pairJoin(input.value.trim());
      input.value = "";
      if (!(await result).ok) fail(true);
    } catch { fail(true); } finally { setBusy(false); }
  };
  const cancel = () => { if (pairing && !joined) void bridge().pairCancel(); };
  const next = async () => {
    try {
      const state = await bridge().setup();
      if ("waiting" in state || state.signedOut || !state.providers.length) props.onNext("providers");
      else props.onNext(state.ready ? "level" : "model");
    } catch { props.onNext("providers"); }
  };
  return <>
    <h1 id="setup-title">{joined ? "Welcome back." : "Join your environments"}</h1>
    <p>Bots, eligible keys and supported sign-ins sync. Folders, installed agents and approval levels stay on each environment.</p>
    {!pairing ? <>
      <p>On your other environment, open Settings → Devices and show a code.</p>
      <input ref={field} type="password" autoComplete="off" maxLength={4096} aria-label="Pairing code" placeholder="Pairing code"
        className="ma2-field" onKeyDown={e => { if (e.key === "Enter") void join(); }} />
      {failed && <p role="alert">Couldn’t join. Check the code or ask for a new one.</p>}
    </> : <div role="status">{joined ? "Check this environment’s setup as your devices sync." : pairing.ended ?
      "Pairing stopped. Try a new code." : pairing.joining ? <>
        <p>Compare all four words with {pairing.peerName ?? "the other environment"}. Confirm there only if every word matches.</p>
        <ol className="day-words">{pairing.words?.map((word, i) => <li key={i}>{word}</li>)}</ol>
      </> : "Finish or cancel the current pairing in Devices."}</div>}
    <Actions onBack={() => { cancel(); props.onBack(); }} onSkip={() => { cancel(); props.onSkip(); }}
      next={{ label: joined ? "Review setup" : pairing ? "Cancel" : "Join", disabled: busy, run: joined ? next : pairing ? cancel : join, data: "join" }} />
  </>;
}
