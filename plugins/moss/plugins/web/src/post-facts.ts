import { decodeHtmlEntities } from "@waifucave/clover-web";
import { readPost, xPostOf, type CoreFetch, type PostCtx, type WebDocument } from "@waifucave/clover-web/media";
import { publicAddress } from "./preview";
import { xReplies, type XOptions } from "./x-replies";

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields => typeof v === "object" && v !== null && !Array.isArray(v) ? v as Fields : {};
const count = (n: number, kind: string) => `${n} ${kind}${n === 1 ? "" : "s"}`;
const counts = (pictures: number, videos: number) => pictures || videos
  ? `${count(pictures, "picture")}, ${count(videos, "video")}` : "no pictures or videos";

/** Only the post's own embed. The document's image count includes parents, quotes, replies and video thumbnails. */
function bluesky(body: unknown): string | undefined {
  const post = fields(fields(fields(body).thread).post);
  const record = fields(post.record);
  if (post.embed === undefined && record.embed === undefined && typeof record.text === "string") return counts(0, 0);
  let embed = fields(post.embed);
  if (embed.$type === "app.bsky.embed.recordWithMedia#view") embed = fields(embed.media);
  switch (embed.$type) {
    case "app.bsky.embed.images#view": return Array.isArray(embed.images) ? counts(embed.images.length, 0) : undefined;
    case "app.bsky.embed.video#view": return counts(0, 1);
    case "app.bsky.embed.record#view":
    case "app.bsky.embed.external#view": return counts(0, 0);
    default: return undefined;
  }
}

/** Reddit's preview may be a thumbnail of a video or of a linked page. Only the listing describes attachments. */
function reddit(body: unknown): string | undefined {
  const posts = fields(fields(Array.isArray(body) ? body[0] : undefined).data).children;
  const post = fields(fields(Array.isArray(posts) ? posts[0] : undefined).data);
  if (post.is_video === true) return counts(0, 1);
  const items = Object.values(fields(post.media_metadata)).map(fields);
  if (items.length) {
    const pictures = items.filter(m => m.e === "Image" || m.e === "AnimatedImage").length;
    const videos = items.filter(m => m.e === "RedditVideo").length;
    if (pictures + videos === items.length) return counts(pictures, videos);
    return undefined;
  }
  if (post.is_gallery) return undefined;
  if (post.post_hint === "image") return counts(1, 0);
  if (post.is_video === false && (post.is_self === true || post.post_hint === "link")) return counts(0, 0);
  return undefined;
}

function xMedia(doc: WebDocument, details: unknown): string {
  const missing = doc.facts.notes.some(n => n.includes("pictures"));
  if (Array.isArray(details)) {
    const pictures = details.filter(m => fields(m).type === "photo").length;
    const videos = details.filter(m => fields(m).type === "video" || fields(m).type === "animated_gif").length;
    if (pictures + videos === details.length && pictures >= doc.facts.images && (videos || !doc.facts.video) && (pictures || !missing)) {
      return counts(pictures, videos) + (pictures > doc.facts.images ? ". Some picture addresses were unavailable" : "");
    }
  }
  // oEmbed alone is not an inventory. Even a link to /photo/1 can stand for several pictures.
  const known = [];
  if (doc.facts.images) known.push(count(doc.facts.images, "picture"));
  else if (missing) known.push("pictures without public addresses");
  if (doc.facts.video) known.push("1 video");
  return known.length ? `X shows ${known.join(" and ")}. Total unknown` : "unknown (X supplied no media details)";
}

/** The last link in the text, excluding the attribution and date outside it, and any card picture X itself sent. */
function xCard(answer: Fields, card: Fields, redirects: Map<string, string>, url: URL, blocked: readonly string[]): string[] {
  let last: string | undefined;
  let image = typeof answer.thumbnail_url === "string" ? answer.thumbnail_url : undefined;
  if (typeof answer.html === "string") {
    new HTMLRewriter().on("p", { text(t) { if (t.text.trim()) last = undefined; } })
      .on("p a", { element(a) {
        const href = a.getAttribute("href");
        a.onEndTag(() => { last = href ? decodeHtmlEntities(href) : undefined; });
      } })
      .on("img", { element(tag) {
        const src = tag.getAttribute("src");
        if (src?.startsWith("https://pbs.twimg.com/card_img/")) image = decodeHtmlEntities(src);
      } }).transform(answer.html);
  }
  const bindings = fields(card.binding_values);
  for (const key of ["summary_photo_image_original", "thumbnail_image_original", "photo_image_full_size_large"]) {
    const src = fields(fields(bindings[key]).image_value).url;
    if (typeof src === "string" && src) { image = src; break; }
  }
  const lines: string[] = [];
  const target = last && publicAddress(redirects.get(last) ?? last, url.href, blocked);
  if (target && target.hostname !== "t.co" && xPostOf(target)?.id !== xPostOf(url)?.id) lines.push(`Linked page: ${target.href}`);
  const preview = image && publicAddress(image, url.href, blocked);
  if (preview) lines.push(`Link preview image: ${preview.href}`);
  return lines;
}

