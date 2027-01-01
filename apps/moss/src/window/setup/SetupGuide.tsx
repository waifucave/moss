import { windowText } from "../window-text";
// Daybreak extends the engine-backed setup guide. Only the current step is local to this app.
// Provider terms, credentials, the default model, devices and approvals use the same calls as Settings.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ProviderChoices, ModelChoice } from "@waifucave/moss-plugin-sdk/daybreak/choices";
import { reactionFor, sunrise } from "@waifucave/moss-plugin-sdk/daybreak";
import { FacePicker } from "../bots/BotPanel";
import { bridge } from "../bridge";
import { sentence } from "../../../../../plugins/moss/plugins/settings/client/listed-words";
import { SignInRow } from "../settings/SettingsPage";
import type { BotFace, PairingRow, ModelRow, ProviderRow, SetupRow } from "../../shared/view";

export type SetupStep = "welcome" | "join" | "providers" | "model" | "face";

function providerOf(tag: string | undefined): string | undefined {
  return tag === undefined || !tag.includes("/") ? undefined : tag.slice(0, tag.indexOf("/"));
}

/** The guide's words, read when the page draws. */
const WORDS = {
  step: (n: number, of: number) => windowText("moss.bots.guide.step", { n, of }),
  get skip() { return windowText("moss.bots.guide.skip"); },
  get next() { return windowText("moss.bots.guide.next"); },
  get back() { return windowText("moss.bots.guide.back"); },
  get noClaude() { return windowText("moss.bots.guide.noClaude"); },
  get search() { return windowText("moss.bots.guide.search"); },
  get loading() { return windowText("moss.bots.guide.loading"); },
  get none() { return windowText("moss.bots.guide.none"); },
  get noMatch() { return windowText("moss.bots.guide.noMatch"); },
  get added() { return windowText("moss.bots.guide.added"); },
  terms: (name: string) => windowText("moss.bots.guide.terms", { name }),
  accept: (name: string) => windowText("moss.bots.guide.accept", { name }),
  get needOne() { return windowText("moss.bots.guide.needOne"); },
  withoutOne: (name: string) => windowText("moss.bots.guide.withoutOne", { name }),
  get start() { return windowText("moss.bots.guide.start"); },
  localEmpty: (name: string) => windowText("moss.bots.guide.localEmpty", { name }),
  localStopped: (name: string) => windowText("moss.bots.guide.localStopped", { name }),
  get checkAgain() { return windowText("moss.bots.guide.checkAgain"); },
  ready: (n: number) => windowText("moss.bots.guide.ready", { count: n }),
  get modelTitle() { return windowText("moss.bots.guide.modelTitle"); },
  get noModels() { return windowText("moss.bots.guide.noModels"); },
  get methodSignIn() { return windowText("moss.bots.guide.methodSignIn"); },
  get methodKey() { return windowText("moss.bots.guide.methodKey"); },
  get methodNone() { return windowText("moss.bots.guide.methodNone"); },
  get methodAccount() { return windowText("moss.bots.guide.methodAccount"); },
  talk: (bot: string) => windowText("moss.bots.guide.talk", { bot }),
  get failed() { return windowText("moss.bots.guide.failed"); },
  signedOut: (model: string, provider: string) => windowText("moss.bots.guide.signedOut", { model, provider }),
  notRunning: (model: string, provider: string) => windowText("moss.bots.guide.notRunning", { model, provider }),
  get localTools() { return windowText("moss.bots.guide.localTools"); },
  get signIn() { return windowText("moss.bots.guide.signIn"); },
};

/** One plain line when the default model's provider is signed out (a key removed, a sign-in that lapsed), in the model's and
 *  the provider's own names (any provider: the catalog's row for the tag, else the tag's parts). With `onSignIn`, a button that
 *  takes the person to where they sign in (the guide's provider step). */
