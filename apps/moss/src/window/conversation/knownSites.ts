// A bare web address of a site everybody knows is shown as the site's sign and a short name in its place: YouTube, a GitHub repository by its
// own name, an account on X, a community on Reddit, an article of Wikipedia. A link that has words of its own keeps them. The address itself stays the link's, and its title under the pointer.

export interface KnownSite { site: "youtube" | "github" | "x" | "reddit" | "spotify" | "wikipedia" | "wechat"; name: string }

/** What stands first in an address on X and is no account. */
const NO_ACCOUNT = /^(home|i|search|explore|settings|notifications|messages|intent|share|hashtag|compose|login|signup|tos|privacy)$/i;
export function knownSite(address: string): KnownSite | undefined {
  let url: URL;
  try { url = new URL(address); } catch { return undefined; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  if (host === "youtube.com" || host === "youtu.be") return { site: "youtube", name: "YouTube" };
  const on = (site: string): boolean => host === site || host.endsWith(`.${site}`);
  const path = url.pathname.split("/").filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com") return { site: "x", name: path[0] !== undefined && /^\w{1,15}$/.test(path[0]) && !NO_ACCOUNT.test(path[0]) ? `@${path[0]}` : "X" };
  if (on("reddit.com") || host === "redd.it") return { site: "reddit", name: path[1] !== undefined && /^(r|u|user)$/.test(path[0]!) ? `${path[0] === "r" ? "r" : "u"}/${path[1]}` : "Reddit" };
  if (on("spotify.com") || host === "spotify.link") return { site: "spotify", name: "Spotify" };
  if (on("wikipedia.org")) return { site: "wikipedia", name: path[0] === "wiki" && path[1] !== undefined ? path.slice(1).join("/").replaceAll("_", " ") : "Wikipedia" };
  if (on("wechat.com") || on("weixin.qq.com")) return { site: "wechat", name: "WeChat" };
  if (host !== "github.com") return undefined;
  const [owner, repo, what, number, more, sha] = path;
  if (owner === undefined) return { site: "github", name: "GitHub" };
  if (repo === undefined) return { site: "github", name: owner };
  const name = repo.replace(/\.git$/, "");
  // A commit by the seven letters GitHub itself shortens it to, an issue or a pull request by its number.
  const commit = what === "commit" ? number : what === "pull" && more === "commits" ? sha : undefined;
  const which = commit !== undefined && /^[0-9a-f]{7,40}$/i.test(commit) ? commit.slice(0, 7) : (what === "pull" || what === "issues") && /^\d+$/.test(number ?? "") ? `#${number}` : undefined;
  return { site: "github", name: which === undefined ? name : `${name}\u00A0${which}` };
}

/** Whether a link's words are its own address, with or without what stands before the host. */
export const isBare = (words: string, address: string): boolean => {
  const plain = (s: string): string => s.trim().replace(/^https?:\/\//i, "").replace(/\/$/, "");
  return plain(words) === plain(address);
};

interface Node { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] }
const wordsOf = (n: Node): string => n.value ?? (n.children ?? []).map(wordsOf).join("");

/** For the renderer of a bot's words: the bare addresses in them. (The sign is an `i`: the renderer empties a `span`.) */
export const knownSites = () => (tree: Node): void => {
  const walk = (n: Node): void => {
    if (n.tagName === "a" && typeof n.properties?.href === "string" && isBare(wordsOf(n), n.properties.href)) {
      const known = knownSite(n.properties.href);
      if (known !== undefined) n.children = [{ type: "element", tagName: "i", properties: { className: ["site-mark"], "data-site": known.site, ariaHidden: "true" }, children: [] }, { type: "text", value: known.name }];
      return;
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(tree);
};
