// Before mounting the page, carry over explicit choices only. Never copy a manifest
// default over a choice made in Plugins, or replay a transfer after the next edit.
interface SettingsClient {
  request<T>(method: string, params: Record<string, unknown>): Promise<T>;
}
type Fields = { settings: { key: string; set?: boolean; value?: unknown }[] };

export async function moveNotificationSettings(client: SettingsClient): Promise<void> {
  const from = "moss/settings";
  const to = "moss/notifications";
  const old = await client.request<Fields>("plugin.settings.get", { id: from });
  const choices = old.settings.filter((f) => f.set && typeof f.value === "boolean" &&
    /^notifications\.(needsYou|agentDone|routineFailed|sounds)$/.test(f.key));
  if (!choices.length) return;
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
