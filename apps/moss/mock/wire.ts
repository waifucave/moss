// What the mockup's page and its server say to each other. An argument left out stays left out (JSON would make it null).
export type FromPage = { id: number; method: string; args: unknown[] };
export type ToPage = { hello: string[] } | { styles: number } | { event: string; args: unknown[] } | { id: number; value: unknown } | { id: number; error: string };

const NONE = { $none: true };

export function encode(m: FromPage | ToPage): string {
  const out = "args" in m ? { ...m, args: m.args.map((a) => (a === undefined ? NONE : a)) } : m;
  return JSON.stringify(out);
}

export function decode(text: string): FromPage | ToPage {
  const m = JSON.parse(text) as FromPage | ToPage;
  if ("args" in m) m.args = m.args.map((a) => (typeof a === "object" && a !== null && "$none" in a ? undefined : a));
  return m;
}
