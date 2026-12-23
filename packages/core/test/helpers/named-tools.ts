/** The tools a text for a model names outright: "the X tool", `select:X`, and a plugin tool's own name (`mcp__…`). A plain word
 *  that is also a tool's name (Read, Bash) is not taken for one. */
export function toolsNamedIn(text: string): string[] {
  const names = new Set<string>();
  for (const m of text.matchAll(/\b[Tt]he `?([A-Z][A-Za-z]+)`? tool\b/g)) names.add(m[1]!);
  for (const m of text.matchAll(/\bselect:([A-Za-z_]\w*)/g)) names.add(m[1]!);
  for (const m of text.matchAll(/\bmcp__\w+/g)) names.add(m[0]);
  return [...names];
}
