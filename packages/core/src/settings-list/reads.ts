// The files bots and agents may not read, as the person keeps them: the `Read(...)` rules among the home's
// `permissions.deny` (sdk/settings.json; fence/person-reads.ts holds them). One reader and one writer for both doors:
// the person's own, in Settings (`reads.list`, `reads.deny`, `reads.remove`), and MOSS's tools (bot-tools.ts), which
// asks the person first where Settings takes their press.
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, win32 } from "node:path";
import { SETTINGS_LIST_METHODS } from "@waifucave/moss-protocol";
import { z } from "zod";
import { ContractError } from "../contracts/common";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { escapeRulePath } from "../runtime-sdk/host/run-home/types";
import { sdkDenyRules } from "../settings";
import { updateSdkSettings } from "../sdk-files";
import { uncPath } from "../agents/memory";

export const ReadRule = z.string().max(2048).regex(/^Read(?:\(.+\))?$/);

export const readRules = (home: string): string[] => sdkDenyRules(home).filter((r) => ReadRule.safeParse(r).success);

/** Adds or takes away one rule; every other rule stays as it is, in its order. */
export function setReadRule(home: string, rule: string, denied: boolean): void {
  updateSdkSettings(home, (s) => {
    const before = s.permissions?.deny ?? [];
    if (!Array.isArray(before) || before.some((x) => typeof x !== "string")) throw new ContractError("failed", "the rules file couldn't be read");
    const deny = denied ? (before.includes(rule) ? before : [...before, rule]) : before.filter((x) => x !== rule);
    return { ...s, permissions: { ...s.permissions, deny } };
  });
}

/** What the person typed as a rule: a rule as written, a pattern (`~/Work/*.pem`) as its rule, or one folder or file by
 *  its path. A folder that exists covers everything in it. (Looked at off the engine's own thread: the place may be on
 *  a drive that answers slowly.) */
export async function readRuleOf(typed: string, userHome = homedir(), platform: NodeJS.Platform = process.platform): Promise<string> {
  const place = typed.trim();
  if (ReadRule.safeParse(place).success) return place;
  const windows = platform === "win32";
  const fwd = windows ? place.replaceAll("\\", "/").replace(/^\/\/[?.]\/UNC\//i, "//") : place;
  const home = fwd === "~" || fwd.startsWith("~/");
  if (!home && !(windows ? win32.isAbsolute(place) : isAbsolute(place))) throw new ContractError("invalid", "Type a folder or file, like ~/Private");
  // `~/x` is the person's home and `//x` the disk's root, as the rules spell them (fence/person-reads.ts).
  const [start, rest] = home ? ["~", fwd.slice(1)] : [windows && uncPath(fwd, "windows") ? "//UNC/" : "//", fwd.replace(/^\/+/, "")];
  let inner = rest;
  if (!/[*?]/.test(rest)) {
    let folder = rest === "" || rest.endsWith("/");
    try { folder = (await stat(home ? join(userHome, rest) : place)).isDirectory(); } catch { /* not there yet: a file, unless it ends in a slash */ }
    inner = escapeRulePath(rest.replace(/\/+$/, "")) + (folder ? "/**" : "");
  }
  const rule = `Read(${start}${inner})`;
  if (!ReadRule.safeParse(rule).success) throw new ContractError("invalid", "That path is too long");
  return rule;
}

/** The person's own door, from an app's window. */
export function readRuleMethods(o: { home: string; changed(): void; /** A phone read them, for its Settings. */ phoneLooks?(device: string): void; userHome?: string }): Record<string, MethodHandler> {
  const M = SETTINGS_LIST_METHODS;
  const set = (rule: string, denied: boolean) => {
    setReadRule(o.home, rule, denied);
    o.changed();
    return { rules: readRules(o.home) };
  };
  return {
    [M.readsList.name]: handler(M.readsList, (_p, ctx) => {
      requireUser(ctx, "read these rules");
      if (ctx.caller.kind === "user" && (ctx.caller.client === "ios" || ctx.caller.client === "android") && ctx.caller.device !== undefined) o.phoneLooks?.(ctx.caller.device);
      return { rules: readRules(o.home) };
    }),
    [M.readsDeny.name]: handler(M.readsDeny, async ({ rule }, ctx) => {
      requireUser(ctx, "change these rules");
      return set(await readRuleOf(rule, o.userHome), true);
    }),
    [M.readsRemove.name]: handler(M.readsRemove, ({ rule }, ctx) => {
      requireUser(ctx, "change these rules");
      return set(ReadRule.parse(rule), false);
    }),
  };
}