/** Reuse the SDK's bounded responses. When oEmbed says nothing about attachments, ask X for public details.
 *  Only an explicit request for replies can use the person's X connection. */
export async function postWithFacts(ctx: PostCtx, url: URL, json: (copy: Response) => Promise<unknown>, comments: XOptions) {
  const redirects = new Map<string, string>();
  const post = xPostOf(url);
  let embed: Promise<unknown> | undefined, data: Promise<unknown> | undefined;
  let syndicationTried = false;
  const observe = (fetch: CoreFetch): CoreFetch => async (address, init, opts) => {
    const { hostname, pathname } = new URL(address);
    if (hostname === "cdn.syndication.twimg.com") syndicationTried = true;
    const res = await fetch(address, init, opts);
    if (hostname === "t.co") {
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : res.url;
      if (location && URL.canParse(location, address)) redirects.set(address, new URL(location, address).href);
    } else if (res.status === 200) {
      if (hostname === "publish.x.com") embed = json(res.clone()).catch(() => undefined);
      else if (hostname === "public.api.bsky.app" || hostname === "cdn.syndication.twimg.com" ||
               (hostname === "www.reddit.com" && pathname.endsWith(".json"))) data = json(res.clone()).catch(() => undefined);
    }
    return res;
  };
  const signIn = ctx.signIn?.cookieFetch ? { ...ctx.signIn, cookieFetch: observe(ctx.signIn.cookieFetch) } : ctx.signIn;
  const doc = await readPost({ ...ctx, fetch: observe(ctx.fetch), signIn }, url);
  if (!doc) return undefined;
  let body = await data;
  if (post && !syndicationTried && (comments.requested || (!doc.facts.images && !doc.facts.video))) {
    const endpoint = publicAddress(`https://cdn.syndication.twimg.com/tweet-result?id=${post.id}&lang=en`, url.href, ctx.blocked());
    if (endpoint) {
      try {
        const res = await ctx.fetch(endpoint.href, { signal: ctx.signal, redirect: "error" });
        if (res.ok) body = await json(res);
        else await res.body?.cancel().catch(() => {});
      } catch (error) {
        if (ctx.signal.aborted) throw error;
      }
    }
  }
  const lines: string[] = [];
  let media: string | undefined;
  if (post) {
    const tweet = fields(body).id_str === post.id ? fields(body) : {};
    // A post with no picture marker in oEmbed can still have pictures in X's public details.
    const photos = Array.isArray(tweet.photos) ? tweet.photos.map(fields) : undefined;
    const details = Array.isArray(tweet.mediaDetails) ? tweet.mediaDetails.map(fields) : undefined;
    if (!syndicationTried) {
      const pictures = details?.filter(m => m.type === "photo").map(m => m.media_url_https) ?? photos?.map(m => m.url);
      for (const src of pictures ?? []) {
        if (typeof src !== "string") continue;
        const photo = publicAddress(src, url.href, ctx.blocked());
        if (photo?.hostname !== "pbs.twimg.com" || !photo.pathname.startsWith("/media/") || doc.markdown.includes(photo.href)) continue;
        lines.push(`Picture ${++doc.facts.images}: ${photo.href}`);
      }
    }
    media = xMedia(doc, details);
    if (!details && photos && !doc.facts.video && !doc.facts.notes.some(n => n.includes("pictures")) && photos.length >= doc.facts.images) {
      media = photos.length === 0 ? "no pictures. Video count unknown" : `${count(photos.length, "picture")}${photos.length > doc.facts.images ? " (some addresses unavailable)" : ""}. Video count unknown`;
    }
    lines.push(...xCard(fields(await embed), fields(tweet.card), redirects, url, ctx.blocked()));
    const line = await xReplies(doc, ctx, post.id, tweet, comments, json);
    doc.facts.notes.push(line);
  } else if (doc.facts.site === "Bluesky") media = bluesky(body);
  else if (doc.facts.site === "Reddit") media = reddit(body);
  lines.unshift(`Post attachments: ${media ?? "unknown (no attachment details)"}.`);
  doc.markdown = doc.markdown.replace(/\n\n/, () => `\n\n${lines.join("\n")}\n\n`);
  return { doc, lines };
}
