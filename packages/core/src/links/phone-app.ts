// The first app's two registered keys authorize one enrollment key for the other app on one
// computer. Only the two apps' OS-protected store holds its seed. A holder must also control
// the new connection's link key, and the normal pair exchange proves the new answer key.
//
// Two forms, both signed by the app that is paired (docs/claude/devices-and-environments.md, "A phone's two apps"):
//   * the first lets the other app in where the phone hasn't got it yet;
//   * the second names the key the other app has here (`replaces`) and lets a new one in, in its place. It counts only while that key
//     is the other app's: once used, or once either app is out, the key it names isn't there and it is worth nothing.
import type { PhoneApp } from "@waifucave/moss-protocol";
import type { FileDeviceRegistry } from "../devices/registry";
import { toBase64 } from "../identity/bytes";
import { verifyEd25519 } from "../identity/keys";
import { encode } from "./codec";

export interface PhoneIntroduction {
  parent: string;
  app: PhoneApp;
  link: string;
  answer: string;
  /** The key of the other app that goes out once the new one is in. */
  replaces?: string;
}

export function phoneGrant(host: string, parent: string, app: PhoneApp, key: Uint8Array, replaces?: string): Uint8Array {
  return encode(replaces === undefined ? ["moss/phone-grant/1", host, parent, app, key] : ["moss/phone-grant/2", host, parent, app, key, replaces]);
}

export function phoneBinding(grant: Uint8Array, link: Uint8Array, answer: Uint8Array): Uint8Array {
  return encode(["moss/phone-binding/1", grant, link, answer]);
}

export async function phoneIntroduction(registry: FileDeviceRegistry, peer: Uint8Array, request: unknown): Promise<PhoneIntroduction | undefined> {
  if (!Array.isArray(request) || (request.length !== 7 && request.length !== 8)) return;
  const [parent, app, key, deviceSig, answerSig, answer, binding, replaces] = request as unknown[];
  if (typeof parent !== "string" || (app !== "moss" && app !== "code") || !(key instanceof Uint8Array) ||
      !(deviceSig instanceof Uint8Array) || !(answerSig instanceof Uint8Array) || !(answer instanceof Uint8Array) ||
      !(binding instanceof Uint8Array) || answer.length !== 32 || key.length !== 32 || (request.length === 8 && typeof replaces !== "string")) return;
  const earlier = request.length === 8 ? replaces as string : undefined;
  const first = registry.get(parent);
  if (first?.kind !== "phone" || !first.app || first.app === app || first.runsCore || first.revokedAt !== undefined || !first.answerKey || !registry.pairWith(parent)) return;
  if (earlier === undefined ? first.phoneParent !== undefined || registry.phoneHasApp(parent, app) : !registry.isOtherApp(parent, earlier, app)) return;
  const grant = phoneGrant(registry.self().id, parent, app, key, earlier);
  if (!verifyEd25519(key, phoneBinding(grant, peer, answer), binding) ||
      !await registry.verify(parent, grant, deviceSig) || !await registry.verifyAnswer(parent, grant, answerSig)) return;
  const link = toBase64(peer);
  const next = toBase64(answer);
  if (new Set([first.publicKey, first.answerKey.publicKey, link, next, toBase64(key)]).size !== 5) return;
  return { parent, app, link, answer: next, ...(earlier === undefined ? {} : { replaces: earlier }) };
}
