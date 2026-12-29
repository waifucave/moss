// The user's UI choices (`ui.settings`, `ui.set`, spec §5.5), which the app's plugin runtime applies: picks, list
// orders, themes, overrides, language, appearance, text size. Kept in `<home>/settings/ui.json` (a fenced folder),
// written whole through a temp file; each change is `ui_settings_changed` to the app.
//
// * From the app (the user) or the bundled `moss` tree's layer it applies; from any other layer it would be a card
//   (§5.5), which waits for the approval broker (C-M3): refused with why.
// * Token overrides pass the same check as any theme's (`isValueForToken`). CSS overrides need the theme cleaner,
//   which isn't on main: refused with why, so nothing uncleaned reaches the user's layer.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode, queuedText, queueFileWrite } from "../file-writes";
import { isValueForToken } from "@waifucave/moss-plugin-sdk";
import { APP_EVENTS, APP_METHODS, UiSettings } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { handler, type MethodHandler } from "../rpc/handler";

const EMPTY: UiSettings = { picks: [], lists: [] };

export function uiSettingsFile(home: string): string {
  return join(home, "settings", "ui.json");
}

/** The file's text; a change not yet on disk is read from its queued text (`file-writes.ts`). */
function uiText(home: string): string | Uint8Array | undefined {
  const file = uiSettingsFile(home), queued = queuedText(file);
  if (queued !== undefined) return queued.text;
  try { return readFileSync(file, "utf8"); } catch { return undefined; }
}

export function readUiSettings(home: string): UiSettings {
  return parseUiSettings(uiText(home));
}

/** The file's document as it stands, or nothing of it. */
function uiDocument(text: string | Uint8Array | undefined): Record<string, unknown> {
  try {
    const v: unknown = text === undefined ? undefined : JSON.parse(typeof text === "string" ? text : Buffer.from(text).toString("utf8"));
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Every choice of its own: one this version can't read (a newer one's, a slip by hand) counts as not made, and takes none of the others with it. */
function parseUiSettings(text: string | Uint8Array | undefined): UiSettings {
  const read: Record<string, unknown> = { ...EMPTY };
  const document = uiDocument(text);
  for (const [key, field] of Object.entries(UiSettings.shape)) {
    const value = document[key] === undefined ? undefined : field.safeParse(document[key]);
    if (value?.success === true && value.data !== undefined) read[key] = value.data;
  }
  return read as UiSettings;
}

export function uiSettingsMethods(o: { home: string; emit?: (event: { type: string; [key: string]: unknown }) => void }): Record<string, MethodHandler> {
  const M = APP_METHODS;
  // A concurrent ui.set can finish even before a cold disk read answers.
  // An older read must never replace that change in the window.
  let latest: UiSettings | undefined;
  return {
    [M.uiSettings.name]: handler(M.uiSettings, async () => {
      const file = uiSettingsFile(o.home);
      const queued = queuedText(file);
      if (queued !== undefined) return parseUiSettings(queued.text);
      const before = latest;
      const text = await readFile(file, "utf8").catch(() => undefined);
      return latest !== before && latest !== undefined ? latest : parseUiSettings(text);
    }),
    [M.uiSet.name]: handler(M.uiSet, async ({ patch }, ctx) => {
      const c = ctx.caller;
      const fromMoss = c.kind === "plugin" && (c.pluginId === "moss" || c.pluginId.startsWith("moss/"));
      if (c.kind !== "user" && !fromMoss) throw new ContractError("refused", "a layer's UI change is a card, which waits for the approval broker (C-M3)");
      const tokens = patch.overrides?.tokens;
      if (tokens !== undefined) {
        const bad = Object.entries(tokens).filter(([name, value]) => !isValueForToken(name, value)).map(([name]) => name);
        if (bad.length > 0) throw new ContractError("invalid", `these token overrides don't fit their tokens: ${bad.slice(0, 10).join(", ")}`);
      }
      if (patch.overrides?.css !== undefined && patch.overrides.css.trim() !== "") {
        throw new ContractError("refused", "CSS overrides aren't served on this environment yet: the theme cleaner isn't on main");
      }
      // `overrides` merges by part (#333's review): a patch of `tokens` keeps the stored `css`, and the reverse.
      const current = readUiSettings(o.home);
      const overrides = patch.overrides === undefined ? current.overrides : { ...(current.overrides ?? {}), ...patch.overrides };
      const next = UiSettings.parse({ ...current, ...patch, ...(overrides !== undefined ? { overrides } : {}) });
      const file = uiSettingsFile(o.home);
      // Written off the main thread, through a temporary file and a rename (`file-writes.ts`); read from its text until
      // it lands. The change applies at once; the call answers once it is on disk, or with the write's error (the change
      // is kept and tried again).
      // What this version can't read stays in the file for the one that can.
      const kept = uiDocument(uiText(o.home));
      const written = queueFileWrite(file, `${JSON.stringify({ ...kept, ...next }, null, 2)}\n`, {
        tmp: (p) => `${p}.tmp-${process.pid}-${randomUUID()}`, mode: 0o600, dirMode: 0o700, what: "UI settings",
      });
      latest = next;
      o.emit?.({ type: APP_EVENTS.uiSettingsChanged.type, settings: next });
      try {
        await written;
      } catch (err) {
        throw new ContractError("failed", `your UI settings couldn't be saved on this environment (${errorCode(err)}); MOSS keeps the change and tries again`);
      }
      return { applied: true as const };
    }),
  };
}
