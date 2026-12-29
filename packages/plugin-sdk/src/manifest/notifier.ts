/** A parent's labels include its children. Only an enabled plugin's own
 * desktop notifier can own the switches. Prefer the selected one, then the bundled one. */
export async function desktopNotifier(
  plugins: readonly { id: string; enabled: boolean; source?: string; labels?: readonly string[] }[],
  manifest: (id: string) => Promise<unknown>,
  selected?: string,
): Promise<string | undefined> {
  const candidates = plugins.filter(p => p.enabled && p.labels?.includes("Notifier"));
  const matches = await Promise.all(candidates.map(async ({ id }) => {
    const m = await manifest(id) as { contributes?: { notifiers?: { id?: string }[] } } | undefined;
    const entries = m?.contributes?.notifiers;
    return Array.isArray(entries) && entries.some(e => e?.id === "desktop") ? id : undefined;
  }));
  const owners = matches.filter(id => id !== undefined);
  return owners.find(id => id === selected)
    ?? owners.find(id => candidates.some(p => p.id === id && p.source === "bundled"))
    ?? owners[0];
}
