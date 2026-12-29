import type { RegisteredPoint } from "../contracts/plugin-registry";

export function planSender(points: readonly RegisteredPoint[]): string | undefined {
  const owner = points.find(p => p.active && p.name === "usage.sources")?.declaredBy;
  return owner !== "core" ? owner?.pluginId : undefined;
}
