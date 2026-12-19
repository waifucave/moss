// The first app's two registered keys authorize one enrollment key for the other app on one
// computer. Only the two apps' OS-protected store holds its seed. A holder must also control
// the new connection's link key, and the normal pair exchange proves the new answer key.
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
}

export function phoneGrant(host: string, parent: string, app: PhoneApp, key: Uint8Array): Uint8Array {
  return encode(["moss/phone-grant/1", host, parent, app, key]);
}

export function phoneBinding(grant: Uint8Array, link: Uint8Array, answer: Uint8Array): Uint8Array {
  return encode(["moss/phone-binding/1", grant, link, answer]);
}

export async function phoneIntroduction(registry: FileDeviceRegistry, peer: Uint8Array, request: unknown): Promise<PhoneIntroduction | undefined> {
  if (!Array.isArray(request) || request.length !== 7) return;
  const [parent, app, key, deviceSig, answerSig, answer, binding] = request as unknown[];
  if (typeof parent !== "string" || (app !== "moss" && app !== "code") || !(key instanceof Uint8Array) ||
      !(deviceSig instanceof Uint8Array) || !(answerSig instanceof Uint8Array) || !(answer instanceof Uint8Array) ||
      !(binding instanceof Uint8Array) || answer.length !== 32 || key.length !== 32) return;
  const first = registry.get(parent);
  if (first?.kind !== "phone" || !first.app || first.app === app || first.runsCore || first.phoneParent || first.revokedAt !== undefined ||
      !first.answerKey || !registry.pairWith(parent) || registry.phoneFamily(parent).length !== 1) return;
  const grant = phoneGrant(registry.self().id, parent, app, key);
  if (!verifyEd25519(key, phoneBinding(grant, peer, answer), binding) ||
      !await registry.verify(parent, grant, deviceSig) || !await registry.verifyAnswer(parent, grant, answerSig)) return;
  const link = toBase64(peer);
  const next = toBase64(answer);
  if (new Set([first.publicKey, first.answerKey.publicKey, link, next, toBase64(key)]).size !== 5) return;
  return { parent, app, link, answer: next };
}