export function SignedOutLine(props: { tag: string; notRunning?: boolean; /** The local model's files are still to come. */ localNotHere?: string; onSignIn?: () => void }) {
  const [names, setNames] = useState<{ model: string; provider: string } | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void bridge().models().then((rows) => {
      const row = "waiting" in rows ? undefined : rows.find((m) => m.id === props.tag);
      if (live) setNames({ model: row?.title ?? props.tag, provider: row?.provider ?? providerOf(props.tag) ?? props.tag });
    }, () => live && setNames({ model: props.tag, provider: providerOf(props.tag) ?? props.tag }));
    return () => { live = false; };
  }, [props.tag]);
  if (props.localNotHere !== undefined && providerOf(props.tag) === "local") return <p className="setup__signed-out" role="status" data-setup-local-coming>{props.localNotHere}</p>;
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

export function SetupGuide(props: { botId?: string; botFace?: BotFace; pairing?: PairingRow; onStep?(step: SetupStep): void;
  setup: SetupRow | undefined; /** Counts the sign-ins and keys that changed, here or elsewhere. */ rev?: number; botName: string; initialStep?: SetupStep; onClose: () => void; onDone: (bot?: string) => void; reaskMs?: (tries: number) => number }) {
  const [step, setStep] = useState<SetupStep>(props.initialStep ?? "providers");
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const [model, setModel] = useState<{ row: ModelRow; picked?: string }>();
  const [note, setNote] = useState<string>();
  const [draft, setDraft] = useState<{ name: string; look: BotFace }>();
  const [back, setBack] = useState<SetupStep>("welcome");
  const scene = useRef<HTMLDivElement>(null);
  const look = draft ?? { name: props.botName, look: props.botFace ?? { shape: "tile", color: "coral", eyes: "round", material: "glow" } };
  const pair = () => { setBack(step); setStep("join"); };
  const skip = async () => {
    if (await bridge().skipSetup()) props.onClose();
    else setNote(WORDS.failed);
  };
  useEffect(() => { if (props.initialStep) setStep(props.initialStep); }, [props.initialStep]);
  useEffect(() => {
    setNote(undefined);
    props.onStep?.(step);
    const heading = scene.current?.parentElement?.querySelector<HTMLElement>("#setup-title");
    if (heading) { heading.tabIndex = -1; heading.focus(); }
  }, [step]);
  useEffect(() => sunrise(scene.current!, "MOSS", reactionFor(step), false, step === "face" ? look : undefined),
    [step, draft, props.botName, props.botFace]);
  const index = ["providers", "model", "face"].indexOf(step) + 1;
  return (
    <div className="setup day-guide" role="dialog" aria-modal="true" aria-labelledby="setup-title" data-setup-step={step}>
      <div className="day-illustration" ref={scene} />
      <section className="setup__card">
        <GuideFooter.Provider value={footer}><div className="day-content" key={step}>
          <p className="setup__step muted small">{index ? WORDS.step(index, 3) : step === "join" ? windowText("moss.bots.pairing") : windowText("moss.bots.welcome")}</p>
          {step === "welcome" ? <>
            <h1 id="setup-title">{windowText("moss.bots.hiIMMOSS")}</h1>
            <p>{windowText("moss.bots.letSGetReadyToChat")}</p>
            <button type="button" className="day-choice" onClick={pair} data-setup="pair">{windowText("moss.bots.alreadyHaveMOSSSomewhereElsePairIt")}</button>
            <Actions onSkip={skip} next={{ label: windowText("moss.bots.iMNew"), data: "begin", run: () => setStep("providers") }} />
          </> : step === "join" ? <Join pairing={props.pairing} onBack={() => setStep(back)} onSkip={skip} onJoined={() => props.onDone(props.botId)} />
            : step === "providers" ? <Providers onBack={() => setStep("welcome")} setup={props.setup} rev={props.rev} reaskMs={props.reaskMs ?? reaskDelayMs}
                onNext={() => setStep("model")} onSkip={skip} />
            : step === "model" ? <Model previous={model} setup={props.setup} reaskMs={props.reaskMs ?? reaskDelayMs} onBack={() => setStep("providers")} onSkip={skip}
                onNext={(row, picked) => { setModel({ row, picked }); setStep("face"); }} />
            : <FirstBot botId={props.botId} originalName={props.botName} changedFace={draft !== undefined && draft.look !== props.botFace} draft={look}
                onChange={setDraft} effort={model?.picked} onBack={() => setStep("model")} onSkip={skip} onDone={props.onDone} />}
          {note && <p role="status">{note}</p>}
        </div></GuideFooter.Provider>
        {index > 0 && <button type="button" className="day-quiet day-pair" data-setup="pair" onClick={pair}>{windowText("moss.bots.alreadyHaveMOSSSomewhereElsePairIt")}</button>}
        <div ref={setFooter} className="day-footer" />
      </section>
    </div>
  );
}

