// The person's phones as environments: every paired phone with the files of its MOSS folder, an iPhone with the built-in browser too.
// A phone may have both apps paired, each with a key of its own; only MOSS serves the folder, so whichever name a phone is reached by, its
// files are asked of that app's key.
import type { DeviceRecord } from "../contracts/device-registry";
import { phonePlaceName, type PhonePlace } from "../browser/phone";
import type { PhoneEnvironment } from "./route";

type Phone = Pick<DeviceRecord, "id" | "name" | "kind" | "app" | "os" | "revokedAt">;

const paired = (d: Phone | undefined): d is Phone => d !== undefined && d.kind === "phone" && d.revokedAt === undefined;

/** `browsers`: the phones that serve the browser, as it names them; `up`: whether a device's link is up here; `computer`: whether a name is
 *  one of the person's computers'. */
export function phonesHere(o: { devices: readonly Phone[]; browsers: readonly PhonePlace[]; up(device: string): boolean; computer(name: string): boolean }): PhoneEnvironment[] {
  const out: PhoneEnvironment[] = o.browsers.map((p) => ({ ...p, browser: true }));
  const taken = new Set(out.map((p) => p.name.toLowerCase()));
  for (const d of o.devices) {
    // MOSS Code alone on an Android phone serves neither.
    if (!paired(d) || d.app === "code" || out.some((p) => p.device === d.id)) continue;
    const free = (n: string) => !taken.has(n.toLowerCase()) && !o.computer(n);
    const base = phonePlaceName(d.name, o.computer);
    let name = base;
    for (let n = 2; !free(name); n++) name = `${base.slice(0, 55)}-${n}`;
    taken.add(name.toLowerCase());
    out.push({ name, device: d.id, online: o.up(d.id), browser: false, ...(d.os === "ios" || d.os === "android" ? { os: d.os } : {}), ...(d.name === name ? {} : { alias: d.name }) });
  }
  return out;
}

/** The key of the app that serves the folder of the phone `device` belongs to: its MOSS app's; with none known, the one it was paired by
 *  before the apps were told apart; undefined where only MOSS Code is paired. */
export function folderDevice(device: string, o: { family(device: string): readonly string[]; get(device: string): Phone | undefined }): string | undefined {
  const all = o.family(device).map((id) => o.get(id)).filter(paired);
  return (all.find((d) => d.app === "moss") ?? all.find((d) => d.app === undefined))?.id;
}
