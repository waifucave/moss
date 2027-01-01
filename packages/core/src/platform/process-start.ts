// A process's start time as `ps -o lstart=` prints it, compared as a time and not as a text. `ps` writes it in the order of the region it runs in
// ("Fri Jan  1 02:21:33 2027", "Fri  1 Jan 02:21:33 2027"), so a record and a later reading may differ in nothing but that.

/** For `ps`, so that it writes one order wherever it runs. The time zone stays the caller's: what was recorded before has it. */
export const PS_ENV = { LC_ALL: "C" } as const;

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

/** Month, day, time and year; undefined for a text that isn't one of the two orders. */
function parts(text: string): string | undefined {
  const m = /^[A-Za-z]{3}\s+(?:([A-Za-z]{3})\s+(\d{1,2})|(\d{1,2})\s+([A-Za-z]{3}))\s+(\d{2}:\d{2}:\d{2})\s+(\d{4})$/.exec(text.trim());
  if (m === null) return undefined;
  const month = MONTHS.indexOf((m[1] ?? m[4])!.toLowerCase());
  return month === -1 ? undefined : `${m[6]}-${month + 1}-${Number(m[2] ?? m[3])} ${m[5]}`;
}

/** Whether two start times are the same one. A text that can't be read as a time is the same only as itself. */
export function sameProcessStart(a: string, b: string): boolean {
  if (a.trim() === "" || b.trim() === "") return false;
  const x = parts(a), y = parts(b);
  return x !== undefined && y !== undefined ? x === y : a.trim() === b.trim();
}
