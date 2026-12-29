/** A parent's labels include its children. Only an enabled plugin's own
 * desktop notifier can own the switches. No choice is made between two. */
export async function desktopNotifier(
  plugins: readonly { id: string; enabled: boolean; labels?: readonly string[] }[],
  manifest: (id: string) => Promise<unknown>,
): Promise<string | undefined> {
  const candidates = plugins.filter(p => p.enabled && p.labels?.includes("Notifier"));
  const matches = await Promise.all(candidates.map(async ({ id }) => {
    const m = await manifest(id) as { contributes?: { notifiers?: { id?: string }[] } } | undefined;
    const entries = m?.contributes?.notifiers;
    return Array.isArray(entries) && entries.some(e => e?.id === "desktop") ? id : undefined;
  }));
  const owners = matches.filter(id => id !== undefined);
  return owners.length === 1 ? owners[0] : undefined;
}
