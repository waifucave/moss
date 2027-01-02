// A device that was removed comes back only with a new key, and so under a new id (spec §8.1). A phone makes a new one for each pairing. This is a
// computer's: once it hears that it was removed it notes that a new key is due (`noteNewKeyDue`), and its next start, which it asks for itself as soon
// as nothing runs on it, makes one before anything reads the old (`takeNewKey`). It has no other device of the person's by then, so nothing is lost with
// the key; what this computer keeps under its own id goes on under the new one:
//
//   the device list     its own row, with the name and the setup date it had; the devices the person removed stay removed; everything else goes
//   the main choice     and who last ran the bots, when that was this computer
//   its sign-ins        the ones it renews (sync/refresher.ts, once the copies below are listed); what it wrote itself in the synced lists is signed again by the
//                       lists (`formerIds`)
//   the others' keys    the copies it had of them go: noted with the removal (`noteCopiesOwed`), listed before a list offers anything, and removed (sync/keys.ts)
//   the apps' keys      dropped: each signs for the device's id, so an app registers again when it connects
//   the account         signed out: its session would list the new key by itself, with no pairing and no sign-in of the person's
//
// Every step can be done twice, and the note goes last: a start that is cut off is finished by the next one.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../contracts/common";
import type { SecretStore } from "../contracts/secret-store";
import { ACCOUNT_SESSION_REF } from "../identity/account";
import { DEVICE_KEY_REF, DeviceKey } from "../identity/device-key";
import { generateEd25519 } from "../identity/keys";
import { readJson, writeJsonAtomic } from "../sessions/atomic-file";
import { FileDeviceRegistry } from "./registry";

const ID = /^[a-z0-9]{16,64}$/;
const duePath = (home: string): string => join(home, "devices", "new-key.json");
const copiesPath = (home: string): string => join(home, "devices", "copies-owed.json");
const formerPath = (home: string): string => join(home, "devices", "former-ids.json");

/** The computer with the key `old` was removed: its next start makes a new one. On the drive when this returns. */
export function noteNewKeyDue(home: string, old: string): void {
  writeJsonAtomic(duePath(home), { v: 1, old });
}

/** The id whose key is to go, when a new key is due. */
export function newKeyDue(home: string): string | undefined {
  const old = (readJson(duePath(home)) as { old?: unknown } | undefined)?.old;
  return typeof old === "string" && ID.test(old) ? old : undefined;
}

/** The two lists whose copies go when this computer is removed: the person's keys, and the sign-ins. */
export type OwedCopies = "keys" | "signIns";

/** This computer was removed (`by`: the one that said so, when one did): the copies it has of the others' keys and sign-ins are to go. On the drive when this
 *  returns, and it stays there until each list has written down which ones they are (`copiesListed`). */
export function noteCopiesOwed(home: string, by?: string): void {
  writeJsonAtomic(copiesPath(home), { v: 1, ...(by === undefined ? {} : { by }), keys: true, signIns: true });
}

/** Whether the copies in `list` are still to be written down, and who removed this computer when that is known. */
export function copiesOwed(home: string, list: OwedCopies): { by?: string } | undefined {
  const j = readJson(copiesPath(home)) as { by?: unknown; keys?: unknown; signIns?: unknown } | undefined;
  if (typeof j !== "object" || j === null || j[list] !== true) return undefined;
  return typeof j.by === "string" && ID.test(j.by) ? { by: j.by } : {};
}

/** `list` has its copies written down (sync/left-copies.ts): what is left to do is told from there. */
export function copiesListed(home: string, list: OwedCopies): void {
  const by = copiesOwed(home, list);
  if (by === undefined) return;
  const other: OwedCopies = list === "keys" ? "signIns" : "keys";
  if (copiesOwed(home, other) === undefined) rmSync(copiesPath(home), { force: true });
  else writeJsonAtomic(copiesPath(home), { v: 1, ...by, [other]: true });
}

/** The ids this computer had before: what it wrote under one of them is its own. */
export function formerIds(home: string): string[] {
  const ids = (readJson(formerPath(home)) as { ids?: unknown } | undefined)?.ids;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string" && ID.test(x)) : [];
}

/** At the start, before anything reads the key: the new one, when one is due. True when it was made. A store that is locked rejects, and the next try does it. */
export async function takeNewKey(o: { home: string; store: Pick<SecretStore, "get" | "set" | "delete">; log?(line: string): void }): Promise<boolean> {
  const old = newKeyDue(o.home);
  if (old === undefined) return false;
  let key = await DeviceKey.loadOrCreate(o.store);
  if (key.id === old) {
    await o.store.set(DEVICE_KEY_REF, generateEd25519().seed(), { synced: false });
    key = await DeviceKey.loadOrCreate(o.store);
    if (key.id === old) throw new ContractError("failed", "the secret store didn't keep this environment's new key");
  }
  await o.store.delete(ACCOUNT_SESSION_REF);
  const former = formerIds(o.home);
  if (!former.includes(old)) writeJsonAtomic(formerPath(o.home), { v: 1, ids: [...former, old].slice(-64) });
  await FileDeviceRegistry.withNewKey(o.home, old, key);
  const own = (path: string[], change: (json: Record<string, unknown>) => boolean): void => {
    const file = join(o.home, ...path), json = readJson(file);
    if (typeof json === "object" && json !== null && !Array.isArray(json) && change(json as Record<string, unknown>)) writeJsonAtomic(file, json);
  };
  own(["lease", "main.json"], (j) => {
    const was = [j.device, j.lastRunner].includes(old);
    if (j.device === old) j.device = key.id;
    if (j.lastRunner === old) j.lastRunner = key.id;
    return was;
  });
  own(["devices", "program-keys.json"], (j) => {
    const keys = j.keys as Record<string, unknown> | undefined;
    if (keys?.[old] === undefined) return false;
    delete keys[old];
    return true;
  });
  rmSync(duePath(o.home), { force: true });
  o.log?.("[devices] this environment was removed from the person's devices: it has a new key now, and can be paired again");
  return true;
}
