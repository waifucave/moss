// Calls about one thing take effect in the order they came. A connection's calls all begin as they arrive (ipc/server.ts), and most take effect at once,
// or hold their own order (a file's pieces, the engine's own files, what waits in a conversation). Those that wait for something first, each for
// as long as it takes, stand here in line: by the thing they are about, never by the connection. A new call that waits before its effect needs a line in `LINES`.
import { AGENTS_METHODS, APP_METHODS, BOTS_METHODS, COMPUTERS_METHODS, PLUGINS_METHODS, SESSIONS_METHODS, SETTINGS_LIST_METHODS } from "@waifucave/moss-protocol";
import { mainSessionIdFor } from "../sessions/ids";

const S = SESSIONS_METHODS, A = AGENTS_METHODS;

export interface Place {
  /** The thing. */
  of: string;
  /** The next in line waits only until this one has begun, which is all its effect needs; otherwise until it is answered. */
  brief?: true;
}
export interface Standing {
  at: readonly Place[];
  /** How long it stands in line, at most: what hangs (a program that doesn't answer, a card nobody presses) never keeps the next one for good. */
  ms?: number;
  /** A message: the next in line waits until it stands in the conversation, not for its answer. */
  says?: true;
}

const LONG_MS = 10_000;
/** A message waits longer for the one before it, whose files may take their time; one whose file never comes (a folder of a drive that is gone) doesn't keep the rest. */
const SAID_MS = 60_000;
/** A stop, and a level, wait for what was just said to the session, but hardly for one that takes its time (a big file on its way). */
const SHORT_MS = 1_000;

type Of = (p: Record<string, unknown>) => Standing | undefined;
const low = (v: unknown): string => String(v).toLowerCase();
const session = (id: unknown, more: Partial<Place> = {}): Place => ({ of: `session ${String(id)}`, ...more });
const by = (what: string, key: string): Of => (p) => ({ at: [{ of: `${what} ${String(p[key])}` }], ms: LONG_MS });
/** It takes effect as it begins: it stands behind what was said to the session before it, and keeps nobody. */
const began = (key: string, ms = LONG_MS): Of => (p) => ({ at: [session(p[key], { brief: true })], ms });
/** The same, and two of its kind one after another: each is asked of the session's agent, or reads what the other writes. */
const kind = (what: string): Of => (p) => ({ at: [session(p["id"], { brief: true }), { of: `${what} ${String(p["id"])}` }], ms: LONG_MS });

const FILE_CALLS: Readonly<Record<string, "writes" | "reads">> = { "files.write": "writes", "files.remove": "writes", "files.readText": "reads", "files.readBytes": "reads", "files.stat": "reads" };

