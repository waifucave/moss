import { SimulatorHandlers } from "@waifucave/moss-plugin-sdk";
import { grantsInForce, RUNNING_STATES, type PluginRegistry, type Contribution, type RegisteredPoint } from "../contracts/plugin-registry";
import { entryIdOf } from "../registry/entry-id";
import type { OneAtATime } from "../registry/active-one";

type Registry = Pick<PluginRegistry, "entries"> & Partial<Pick<PluginRegistry, "get" | "chosen">>;

export function planSender(points: readonly RegisteredPoint[]): string | undefined {
  const owner = points.find(p => p.active && p.name === "usage.sources")?.declaredBy;
  return owner !== "core" ? owner?.pluginId : undefined;
}

// A choice is a filtered view of existing declarations. It uses the same
// refs and saved choices as other one-at-a-time points, without new grants.
const services = {
  "phone.conversation": { en: "Phone voice", ja: "スマートフォンの音声" },
  "phone.simulator": { en: "Device preview", ja: "デバイスプレビュー" },
  "desktop.notifier": { en: "Desktop notifications", ja: "デスクトップ通知" },
};
export type Service = keyof typeof services;
export const serviceNames = Object.keys(services) as Service[];

function eligible(registry: Registry, name: Service, c: Contribution): boolean {
  if (c.state !== "active") return false;
  const e = c.value as Record<string, unknown>;
  if (name === "desktop.notifier" && e.id !== "desktop") return false;
  if (name === "phone.simulator" && (e.hide || e.spot !== "panel" || !e.simulator || !SimulatorHandlers.safeParse(e.simulator).success)) return false;
  if (name === "phone.conversation" && (e.hide || e.spot !== "composer.action" || e.key !== "conversation")) return false;
  const record = registry.get?.(c.pluginId);
  if (!record?.enabled || !RUNNING_STATES.has(record.state)) return false;
  return name !== "phone.conversation" || ["user.send", "audio", "microphone"].every(cap => grantsInForce(record).includes(cap));
}

export function serviceChoice(registry: Registry, name: string): OneAtATime | undefined {
  const key = serviceNames.find(k => k === name);
  if (!key) return;
  const entries = registry.entries(key === "desktop.notifier" ? "notifiers" : "ui");
  const fillers = entries.filter(c => eligible(registry, key, c));
  if (!fillers.length) return;
  const chosen = registry.chosen?.(name);
  const active = fillers.find(c => chosen && c.pluginId === chosen.pluginId && entryIdOf(c) === chosen.entryId)
    ?? fillers.find(c => registry.get?.(c.pluginId)?.source === "bundled") ?? fillers[0]!;
  return { point: { name, shape: "list", active: true, declaredBy: "core", spot: false },
    title: services[key], fillers, active, ...(chosen ? { chosen } : {}) };
}

export function phoneSpeakers(registry: Registry): string[] {
  const choice = serviceChoice(registry, "phone.conversation");
  if (!choice?.active) return [];
  // A microphone that is not listening cannot take the call.
  const ids = choice.fillers.map(c => c.pluginId);
  const shipped = ids.filter(id => registry.get?.(id)?.source === "bundled");
  return [...new Set([choice.active.pluginId, ...shipped, ...ids])];
}

export function simulatorOffer(registry: Registry) {
  const entry = serviceChoice(registry, "phone.simulator")?.active;
  if (!entry) return;
  return { pluginId: entry.pluginId, handlers: SimulatorHandlers.parse((entry.value as Record<string, unknown>).simulator) };
}