const GuideFooter = createContext<HTMLElement | null>(null);
function Actions(props: { onBack?: () => void; onSkip?: () => void; skip?: string; next: { label: string; disabled?: boolean; run: () => void; data: string } }) {
  const footer = useContext(GuideFooter);
  return footer && createPortal(
    <footer className="setup__actions">
      {props.onBack !== undefined ? <button type="button" className="text-button" onClick={props.onBack} data-setup="back">{WORDS.back}</button> : null}
      <span className="setup__gap" />
      {props.onSkip !== undefined ? <button type="button" className="text-button setup__skip" onClick={props.onSkip} data-setup="skip">{props.skip ?? WORDS.skip}</button> : null}
      <button type="button" className="text-button text-button--solid" disabled={props.next.disabled === true} onClick={() => props.next.run()} data-setup={props.next.data}>{props.next.label}</button>
    </footer>, footer
  );
}

/** A provider is added when one of its ways in is signed in (a sign-in only started, `refreshing`, is not one the person has), or when the engine counts one of its providers as one the
 *  person has (2026-11-24: a local server that answers, which takes no key). */
const added = (p: ProviderRow, setup?: SetupRow) => p.auth.some((a) => a.state === "signed-in")
  || (p.providers ?? []).some((id) => setup?.providers.includes(id) === true);
/** A local server that answers but lists no model yet. */
const localEmpty = (p: ProviderRow, setup?: SetupRow) => (p.providers ?? []).some((id) => setup?.local?.[id] === 0);

