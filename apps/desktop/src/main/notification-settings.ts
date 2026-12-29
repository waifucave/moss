// Before mounting the page, carry over explicit choices only. Never copy a manifest
// default over a choice made in Plugins, or replay a transfer after the next edit.
import { desktopNotifier } from "@waifucave/moss-plugin-sdk";

interface SettingsClient {
  request<T>(method: string, params: Record<string, unknown>): Promise<T>;
}
type Fields = { settings: { key: string; set?: boolean; value?: unknown }[] };

export async function notifierOf(client: SettingsClient) {
  const active = await client.request<{ points: { point: string; active?: { pluginId: string } }[] }>("point.active.list", {})
    .then(r => r.points?.find(p => p.point === "desktop.notifier")?.active?.pluginId, () => undefined);
  if (active) return active;
  // Older engines only have the manifest and the summary.
  const { plugins } = await client.request<{ plugins: Parameters<typeof desktopNotifier>[0] }>("plugin.list", {});
  return desktopNotifier(plugins, async id => (await client.request<{ plugin: { manifest: unknown } }>("plugin.get", { id })).plugin.manifest);
}

export async function moveNotificationSettings(client: SettingsClient): Promise<void> {
  const from = "moss/settings";
  const old = await client.request<Fields>("plugin.settings.get", { id: from });
  const choices = old.settings.filter((f) => f.set && typeof f.value === "boolean" &&
    /^notifications\.(needsYou|agentDone|sounds)$/.test(f.key));
  if (!choices.length) return;
  const to = await notifierOf(client);
  if (!to) return;
  const target = await client.request<Fields>("plugin.settings.get", { id: to });
  for (const field of choices) {
    const key = field.key.slice("notifications.".length);
    const current = target.settings.find((f) => f.key === key);
    if (!current) continue;
    if (!current.set) {
      const result = await client.request<{ applied: boolean }>("plugin.settings.set", { id: to, key, value: field.value });
      if (!result.applied) continue;
    }
    await client.request("plugin.settings.set", { id: from, key: field.key, value: null });
  }
}