const LINES: Readonly<Record<string, Of>> = {
  // ---- what is said to a session, and what stops or changes it ----
  [S.sessionSend.name]: (p) => ({ at: [session(p["id"])], ms: SAID_MS, says: true }),
  [APP_METHODS.userSend.name]: (p) => {
    const to = (p["to"] ?? {}) as { bot?: string; session?: string }, id = to.bot !== undefined ? mainSessionIdFor(to.bot) : to.session;
    // (To a plugin's own target it reaches the plugin at once.)
    return id === undefined ? undefined : { at: [session(id)], ms: SAID_MS, says: true };
  },
  [S.sessionInterrupt.name]: began("id", SHORT_MS),
  // (A message right after it takes the session up again, once it has stopped.)
  [S.sessionStop.name]: (p) => ({ at: [session(p["id"])], ms: SHORT_MS }),
  [S.sessionGoBack.name]: (p) => ({ at: [session(p["id"])], ms: LONG_MS }),
  [S.sessionTakeBack.name]: began("id"),
  [S.sessionSendWaiting.name]: began("id"),
  [S.sessionResend.name]: began("session"),
  [S.sessionSetLevel.name]: began("id", SHORT_MS),
  [S.sessionSetStyle.name]: began("id"),
  [S.sessionSetManyAgents.name]: began("id"),
  [S.sessionSetCompactAt.name]: began("id"),
  [S.sessionSetModel.name]: kind("model"),
  [S.sessionSetConfig.name]: kind("option"),
  [S.sessionAddFolder.name]: kind("folders"),
  [S.sessionRemoveFolder.name]: kind("folders"),
  [S.sessionChangeFolder.name]: kind("folders"),
  [A.projectTell.name]: by("project", "id"),
  [A.projectMoveSession.name]: by("placed", "session"),
  // ---- settings ----
  [SETTINGS_LIST_METHODS.settingsSet.name]: (p) => ({ at: [{ of: `setting ${low(p["computer"])} ${String(p["id"])}` }], ms: LONG_MS }),
  [PLUGINS_METHODS.pluginSettingsSet.name]: (p) => ({ at: [{ of: `plugin setting ${String(p["id"])} ${String(p["key"])}` }], ms: LONG_MS }),
  [PLUGINS_METHODS.pluginSetEnabled.name]: (p) => ({ at: [{ of: `plugin ${low(p["computer"] ?? "")} ${String(p["id"])}` }], ms: LONG_MS }),
  [S.modelsSetDefault.name]: () => ({ at: [{ of: "default model" }], ms: LONG_MS }),
  [COMPUTERS_METHODS.computerSetLevel.name]: (p) => ({ at: [{ of: `level ${low(p["name"])}` }], ms: SHORT_MS }),
  // ---- a panel's file: saved twice, or saved and read again ----
  [PLUGINS_METHODS.pluginLayerCall.name]: (p) => {
    const file = (p["args"] as unknown[] | undefined)?.[0], kind = FILE_CALLS[String(p["call"])];
    return kind === undefined || typeof file !== "string" ? undefined : { at: [{ of: `file ${file}`, ...(kind === "reads" ? { brief: true as const } : {}) }], ms: LONG_MS };
  },
  // ---- bots and routines ----
  [BOTS_METHODS.botEdit.name]: by("bot", "id"),
  [S.botSetUserLayer.name]: by("bot", "id"),
  [BOTS_METHODS.botInstructionsSet.name]: by("bot", "id"),
  [S.routineEdit.name]: by("routine", "id"), [S.routineRemove.name]: by("routine", "id"),
  [S.routineRunNow.name]: by("routine", "id"),
  [A.codeRoutineEdit.name]: by("routine", "id"),
  [A.codeRoutineRunNow.name]: by("routine", "id"),
  [A.codeRoutineDelete.name]: by("routine", "id"),
};

/** Where a call stands in line; undefined for one that needs none. */
export const standing = (method: string, params: unknown): Standing | undefined => LINES[method]?.((params ?? {}) as Record<string, unknown>);

/** What a call says of itself as it goes: that it has begun (`brief` places are free), and that what it says stands (all are). */
export interface Goes { begun(): void; stands(): void }

/** The lines, one for each thing something is being done to. */
export class InOrder {
  readonly #last = new Map<string, Promise<void>>();

  /** Runs `job` once what stands before it is through; at once, before this returns, where nothing does. */
  run<T>({ at, ms = LONG_MS }: Standing, job: (goes: Goes) => Promise<T>): Promise<T> {
    const before = at.flatMap((p) => this.#last.get(p.of) ?? []);
    const free = at.map((p) => {
      const ahead = this.#last.get(p.of);
      let done!: (v?: Promise<void>) => void;
      const mine = new Promise<void>((r) => { done = r as typeof done; });
      const leave = (): void => { if (this.#last.get(p.of) === mine) this.#last.delete(p.of); };
      this.#last.set(p.of, mine);
      // (A brief one that went on while what was ahead of it still wasn't through: the next one still stands behind that.)
      const go = (): void => { if (p.brief !== true || ahead === undefined) { leave(); done(); } else { done(ahead); void mine.then(leave); } };
      return { brief: p.brief === true, go };
    });
    const goes: Goes = { begun: () => { for (const f of free) if (f.brief) f.go(); }, stands: () => { for (const f of free) f.go(); } };
    const run = async (): Promise<T> => { try { return await job(goes); } finally { goes.stands(); } };
    return before.length === 0 ? run() : passed(before, ms).then(run);
  }
}

/** Resolves once all are through, or after `ms`. */
async function passed(before: Promise<void>[], ms: number): Promise<void> {
  let late: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all(before), new Promise<void>((r) => { late = setTimeout(r, ms); })]);
  clearTimeout(late);
}