/** Step 1: the model providers the installed model plugins offer, each opened to its own way in. */
function Providers(props: { onBack(): void; setup: SetupRow | undefined; rev?: number; reaskMs: (tries: number) => number; onNext: () => void; onSkip: () => void }) {
  const [rows, setRows] = useState<ProviderRow[] | "waiting" | undefined>(undefined);
  const [repair, setRepair] = useState<string>();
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
    // Providers that can't be read again stay as they are shown, with what is being typed into one.
    void bridge().setupProviders().then((r) => { if (mine === newest.current) setRows((now) => !("waiting" in r) ? r : Array.isArray(now) ? now : "waiting"); });
    void bridge().setup().then((s) => { if (mine === newest.current && !("waiting" in s)) setSetup(s); });
  };
  useEffect(load, []);
  // A key or a sign-in finished elsewhere (the browser, MOSS Code), or one ended without an answer: read the rows again.
  useEffect(load, [props.setup?.providers.join(","), props.rev]);
  // The engine may not serve the plugins yet when the guide opens (its start still going: `waiting`), or lists none for a moment:
  // ask again, slower each time (`reaskDelayMs`), for as long as the guide is open and until the rows come. A computer with no
  // model plugin at all is asked about every 5 s.
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!(rows === "waiting" || (Array.isArray(rows) && rows.length === 0))) return;
    const t = setTimeout(() => { setTries((n) => n + 1); load(); }, props.reaskMs(tries));
    return () => clearTimeout(t);
  }, [rows, tries]);
  const count = rows === undefined || rows === "waiting" ? 0 : rows.filter((r) => added(r, setup)).length;
  return (
    <>
      <h1 id="setup-title">{setup?.signedOut ? windowText("moss.bots.reconnectYourProvider") : windowText("moss.bots.chooseAProviderOther")}</h1>
      {setup?.signedOut && <button className="day-choice" onClick={() => {
        const provider = providerOf(setup.signedOut);
        const row = Array.isArray(rows) && rows.find(r => provider && r.providers?.includes(provider));
        if (row) { setRepair(row.name); setOpen(row.pluginId); }
        else load();
      }}>{setup.signedOutWhy === "not-running" ? windowText("moss.bots.checkAgain") : windowText("moss.bots.repairSignIn")}</button>}
      <p>{windowText("moss.bots.keysAndSignInsYouAddHere")}</p>
      {setup?.signedOut !== undefined ? <SignedOutLine tag={setup.signedOut} notRunning={setup.signedOutWhy === "not-running"} {...(setup.localNotHere !== undefined ? { localNotHere: setup.localNotHere } : {})} /> : null}
      {rows === undefined || rows === "waiting" ? <p className="muted">{WORDS.loading}</p> : rows.length === 0 ? <p className="muted">{WORDS.none}</p> :
        <ProviderChoices rows={rows.map(r => ({ ...r, id: r.pluginId }))} added={r => added(r, setup)} repair={repair}
          renderRow={(p, alone) => <Provider key={p.id} row={p} setup={setup} onCheck={load}
            open={open === p.id || alone} onToggle={() => setOpen(o => o === p.id ? undefined : p.id)} onChanged={load} />} />}
      {rows === undefined || rows === "waiting" ? null : <p className="muted small" role="status" data-setup-ready={count}>{count > 0 ? WORDS.ready(count) : setup?.localModel !== undefined ? WORDS.withoutOne(setup.localModel.name) : WORDS.needOne}</p>}
      {setup?.default && count > 1 && <p className="muted small">{windowText("moss.bots.guide.defaultModel", { model: setup.default.model })}</p>}
      <Actions onBack={props.onBack} onSkip={props.onSkip} {...(count === 0 && setup?.localModel !== undefined ? { skip: WORDS.start } : {})} next={{ label: WORDS.next, disabled: count === 0, run: props.onNext, data: "next" }} />
    </>
  );
}

/** How a provider is added, from the methods it has: "Sign in", "API key", both, or "No key needed" for a local server with neither. */
function waysOf(p: ProviderRow): string {
  const ways: string[] = [];
  if (p.auth.some((a) => a.method === "oauth-pkce" || a.method === "custom")) ways.push(WORDS.methodSignIn);
  if (p.auth.some((a) => a.method === "core")) ways.push(WORDS.methodAccount);
  if (p.auth.some((a) => a.method === "api-key")) ways.push(WORDS.methodKey);
  if (ways.length === 0) return p.local !== undefined ? WORDS.methodNone : "";
  return ways.reduce((one, other) => windowText("moss.bots.guide.methodEither", { one, other }));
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
          {p.pluginId === "moss/model-anthropic" && <p className="muted small">{WORDS.noClaude}</p>}
          {p.terms !== undefined ? (
            <>
              {"link" in p.terms
                ? <button type="button" className="setup__link" onClick={() => void bridge().openTerms(p.pluginId)}>{WORDS.terms(p.name)}</button>
                : <blockquote className="setup__terms">{p.terms.text}</blockquote>}
              <label className="setup__check"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} data-setup-terms={p.pluginId} />{WORDS.accept(p.name)}</label>
            </>
          ) : null}
          {/* Where the messages go, read while choosing; once it is on, the row has nothing left to explain. */}
          {p.auth.map((a) => (a.method === "core" && a.help !== undefined && a.state !== "signed-in" ? <p key={`h${a.index}`} className="muted small" data-setup-help={p.pluginId}>{sentence(a.help)}</p> : null))}
          <fieldset className="setup__ways" disabled={!accepted}>
            <ul className="kv ma2-keys">
              {p.auth.map((a) => (
                <SignInRow key={a.index} underName row={{ pluginId: p.pluginId, name: p.name, index: a.index, method: a.method, state: a.state, ...(a.saved !== undefined ? { saved: a.saved } : {}), ...(a.account !== undefined ? { account: a.account } : {}), ...(a.reason !== undefined ? { reason: a.reason } : {}) }} onChanged={props.onChanged} />
              ))}
            </ul>
            {p.auth.map((a) => (a.help !== undefined && a.method !== "core" && a.state !== "signed-in" ? <p key={`h${a.index}`} className="muted small">{sentence(a.help)}</p> : null))}
          </fieldset>
        </div>
      ) : null}
    </li>
  );
}

