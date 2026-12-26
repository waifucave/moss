// Local sync bookkeeping never supplies a value, a signature or permission. Keep
// additions apart from the live rows so they cannot affect a decision, overwrite
// a known field, or be sent on the link as part of a signed statement.
export class StoredFields {
  readonly extra: Record<string, unknown>;
  readonly other: unknown[] = [];
  readonly #rows = new Map<string, Record<string, unknown>>();

  constructor(raw: unknown, fields: string[]) {
    this.extra = additions(raw, fields);
  }

  remember(id: string, raw: unknown, fields: string[]): void {
    const extra = additions(raw, fields);
    if (Object.keys(extra).length) this.#rows.set(id, extra);
  }

  row(id: string): Record<string, unknown> | undefined { return this.#rows.get(id); }
}

function additions(raw: unknown, fields: string[]): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([k]) => !fields.includes(k)));
}
