/** The same next step for a path, an old call with a target, a tab or a tool found by search. */
export function attachFirst(name: string): string {
  return `That is on ${name}. Call attach_environment with ${name} first.`;
}

/** Keep old calls readable without advertising a target in the model's schema. */
export function withoutTarget(schema: Record<string, unknown>): Record<string, unknown> {
  const { environment_id: _old, ...properties } = schema.properties as Record<string, unknown>;
  return { ...schema, properties };
}
