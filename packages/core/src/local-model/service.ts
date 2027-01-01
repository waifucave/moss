// THE LOCAL MODEL (2026-12-22, the owner: "add a default local model engine … for bots and moss agent if nothing is set
// or user has no wifi"). One per engine: it owns the agent SDK's local engine and the door every session on it shares, so
// there is never a second copy of the model, however many bots run on it.
//
//   * The engine's files are the build's own (`where.ts`, scripts/local-model.ts). A build without them has no local model, and says
//     so where it is asked. The model's files are fetched once and kept in the home (`files.ts`); until they are here the state is `coming`.
//   * On by default; the person turns it off in Settings (`localModel.enabled: false`), live: what runs is stopped at once.
//   * Nothing is loaded until a turn needs it, and it is let go a few minutes after the last one. The open door is a
//     listening socket and does nothing by itself.
//   * A computer with too little memory never tries: the state says why, in words for the person.
//   * What is written to it stays here: the engine listens on this computer alone and is told to stay offline.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ContractError } from "../contracts/common";
import type { PlatformFetch } from "../plugin-host/pinned-fetch";
import { LOCAL_PROVIDER_ID, setLocalModel, setLocalModelNotHere, type LocalModelPresence } from "./address";
import type { ModelFilesChoice } from "./files-choice";
import { ModelFiles, type ModelFilesOptions, type ModelFilesState, type WholeModel } from "./files";
import { loads } from "./loading";
import { MOSS_LOCAL_MODEL, type LocalModelFacts } from "./model";
import { whyNotNow } from "./moment";
import { attachedPicture } from "./pictures";
import { clearReading, readingDir, setForgetting } from "./reading";
import { localSent } from "./sent";
import { EngineStarts } from "./starts";
import { localModelFolders, modelFilesOf } from "./where";
import { computerMemory, createLocalEngine, LOCAL_ENGINE, LOCAL_ENGINE_IDLE_MS, LocalEngineError, localModelCatalog, memoryRefusal, openLocalEngineDoor, type LocalEngine, type LocalEngineDoor, type LocalEngineOptions } from "@waifucave/clover-provider-runtime";

export type LocalModelState =
  /** Here, and on. */
  | { state: "ready"; model: string; name: string }
  /** On, and its files aren't here yet. */
  | { state: "coming"; model: string; name: string }
  /** The person turned it off. */
  | { state: "off"; model: string; name: string }
  /** This computer can't run it, or this build has none. */
  | { state: "unavailable"; reason: string; model?: string; name?: string };

/** Where the model's files stand, in a sentence for the person. */
export function notHereText(s: ModelFilesState): string | undefined {
  switch (s.at) {
    case "here": return undefined;
    case "paused": return "The local model isn't on this environment yet: its download is paused.";
    case "removed": return "The local model isn't on this environment. It can be downloaded in Settings, under Models.";
    case "stopped": return `The local model isn't on this environment yet. ${s.why}`;
    case "waiting": return `The local model isn't on this environment yet. ${s.why ?? "MOSS downloads it by itself in a few minutes."}`;
    case "coming": return "The local model isn't on this environment yet: MOSS is downloading it.";
  }
}

/** Said to the turn that finds them gone, before MOSS has looked where they are now. */
export const FILES_GONE_TEXT = "The local model's files were moved or deleted. MOSS is looking for them: try again in a moment.";

export interface LocalModelServiceOptions {
  /** The staged folder; default where a build or an installed app has it (`where.ts`; none under plain Bun). */
  dir?: string;
  /** The MOSS home: the model's files and the engine's own small record go into its run folder. */
  home: string;
  /** The person's switch, read live. */
  enabled(): boolean;
  /** What they chose for its files, read live (`files.ts`). */
  choice?(): ModelFilesChoice | undefined;
  /** Something the person waits for is running: nothing is fetched beside it, and no model is swapped. */
  busy?(): boolean;
  /** What a client shows of it moved: its files are a step further, or here. */
  changed?(): void;
  log?(line: string): void;
  /** Test seams: the model, how its files are fetched, and the SDK's engine. */
  model?: LocalModelFacts;
  files?: Partial<Pick<ModelFilesOptions, "conditions" | "free" | "waits" | "limits">> & { fetch?: PlatformFetch };
  engine?: Partial<Pick<LocalEngineOptions, "launch" | "memory" | "idleMs">>;
}

