// The part records elapsed milliseconds on its own monotonic clock. A busy runner can
// miss a stretch of ticks, while a throttled page spaces nearly every tick a second apart.
type Reading = Record<string, string>;

export function backgroundTimer(before: Reading, after: Reading): { ok: boolean; detail: string } {
  const ticks = Number(after["data-ticks"]) - Number(before["data-ticks"]);
  const saved = (after["data-gaps"] || "").split(",").filter(Boolean).map(Number);
  // Drop the gap straddling the first reading. Both callbacks of every gap must be in this sample.
  const gaps = ticks > 1 ? saved.slice(1 - ticks) : [];
  // Within a factor of two of the requested period. A busy renderer can miss one beat
  // or catch up on the next. A timer coalesced to 1 Hz takes ten periods every time.
  const near = gaps.filter(ms => ms >= 50 && ms <= 200).length;
  const same = !!before["data-started"] && before["data-started"] === after["data-started"];
  const complete = Number.isSafeInteger(ticks) && gaps.length === ticks - 1 && gaps.every(ms => Number.isFinite(ms) && ms > 0);
  // Require a strict majority near 100 ms, with at least two such gaps to establish repetition.
  const ok = same && complete && near >= 2 && near * 2 > gaps.length;
  const detail = `${ticks} ticks, ${near}/${gaps.length} gaps in 50–200 ms, gaps (ms) [${gaps.join(", ")}]${same ? "" : ", part restarted"}${complete ? "" : ", incomplete sample"}`;
  return { ok, detail };
}

/** A failing read must still leave a usable main window for the next acceptance row. */
export async function whileWindowClosed<T>(read: () => Promise<T>, reopen: () => Promise<void>): Promise<T> {
  try { return await read(); }
  finally { await reopen(); }
}
