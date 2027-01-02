// The one settings list's methods (G1) on the person's connections, and its two link methods. The server has already
// applied the role's list (app, cli, remote) and `userOnly`; each handler finds the settings caller again (who.ts) and
// refuses anything that isn't one of the person's own places.
import { access } from "node:fs/promises";
import { LINK_FEATURE_SETTINGS, MOSS_ERR, SETTINGS_LIST_METHODS } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import { handler, MethodError, requireUser, type MethodContext, type MethodHandler } from "../rpc/handler";
import { osOpen } from "../sessions/reply-file-door";
import { namedHere } from "../links/away";
import type { SettingsList } from "./service";
import { readSettingsFile, saveSettingsFile } from "./settings-file";
import { settingsCallerOf, type SettingsCaller } from "./who";

function callerOf(ctx: MethodContext): SettingsCaller {
  const c = settingsCallerOf(ctx.caller);
  if (c === null) throw new MethodError(MOSS_ERR.NOT_THE_USER, "only you, from the app, your terminal or your phone, read or change settings");
  // One the person made at another of their environments, which carried it here, is judged as that environment's.
  return ctx.from === undefined ? c : { kind: "peer", device: ctx.from.device };
}

export function settingsListMethods(list: () => SettingsList | undefined, file?: { path: string; self?(): string; open?(path: string, reveal: boolean): Promise<void> }, keyTaken?: (taken: boolean) => void): Record<string, MethodHandler> {
  const M = SETTINGS_LIST_METHODS;
  const must = (): SettingsList => {
    const l = list();
    if (l === undefined) throw new ContractError("busy", "Settings aren't ready yet: try again in a moment");
    return l;
  };
  const fileHere = (computer: string): string => {
    namedHere(computer, file?.self);
    if (file === undefined) throw new ContractError("not_found", "Nothing is set on this environment yet, so there is no file.");
    return file.path;
  };
  return {
    [M.settingsList.name]: handler(M.settingsList, async (p, ctx) => {
      const caller = callerOf(ctx);
      // Another environment is given this one's own list, never what is known here of the others.
      return { computers: caller.kind === "peer" ? await must().listFor(caller.device, p.whole !== true) : await must().list(caller, p.computer, p.look, p.whole !== true) };
    }),
    [M.settingsChoices.name]: handler(M.settingsChoices, async (p, ctx) => {
      callerOf(ctx);
      return must().choiceList(p);
    }),
    [M.settingsIcon.name]: handler(M.settingsIcon, async (p, ctx) => {
      callerOf(ctx);
      return { png: await must().icon(p) };
    }),
    [M.uiKeyTaken.name]: handler(M.uiKeyTaken, async ({ taken }, ctx) => {
      requireUser(ctx, "say who has a key");
      keyTaken?.(taken);
      return { ok: true as const };
    }),
    [M.settingsOpenFile.name]: handler(M.settingsOpenFile, async (_p, ctx) => {
      requireUser(ctx, "open the settings file");
      if (file === undefined || !(await access(file.path).then(() => true, () => false))) throw new ContractError("not_found", "Nothing is set on this environment yet, so there is no file.");
      try { await (file.open ?? osOpen)(file.path, false); } catch { throw new ContractError("refused", "MOSS couldn't open the settings file here."); }
      return { ok: true as const };
    }),
    // (Another environment's is asked for there, by the one door: `Lives`.)
    [M.settingsFile.name]: handler(M.settingsFile, (p, ctx) => {
      callerOf(ctx);
      return readSettingsFile(fileHere(p.computer));
    }),
    [M.settingsSaveFile.name]: handler(M.settingsSaveFile, (p, ctx) => {
      callerOf(ctx);
      return saveSettingsFile(fileHere(p.computer), p.text, p.was);
    }),
    [M.settingsSet.name]: handler(M.settingsSet, async (p, ctx) => must().set(callerOf(ctx), p)),
  };
}

/** The link methods, for another of the person's environments (a paired environment that runs MOSS, not revoked).
 *  This engine names `settings-1` in its link hello (links/node.ts) so the other side knows to call them. */
export function mountSettingsLink(
  transport: Pick<LinkTransport, "handle">,
  o: { list: () => SettingsList | undefined; isPairedComputer(device: string): boolean; peerFeatures(device: string): readonly string[] | undefined },
): Unsubscribe {
  const guard = (from: string): SettingsList => {
    if (!o.isPairedComputer(from)) throw new ContractError("refused", "this environment isn't paired with yours");
    // Served only to a MOSS that names `settings-1` on its link (one that knows the list's rules).
    if (!(o.peerFeatures(from) ?? []).includes(LINK_FEATURE_SETTINGS)) throw new ContractError("refused", "That MOSS is older: update it to change settings from there");
    const l = o.list();
    if (l === undefined) throw new ContractError("busy", "Settings aren't ready yet: try again in a moment");
    return l;
  };
  const offs = [
    transport.handle("settings.setSecret", (raw, from) => guard(from).peerSet(raw, from, true)),
    transport.handle("settings.set", (raw, from) => guard(from).peerSet(raw, from)),
    transport.handle("settings.choices", (raw, from) => guard(from).peerChoices(raw)),
    transport.handle("settings.icon", (raw, from) => guard(from).peerIcon(raw)),
  ];
  return () => { for (const off of offs) off(); };
}