const SERVER = process.platform === "win32" ? `${LOCAL_ENGINE.executable}.exe` : LOCAL_ENGINE.executable;
const SWAP_MS = 10_000;
/** Until the turn that found the files gone has its answer: the door it came through closes with the look for them. */
const ANSWERED_MS = 200;
/** How soon an engine whose program is gone is looked for again, then less often: an app being replaced is back in seconds, a moved one when it is opened. */
const FIND_AGAIN_MS = [2_000, 5_000, 15_000, 60_000];
/** How often an engine that ended while it answered is started again for what asks on: a start reads the whole model. */
const STARTS_MOST = 3;
export const NOT_STARTED_TEXT = "The local model couldn't start on this computer.";

export class LocalModelService {
  readonly #o: LocalModelServiceOptions;
  readonly #model: LocalModelFacts;
  readonly #files: ModelFiles;
  /** The program that runs the model, in a build or an app here. */
  #server: string | undefined;
  #running: WholeModel | undefined;
  #engine: LocalEngine | undefined;
  #starts: EngineStarts | undefined;
  #door: LocalEngineDoor | undefined;
  #catalog: Pick<LocalModelPresence, "catalog" | "file"> | undefined;
  #applying: Promise<void> = Promise.resolve();
  #closed = false;
  #looking: Promise<void> | undefined;
  #swap: ReturnType<typeof setTimeout> | undefined;
  /** The program was here and is gone: looked for by itself, as nothing else would open the door again. */
  #seek: ReturnType<typeof setTimeout> | undefined;
  #sought = 0;
  #had = false;
  /** A first look has ended: until then, that nothing was found says nothing about the build. */
  #looked = false;

