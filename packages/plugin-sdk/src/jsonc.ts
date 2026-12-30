// JSON with comments and trailing commas, as `moss.json` and the other plugin files accept (spec §5.9).
// Comments (`//` to the line's end, `/* … */`) and a comma before `}` or `]` are removed; everything else is JSON.

export type JsoncResult =
  | { ok: true; value: unknown }
  | { ok: false; error: { message: string; line: number; column: number } };

/** Removes comments and trailing commas, keeping every other character's line and column. */
export function stripJsonc(text: string): string {
  const out: string[] = [];
  let i = 0;
  const n = text.length;
  // A comma we have seen but not yet written: written if a value follows, dropped if `}` or `]` does.
  let pendingComma: number | null = null;
  const flushComma = () => {
    if (pendingComma !== null) {
      out[pendingComma] = ",";
      pendingComma = null;
    }
  };
  while (i < n) {
    const c = text[i]!;
    if (c === '"') {
      flushComma();
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out.push(text.slice(i, Math.min(j + 1, n)));
      i = j + 1;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      let j = i;
      while (j < n && text[j] !== "\n") j++;
      out.push(" ".repeat(j - i));
      i = j;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const j = end < 0 ? n : end + 2;
      out.push(text.slice(i, j).replace(/[^\n]/g, " "));
      i = j;
      continue;
    }
    if (c === ",") {
      flushComma();
      pendingComma = out.length;
      out.push(" ");
      i++;
      continue;
    }
    if (c === "}" || c === "]") {
      pendingComma = null;
      out.push(c);
      i++;
      continue;
    }
    if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") flushComma();
    out.push(c);
    i++;
  }
  flushComma();
  return out.join("");
}

function position(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  for (let k = 0; k < Math.min(offset, text.length); k++) {
    if (text[k] === "\n") {
      line++;
      column = 1;
    } else column++;
  }
  return { line, column };
}

/** Where strict JSON first goes wrong in `text`, as an offset: the character that can't stand there, the opening quote
 *  of a string that never ends, or the text's length when it ends too soon. `undefined` when nothing is wrong, or the
 *  text nests deeper than this walk goes. The engine's own message doesn't always say: Bun's `JSON.parse` names what it
 *  met and never where, so a finding read from it alone put every mistake at line 1, column 1. */
function firstJsonError(text: string): number | undefined {
  const n = text.length;
  let i = 0;
  const fail = (at: number): never => { throw at; };
  const ws = () => { while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i++; };
  const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
  const string = () => {
    const start = i++;
    for (;;) {
      if (i >= n) fail(start);
      const c = text[i]!;
      if (c === '"') { i++; return; }
      if (c < " ") fail(c === "\n" || c === "\r" ? start : i);
      if (c === "\\") {
        const e = text[i + 1];
        if (e === "u") { if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) fail(i); i += 6; continue; }
        if (e === undefined || !'"\\/bfnrt'.includes(e)) fail(i);
        i += 2;
        continue;
      }
      i++;
    }
  };
  const value = (depth: number): void => {
    if (depth > 2000) throw undefined;
    ws();
    if (i >= n) fail(n);
    const c = text[i]!;
    if (c === '"') return string();
    if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      i++;
      ws();
      if (text[i] === close) { i++; return; }
      for (;;) {
        if (c === "{") {
          ws();
          if (i >= n) fail(n);
          if (text[i] !== '"') fail(i);
          string();
          ws();
          if (i >= n) fail(n);
          if (text[i] !== ":") fail(i);
          i++;
        }
        value(depth + 1);
        ws();
        if (i >= n) fail(n);
        if (text[i] === close) { i++; return; }
        if (text[i] !== ",") fail(i);
        i++;
      }
    }
    for (const word of ["true", "false", "null"]) if (text.startsWith(word, i)) { i += word.length; return; }
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(text);
    if (m === null) fail(i);
    i += m![0].length;
  };
  try {
    value(0);
    ws();
    return i < n ? i : undefined;
  } catch (at) {
    return typeof at === "number" ? at : undefined;
  }
}

/** Parses JSON with comments and trailing commas. A failure says where: the line and column of the first character that
 *  can't stand there (a string that never ends: where it opens; a file that ends too soon: its end). */
export function parseJsonc(text: string): JsoncResult {
  const stripped = stripJsonc(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  try {
    return { ok: true, value: JSON.parse(stripped) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const m = /position (\d+)/.exec(message) ?? /at (\d+)/.exec(message);
    const offset = firstJsonError(stripped) ?? (m ? Number(m[1]) : 0);
    return { ok: false, error: { message, ...position(stripped, offset) } };
  }
}
