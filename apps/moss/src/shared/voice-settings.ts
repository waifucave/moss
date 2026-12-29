type Choice = { point: string; declaredBy?: string; active?: { pluginId: string } | undefined };

export function voiceSettings<T extends { id: string }>(plugins: readonly T[], points: readonly Choice[]) {
  const mode = points.find(p => p.point === "moss.voice.modes");
  return plugins.find(p => p.id === (mode?.active?.pluginId ?? mode?.declaredBy));
}
