// THE LOCAL MODEL (2026-12-22, the owner: "add a default local model engine … for bots and moss agent if nothing is set
// or user has no wifi"). One per engine: it owns the agent SDK's local engine and the door every session on it shares, so
// there is never a second copy of the model, however many bots run on it.
//
//   * The files are the build's own (`where.ts`, scripts/local-model.ts). A build without them has no local model, and says
//     so where it is asked.
//   * On by default; the person turns it off in Settings (`localModel.enabled: false`), live: what runs is stopped at once.
//   * Nothing is loaded until a turn needs it, and it is let go a few minutes after the last one. The open door is a
//     listening socket and does nothing by itself.
//   * A computer with too little memory never tries: the state says why, in words for the person.
//   * What is written to it stays here: the engine listens on this computer alone and is told to stay offline.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LOCAL_PROVIDER_ID, setLocalModel, type LocalModelPresence } from "./address";
import { attachedPicture } from "./pictures";
import { clearReading, readingDir, setForgetting } from "./reading";
import { localModelFolders } from "./where";
import { localEngineSdk, type LocalEngine, type LocalEngineDoor, type LocalEngineOptions } from "./sdk";

export type LocalModelState =
  /** Here, and on. */
  | { state: "ready"; model: string; name: string }
  /** The person turned it off. */
  | { state: "off"; model: string; name: string }
  /** This computer can't run it, or this build has none. */
  | { state: "unavailable"; reason: string; model?: string; name?: string };

export interface LocalModelServiceOptions {
  /** The staged folder; default where a build or an installed app has it (`where.ts`; none under plain Bun). */
  dir?: string;
  /** The MOSS home: the engine's own small record goes into its run folder. */
  home: string;
  /** The person's switch, read live. */
  enabled(): boolean;
  log?(line: string): void;
  /** Test seams for the SDK's engine. */
  engine?: Partial<Pick<LocalEngineOptions, "launch" | "memory" | "idleMs">>;
}

export class LocalModelService {
  readonly #o: LocalModelServiceOptions;
  #engine: LocalEngine | undefined;
  #door: LocalEngineDoor | undefined;
  #catalog: Pick<LocalModelPresence, "catalog" | "file"> | undefined;
  #applying: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(o: LocalModelServiceOptions) {
    this.#o = o;
    // An engine that crashed left what it kept: every session on the local model begins anew, so it is of no use.
    clearReading(o.home);
    this.#find();
  }

  /** The engine over the files, once they are found (an app installed after the engine started brings them). */
  #find(): LocalEngine | undefined {
    if (this.#engine !== undefined) return this.#engine;
    const sdk = localEngineSdk();
    if (sdk === undefined) return undefined;
    const o = this.#o;
    for (const dir of o.dir !== undefined ? [o.dir] : localModelFolders(o.home)) {
      const files = sdk.readLocalEngineFiles(dir);
      if (files === undefined) continue;
      const stateDir = join(o.home, "run");
      try { mkdirSync(stateDir, { recursive: true }); } catch { /* without it a crash's leftover lets the model go by itself */ }
      setForgetting((chat) => this.#engine?.forget(chat));
      return (this.#engine = sdk.createLocalEngine({ files, stateDir, reading: { dir: readingDir(o.home) }, ...(o.log === undefined ? {} : { log: o.log }), ...o.engine }));
    }
    return undefined;
  }

  state(): LocalModelState {
    const engine = this.#find();
    if (engine === undefined) return { state: "unavailable", reason: "This build of MOSS has no local model." };
    const named = { model: `${LOCAL_PROVIDER_ID}/${engine.model.id}`, name: engine.model.displayName };
    const no = engine.refusal();
    if (no?.lasting === true) return { state: "unavailable", reason: no.reason, ...named };
    return { state: this.#o.enabled() ? "ready" : "off", ...named };
  }

  /** Makes what runs follow the person's switch: the door opened, or everything stopped. Called at the start and at each
   *  settings change; one at a time, the last word winning. */
  apply(): Promise<void> {
    this.#applying = this.#applying.then(() => this.#applyNow()).catch((err: unknown) => {
      this.#o.log?.(`the local model's door didn't open: ${err instanceof Error ? err.message : String(err)}`);
      setLocalModel(undefined);
    });
    return this.#applying;
  }

  async #applyNow(): Promise<void> {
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
    this.#door ??= await localEngineSdk()!.openLocalEngineDoor(this.#engine!, { picture: attachedPicture });
    this.#catalog ??= this.#describe(this.#engine!);
    setLocalModel({ model: now.model, name: now.name, baseUrl: this.#door.baseUrl, addressOf: this.#door.addressOf, ...this.#catalog });
  }

  /** What the model is, written where its sessions read it (`Options.modelProviders`): the engine's own run folder. */
  #describe(engine: LocalEngine): Pick<LocalModelPresence, "catalog" | "file"> {
    const catalog = localEngineSdk()!.localModelCatalog(engine.model);
    const text = JSON.stringify(catalog);
    const path = join(this.#o.home, "run", "local-model-catalog.json");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode: 0o600 });
    return { catalog, file: { path, sha256: createHash("sha256").update(text).digest("hex") } };
  }

  /** The engine is ending. */
  close(): Promise<void> {
    this.#closed = true;
    return this.apply();
  }
}