  constructor(o: LocalModelServiceOptions) {
    this.#o = o;
    this.#model = o.model ?? MOSS_LOCAL_MODEL;
    this.#files = new ModelFiles({
      home: o.home, model: this.#model, others: () => this.#folders(),
      wanted: () => !this.#closed && this.#server !== undefined && o.enabled() && this.#refusal()?.lasting !== true,
      choice: () => o.choice?.(), busy: () => o.busy?.() === true, conditions: () => whyNotNow(),
      changed: () => this.#moved(), ...(o.log === undefined ? {} : { log: o.log }), ...o.files,
    });
    // An engine that crashed left what it kept: every session on the local model begins anew, so it is of no use.
    clearReading(o.home);
    void this.#look();
  }

  #folders(): string[] { return this.#o.dir !== undefined ? [this.#o.dir] : localModelFolders(this.#o.home); }

  #refusal(): ReturnType<LocalEngine["refusal"]> {
    return this.#engine !== undefined ? this.#engine.refusal() : memoryRefusal(this.#model, (this.#o.engine?.memory ?? computerMemory)());
  }

  /** Looks for the files off the event loop, one look at a time, until they are found (an app installed after the engine started brings
   *  them). `state` never waits for the disk: one read of the list of files held the engine for 9.3 s on a busy Windows computer. */
  #look(): Promise<void> {
    if (this.#engine !== undefined || this.#closed) return Promise.resolve();
    return (this.#looking ??= this.#find().catch(() => undefined).finally(() => { this.#looked = true; this.#looking = undefined; }));
  }

  async #program(): Promise<string | undefined> {
    for (const dir of this.#folders()) {
      const server = join(dir, "engine", SERVER);
      if (await stat(server).then((s) => s.isFile(), () => false)) return server;
    }
    return undefined;
  }

  async #find(): Promise<void> {
    const o = this.#o;
    // What was found before stands until this look has ended: meanwhile Settings has its rows, and a download goes on.
    const server = await this.#program();
    this.#server = server;
    if (server === undefined) return;
    this.#had = true;
    const m = await this.#files.whole();
    if (m === undefined) return;
    const stateDir = join(o.home, "run");
    try { mkdirSync(stateDir, { recursive: true }); } catch { /* without it a crash's leftover lets the model go by itself */ }
    setForgetting((chat) => this.#engine?.forget(chat));
    this.#running = m;
    const starts = new EngineStarts(STARTS_MOST, o.engine?.idleMs ?? LOCAL_ENGINE_IDLE_MS);
    const launch = o.engine?.launch ?? ((args: string[], env: Record<string, string>) => spawn(server, args, { cwd: dirname(server), env, stdio: ["ignore", "ignore", "pipe"], windowsHide: true }));
    this.#starts = starts;
    this.#engine = createLocalEngine({
      files: { server, model: m.model, weights: m.weights, ...(m.vision === undefined ? {} : { vision: m.vision }) },
      stateDir, reading: { dir: readingDir(o.home) }, ...(o.log === undefined ? {} : { log: o.log }), ...o.engine,
      launch: (args, env) => starts.start(() => launch(args, env)),
    });
  }

  state(): LocalModelState {
    if (this.#server === undefined || !this.#looked) {
      const looked = this.#looked;
      void this.#look();
      return { state: "unavailable", reason: looked ? "This build of MOSS has no local model." : "MOSS is still starting." };
    }
    const model = this.#engine?.model ?? this.#model;
    const named = { model: `${LOCAL_PROVIDER_ID}/${model.id}`, name: model.displayName };
    const no = this.#refusal();
    if (no?.lasting === true) return { state: "unavailable", reason: no.reason, ...named };
    return { state: !this.#o.enabled() ? "off" : this.#engine !== undefined ? "ready" : "coming", ...named };
  }

  /** Where its files stand; undefined where this build or this computer has no use for them. One that runs from an app here is here. */
  files(): ModelFilesState | undefined {
    if (this.state().state === "unavailable") return undefined;
    const s = this.#files.state();
    return s.at === "here" || ("beside" in s && s.beside === true) || this.#engine === undefined ? s : { at: "here", total: s.total };
  }

  /** Whether what the engine starts from is where it was. A person may have moved the app or cleared the folder. */
  async #stands(): Promise<boolean> {
    const m = this.#running;
    if (m === undefined || this.#server === undefined) return false;
    const has = (path: string, bytes?: number): Promise<boolean> => stat(path).then((s) => s.isFile() && (bytes === undefined || s.size === bytes), () => false);
    for (const [path, bytes] of [[this.#server], ...modelFilesOf(m.model).map((f) => [join(m.dir, f.name), f.bytes] as const)] as const) if (!(await has(path, bytes))) return false;
    return true;
  }

  /** The engine as the door has it. A session asks again by itself for minutes where it hears of no reason, and each time the model would be loaded anew, so
   *  what won't change is said as such at once: files that are gone (and are looked for, with no restart), a program that this system doesn't start, and an
   *  engine that keeps ending while it answers. */
  #startable(engine: LocalEngine): LocalEngine {
    const starts = this.#starts!;
    return {
      ...engine,
      acquire: async (signal, chat) => {
        try { starts.asks(chat); } catch (err) { starts.told(chat); throw err; }
        if (engine.state() !== "off" || await this.#stands()) {
          const over = chat === undefined ? undefined : loads(chat, () => engine.state() === "ready");
          try {
            const lease = await engine.acquire(signal, chat);
            starts.has();
            return { ...lease, release: (tokens) => { if (signal?.aborted !== true) starts.over(chat, tokens !== undefined); lease.release(tokens); } };
          } catch (err) {
            if (err instanceof LocalEngineError && err.code === "stopped") starts.told(chat);
            if (err instanceof LocalEngineError || signal?.aborted === true) throw err;
            this.#o.log?.(`the local model's engine wasn't started: ${err instanceof Error ? err.message : String(err)}`);
            throw new LocalEngineError("start-failed", NOT_STARTED_TEXT);
          } finally {
            over?.();
          }
        }
        setTimeout(() => { if (this.#engine === engine) void this.apply().then(() => this.#o.changed?.()); }, ANSWERED_MS).unref?.();
        throw new LocalEngineError("not-installed", FILES_GONE_TEXT);
      },
    };
  }

  /** The person's word on the files, once the choice is written: fetch them now, stop, let them go, or fetch them anew (`again`), beside the ones that are
   *  here and answer meanwhile. With no room for both it is refused in words, until he says that the old ones may go first (`first`). `keep`: the ones here
   *  stay after all. */
  async filesAre(what: "on" | "paused" | "removed" | "again" | "keep", first = false): Promise<void> {
    let why: string | undefined;
    await this.#next(async () => {
      if (what === "keep") await this.#files.keep();
      if (what === "again") {
        const now = this.#files.state(), here = now.at === "here" || ("beside" in now && now.beside === true);
        // An earlier build's model can be running while this build's files are still coming.
        // Resume those files in their own folder, leaving the working model in place.
        const how = here ? await this.#files.again(first) : "beside";
        if (typeof how === "object") { why = how.why; return; }
        if (how === "first") await this.#gone();
      }
      await this.#applyNow();
      this.#files.follow(what === "on" || what === "again");
    });
    if (why !== undefined) throw new ContractError("refused", why);
  }

  async #gone(): Promise<void> {
    await this.#letGo();
    await this.#files.remove();
  }

  /** A step of the files: told on, and when they are whole they are what runs. */
  #moved(): void {
    if (this.#closed) return;
    const whole = this.#files.state().at === "here";
    if (whole && (this.#running === undefined || !this.#files.runs(this.#running))) {
      clearTimeout(this.#swap);
      // Never under a turn on the model before it, or on the same one in an app's folder.
      if (this.#engine !== undefined && this.#o.busy?.() === true) { this.#swap = setTimeout(() => this.#moved(), SWAP_MS); this.#swap.unref?.(); return; }
      void this.#next(async () => {
        await this.#letGo();
        await this.#applyNow();
        if (this.#running !== undefined && this.#files.runs(this.#running)) await this.#files.clearOlder();
      }).then(() => this.#o.changed?.());
      return;
    }
    if (this.#engine === undefined) this.#tell();
    this.#o.changed?.();
  }

  #tell(): void {
    setLocalModelNotHere(!this.#closed && this.state().state === "coming" ? notHereText(this.#files.state()) : undefined);
  }

  async #letGo(): Promise<void> {
    setLocalModel(undefined);
    const door = this.#door, engine = this.#engine;
    this.#door = undefined;
    this.#engine = undefined;
    this.#running = undefined;
    this.#catalog = undefined;
    await door?.close();
    await engine?.stop();
    engine?.forgetAll();
  }

  #next(step: () => Promise<void>): Promise<void> {
    this.#applying = this.#applying.then(step).catch((err: unknown) => {
      this.#o.log?.(`the local model's door didn't open: ${err instanceof Error ? err.message : String(err)}`);
      setLocalModel(undefined);
    });
    return this.#applying;
  }

  /** Makes what runs follow the person's switch: the door opened, or everything stopped. Called at the start and at each
   *  settings change; one at a time, the last word winning. */
  apply(): Promise<void> { return this.#next(() => this.#applyNow()); }

  async #applyNow(): Promise<void> {
    if (this.#o.choice?.() === "removed") await this.#gone();
    // One already under way may have looked before what this step is about.
    await this.#looking;
    if (this.#engine?.state() === "off" && !(await this.#stands())) {
      this.#o.log?.("the local model's files aren't where they were: they are looked for");
      // Theirs first: what Settings says of them is right as soon as the engine is gone.
      await this.#files.whole();
      await this.#letGo();
    }
    await this.#look();
    this.#files.follow();
    this.#tell();
    this.#findAgain();
    const now = this.state();
    if (this.#closed || now.state !== "ready") {
      setLocalModel(undefined);
      const door = this.#door;
      this.#door = undefined;
      await door?.close();
      await this.#engine?.stop();
      this.#engine?.forgetAll();
      return;
    }
    // (`sent`: an SDK before 0.0.172 doesn't know it, and never calls it.)
    const hears = { picture: attachedPicture, sent: localSent };
    this.#door ??= await openLocalEngineDoor(this.#startable(this.#engine!), hears);
    this.#catalog ??= this.#describe(this.#engine!);
    setLocalModel({ model: now.model, name: now.name, baseUrl: this.#door.baseUrl, addressOf: this.#door.addressOf, ...this.#catalog });
  }

  #findAgain(): void {
    clearTimeout(this.#seek);
    if (this.#server !== undefined || !this.#had || this.#closed) { this.#sought = 0; return; }
    this.#seek = setTimeout(() => void this.apply().then(() => { if (this.#server !== undefined) this.#o.changed?.(); }), FIND_AGAIN_MS[Math.min(this.#sought++, FIND_AGAIN_MS.length - 1)]!);
    this.#seek.unref?.();
  }

  /** What the model is, written where its sessions read it (`Options.modelProviders`): the engine's own run folder. */
  #describe(engine: LocalEngine): Pick<LocalModelPresence, "catalog" | "file"> {
    const catalog = localModelCatalog(engine.model);
    const text = JSON.stringify(catalog);
    const path = join(this.#o.home, "run", "local-model-catalog.json");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode: 0o600 });
    return { catalog, file: { path, sha256: createHash("sha256").update(text).digest("hex") } };
  }

  /** The engine is ending. */
  close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#swap);
    clearTimeout(this.#seek);
    return this.#files.close().then(() => this.apply());
  }
}
