// Who may change a setting of the one settings list, and how (G1). The one place that decides it: the list's reads say
// each entry's `change` for the caller with `changeFor`, and `settings.set` asks `refusalOf` before it calls the handler
// that owns the value.
//
// The callers are the person's own four places: the app on this environment, the person's terminal on it (the `cli`
// role as the user), a paired phone (the `remote` role, directly or through the environment it is paired with), and
// another of the person's environments over the link, for a press made there. A bot's or agent's session, a plugin (its
// layer or its host half), the core itself and the web companion are never callers (`settingsCallerOf` gives null).
//
// An entry's own class is the owning environment's and the same for every caller:
//   open   any of the four may change it;
//   here   only the app or the terminal on the environment it belongs to (a macOS permission, Windows' sandbox setup,
//          autostart); everywhere else it shows its state and its `hereLine`;
//   level  an environment's approval level: lowering needs nothing; a raise needs the person's one plain confirmation
//          on the device where they pressed (`confirmed: true`), except from the person's terminal on that environment;
//   no     shown, never changed through the list.
import { type Caller, type Level, type MossRole, levelAbove } from "@waifucave/moss-protocol";

export type EntryClass = "open" | "here" | "level" | "no";
/** What an entry says to one caller: change it at once, after one confirmation, only on its own environment, or never. */
export type Change = "yes" | "confirm" | "here" | "no";

export type SettingsCaller =
  /** The app on this environment: a window of MOSS or MOSS Code, as the person. */
  | { kind: "app" }
  /** The person's own terminal on this environment (a `cli` connection the caller check found to be the user). */
  | { kind: "cli" }
  /** A paired phone, on its own link here or through the environment it is paired with. */
  | { kind: "phone"; device: string }
  /** Another of the person's environments, for the person's press there. */
  | { kind: "peer"; device: string };

/** The settings caller a connection's resolved caller is, or null when it may never read or change the list. The caller
 *  check (auth/moss-caller.ts) has already decided `user` against `session`: a `cli` inside a bot's sandbox is a session. */
export function settingsCallerOf(role: MossRole, caller: Caller): SettingsCaller | null {
  if (caller.kind !== "user") return null;
  if (role === "app" && caller.client === "app") return { kind: "app" };
  if (role === "cli" && caller.client === "cli") return { kind: "cli" };
  if (role === "remote" && (caller.client === "ios" || caller.client === "android") && caller.device !== undefined) return { kind: "phone", device: caller.device };
  return null;
}

/** Whether the caller is on the environment that owns the entry (the app or the person's terminal there). */
const onThisEnvironment = (c: SettingsCaller): boolean => c.kind === "app" || c.kind === "cli";

/** The entry's `change` for this caller. */
export function changeFor(cls: EntryClass, caller: SettingsCaller): Change {
  switch (cls) {
    case "no":
      return "no";
    case "here":
      return onThisEnvironment(caller) ? "yes" : "here";
    case "level":
      return caller.kind === "cli" ? "yes" : "confirm";
    case "open":
      return "yes";
  }
}

/** What a level change is, for the raise rule: the level now and the one asked for. */
export interface LevelMove {
  from: Level;
  to: Level;
}

/** Why `settings.set` refuses this change for this caller, or null when the owning handler may run it. `hereLine` is the
 *  entry's own "Do this on <Name>" line, given back as the refusal for a `here` entry changed from elsewhere. */
export function refusalOf(
  cls: EntryClass,
  caller: SettingsCaller,
  opts: { confirmed?: boolean; level?: LevelMove; hereLine?: string; title: string },
): string | null {
  switch (changeFor(cls, caller)) {
    case "no":
      return `${opts.title} can't be changed from Settings`;
    case "here":
      return opts.hereLine ?? `${opts.title} can only be changed on its own environment`;
    case "yes":
      return null;
    case "confirm": {
      // Only a raise asks for the confirmation; lowering, or choosing the level it has, needs nothing.
      const raise = opts.level !== undefined && levelAbove(opts.level.to, opts.level.from);
      if (!raise || opts.confirmed === true) return null;
      return `raising ${opts.title} needs your confirmation on this device first`;
    }
  }
}