/** The default is shared. An explicit effort applies to the bot the person starts with. */
function Model(props: { previous?: { row: ModelRow; picked?: string }; setup: SetupRow | undefined; reaskMs: (tries: number) => number; onBack: () => void; onSkip: () => void; onNext: (m: ModelRow, picked?: string) => void }) {
  const [models, setModels] = useState<ModelRow[] | undefined>(undefined);
  const [setup, setSetup] = useState<SetupRow | undefined>(props.setup);
  const [picked, pick] = useState<string>();
  const [value, setValue] = useState("");
  const [why, setWhy] = useState<string | undefined>(undefined);
  // The engine may give no answer now (`waiting`: a busy start, a connection lost for a moment), or list none for a moment: it is
  // asked again, slower each time, for as long as this step is open. No answer is not "no model".
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = (): void => { if (live) timer = setTimeout(() => setTries((n) => n + 1), props.reaskMs(tries)); };
    void Promise.all([bridge().models(), bridge().setup()]).then(([m, s]) => {
      if (!live) return;
      if ("waiting" in m) { again(); return; }
      const ready = m.filter((x) => x.ready);
      if (ready.length === 0) again();
      const st = "waiting" in s ? props.setup : s;
      setModels(ready);
      setSetup(st);
      // This suggestion stays in the picker until Next. Skip doesn't write a model.
      const suggested = st?.providers.map(id => st.recommended?.[id]?.model).find(tag => ready.some(m => m.id === tag));
      const first = st?.default?.model ?? suggested ?? "";
      setValue(ready.some(m => m.id === first) ? first : "");
      if (props.previous?.row.id === first) pick(props.previous.picked);
    }).catch(again);
    return () => { live = false; clearTimeout(timer); };
  }, [tries]);
  const current = models?.find(m => m.id === setup?.default?.model)?.id;
  const row = (id: string | undefined) => models?.find((m) => m.id === id);
  const next = async (): Promise<void> => {
    const m = row(value);
    if (m === undefined) return;
    if (value !== current) {
      const r = await bridge().setDefaultModel(value);
      if (!r.ok) { setWhy(r.why); return; }
    }
    props.onNext(m, picked);
  };
  return (
    <>
      <h1 id="setup-title">{WORDS.modelTitle}</h1>
      <p>{current && (setup?.providers.length ?? 0) > 1 ? windowText("moss.bots.guide.defaultModel", { model: current }) : windowText("moss.bots.newConversationsUseThisModel")}</p>
      {models === undefined ? <p className="muted">{WORDS.loading}</p> : !models.length ? <p className="muted">{WORDS.noModels}</p> :
        <ModelChoice models={models} initial={value} scope="Bot" initialEffort={picked ?? (value === current ? setup?.default?.effort : undefined)}
          onPick={(id, effort) => { setValue(id); pick(effort); setWhy(undefined); }} />}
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

/** Edit the existing MOSS record. A draft can be abandoned without making a second bot. */
function FirstBot(props: { botId?: string; originalName: string; changedFace: boolean; draft: { name: string; look: BotFace };
  onChange(next: { name: string; look: BotFace }): void; effort?: string; onDone(id?: string): void; onSkip(): void; onBack(): void }) {
  const { name, look } = props.draft;
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState(false);
  const save = async () => {
    if (!props.botId || busy || !name.trim()) return;
    setBusy(true);
    try {
      const patch = {
        ...(name.trim() !== props.originalName ? { name: name.trim() } : {}),
        ...(props.changedFace ? { face: look } : {}),
        ...(props.effort ? { effort: props.effort } : {}),
      };
      if (Object.keys(patch).length && !await bridge().editBot(props.botId, patch)) { fail(true); return; }
      props.onDone(props.botId);
    } catch { fail(true); } finally { setBusy(false); }
  };
  return <>
    <h1 id="setup-title">{windowText("moss.bots.giveMeALook")}</h1>
    <input className="ma2-field" aria-label={windowText("moss.bots.botName")} placeholder={windowText("moss.bots.botName")} value={name} maxLength={80}
      onChange={e => props.onChange({ ...props.draft, name: e.target.value })} />
    <FacePicker name={name.trim() || props.originalName} face={look} onPick={face => props.onChange({ name, look: face })} />
    {failed && <p role="alert">{windowText("moss.bots.couldnTSaveTheLookCheckThe")}</p>}
    <Actions {...props} next={{ label: windowText("moss.bots.startChatting"), disabled: busy || !name.trim() || !props.botId, run: save, data: "start" }} />
  </>;
}

function Join(props: { pairing?: PairingRow; onBack(): void; onSkip(): void; onJoined(): void }) {
  const field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState<string>();
  const pairing = props.pairing;
  /** One that is still going: an ended one leaves the field for the next code. */
  const going = pairing !== undefined && pairing.ended === undefined && pairing.joined !== true;
  const [started, setStarted] = useState(false);
  const joined = started && pairing?.joined === true;
  useEffect(() => { if (joined) props.onJoined(); }, [joined]);
  const join = async () => {
    const input = field.current;
    if (!input || !input.value.trim() || busy) return;
    setBusy(true);
    fail(undefined);
    try {
      const asked = bridge().pairJoin(input.value.trim());
      input.value = "";
      const result = await asked;
      if (result.ok) setStarted(true); else fail(result.why);
    } catch { fail(windowText("moss.bots.couldnTJoinCheckTheCodeOr")); } finally { setBusy(false); }
  };
  const cancel = () => { if (pairing && !joined) void bridge().pairCancel(); };
  return <>
    <h1 id="setup-title">{joined ? windowText("moss.bots.welcomeBack") : windowText("moss.bots.joinYourEnvironments")}</h1>
    <p>{windowText("moss.bots.botsEligibleKeysAndSupportedSignIns")}</p>
    {!going && !joined ? <>
      <p>{windowText("moss.bots.onYourOtherEnvironmentOpenSettingsDevices")}</p>
      <input ref={field} type="password" autoComplete="off" maxLength={4096} aria-label={windowText("moss.bots.pairingCode")} placeholder={windowText("moss.bots.pairingCode")}
        className="ma2-field" onKeyDown={e => { if (e.key === "Enter") void join(); }} />
      {failed !== undefined ? <p role="alert">{failed}</p>
        : started && pairing?.ended !== undefined ? <p role="status">{windowText("moss.bots.pairingStoppedTryANewCode")}</p> : null}
    </> : <div role="status">{joined ? windowText("moss.bots.checkThisEnvironmentSSetupAsYour") : pairing?.joining ? <>
        <p>{windowText("moss.bots.pairCheck", { peer: pairing.peerName ?? windowText("moss.bots.theOtherEnvironment") })}</p>
        <ol className="day-words">{pairing.words?.map((word, i) => <li key={i}>{word}</li>)}</ol>
      </> : windowText("moss.bots.finishOrCancelTheCurrentPairingIn")}</div>}
    <Actions onBack={() => { cancel(); props.onBack(); }} onSkip={() => { cancel(); props.onSkip(); }}
      next={{ label: going ? windowText("moss.bots.cancel") : windowText("moss.bots.join"), disabled: busy || joined, run: going ? cancel : join, data: "join" }} />
  </>;
}
