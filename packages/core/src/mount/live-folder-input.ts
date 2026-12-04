// A file tool given a live folder's own path (the absolute path of `home/<Computer>/…` in a bot's scratch folder) runs
// on that computer through the tree (`tree/route.ts`, `mountTreePath`), and the other computer's tree tools take tree
// paths only: the path goes there as `home/<Computer>/…`. One piece for every OS; each OS gives its own way of reading
// a path as a tree path (Linux and macOS: `LiveMounts.treePathOf`; Windows adds `home\<Computer>\…`).

/** The input fields a file tool names its path in. */
const PATH_FIELDS = ["file_path", "path", "notebook_path"] as const;

/** A file tool's input with each path that names a live folder (`file_path`, `path`, `notebook_path`) as its tree path,
 *  `home/<Computer>/…`. Anything else is returned as it is (the same object when nothing changed). */
export function liveFolderInput(input: unknown, treePath: (path: string) => string | undefined): unknown {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return input;
  const i = input as Record<string, unknown>;
  let out: Record<string, unknown> | undefined;
  for (const k of PATH_FIELDS) {
    const v = i[k];
    if (typeof v !== "string") continue;
    const t = treePath(v);
    if (t !== undefined && t !== v) (out ??= { ...i })[k] = t;
  }
  return out ?? input;
}

/** The node's tree tools as a bot session's hand-off uses them, each call's live-folder paths given as tree paths. */
export function liveFolderTreeTools<C, R, F extends (input: unknown, ctx: C, ...rest: never[]) => unknown>(
  tools: { run(tool: string, input: unknown, ctx: C): R; fetchShownLocally?: F },
  treePath: (path: string) => string | undefined,
): { run(tool: string, input: unknown, ctx: C): R; fetchShownLocally?: F } {
  const fetch = tools.fetchShownLocally;
  return {
    run: (tool, input, ctx) => tools.run(tool, liveFolderInput(input, treePath), ctx),
    ...(fetch === undefined ? {} : { fetchShownLocally: ((input: unknown, ctx: C, ...rest: never[]) => fetch.call(tools, liveFolderInput(input, treePath), ctx, ...rest)) as F }),
  };
}
