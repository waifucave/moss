// A session in a git worktree stands under its project, with a small mark: the worktree's folder ("soft-comet") is MOSS's own name for it, not a
// project of the person's. Pure.

/** What the list needs of a session here. */
export interface InFolder { computer?: string | undefined; root?: string | undefined; repository?: string | undefined; worktree?: boolean | undefined; branch?: string | undefined; chat?: unknown }

/** `home/<Computer>/MOSS/worktrees/<repository>/<name>[/<folder inside>]`: where MOSS makes them (the engine's `agents/places.ts`). Known by the
 *  path from the first moment; what the engine read of the folder comes a little later. */
const MADE = /^home\/[^/]+\/MOSS\/worktrees\/([^/]+)\/[^/]+(?:\/(.+))?$/;
const last = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

export const inWorktree = (s: InFolder): boolean => s.chat === undefined && s.root !== undefined && (s.worktree === true || MADE.test(s.root));

/** The project's folder a worktree session stands under: one of the listed sessions' on the same environment, of the same repository (and the same
 *  folder inside it). `path` is absent when no session works in the project's own folder: the project's name alone is known then. */
export function projectOf(s: InFolder, listed: readonly InFolder[]): { path?: string; name: string } | undefined {
  if (!inWorktree(s)) return undefined;
  const made = MADE.exec(s.root!), inside = made?.[2];
  const name = made?.[1] ?? (s.repository === undefined ? undefined : last(s.repository));
  if (name === undefined) return undefined;
  // Only a repository on GitHub is called the same in all its folders (`owner/name`); any other goes by the folder it is read in, a worktree's its own.
  const named = s.repository?.includes("/") === true;
  const own = listed.filter((x) => x.root !== undefined && x.computer === s.computer && x.chat === undefined && !inWorktree(x)
    && (named && x.repository !== undefined ? x.repository === s.repository : last(x.root) === name));
  const roots = [...new Set(own.map((x) => x.root!))].sort((a, b) => a.length - b.length);
  const path = (inside === undefined ? undefined : roots.find((r) => r.endsWith(`/${inside}`))) ?? roots[0];
  return { ...(path === undefined ? {} : { path }), name: path === undefined ? name : last(path) };
}
