import { SimulatorHandlers } from "@waifucave/moss-plugin-sdk";
import { grantsInForce, RUNNING_STATES, type PluginRecord, type RegisteredPoint } from "../contracts/plugin-registry";

export function planSender(points: readonly RegisteredPoint[]): string | undefined {
  const owner = points.find(p => p.active && p.name === "usage.sources")?.declaredBy;
  return owner !== "core" ? owner?.pluginId : undefined;
}

/** The live conversation action already offers a microphone endpoint. PhoneTalk
 * checks that it is listening and that exactly one provider can take this call. */
export function phoneSpeakers(plugins: readonly PluginRecord[]): string[] {
  return plugins.filter(p => {
    const grants = grantsInForce(p);
    return ["user.send", "audio", "microphone"].every(cap => grants.includes(cap)) &&
      p.manifest?.contributes?.ui?.some(e => e.spot === "composer.action" && e.key === "conversation" && !e.hide);
  }).map(p => p.id);
}

export function simulatorOffer(plugins: readonly PluginRecord[]) {
  const offers = plugins.flatMap(p => !p.enabled || !RUNNING_STATES.has(p.state) ? [] :
    (p.manifest?.contributes?.ui ?? []).flatMap(e => {
      if (e.spot !== "panel" || e.hide || !e.simulator) return [];
      const handlers = SimulatorHandlers.safeParse(e.simulator);
      return handlers.success ? [{ pluginId: p.id, handlers: handlers.data }] : [];
    }));
  return offers.length === 1 ? offers[0] : undefined;
}
