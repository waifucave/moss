import { classifyHostnameLexically, decodeHtmlEntities } from "@waifucave/clover-web";
import { checkAddress } from "@waifucave/clover-web/media";

/** Describe a possible next address without requesting it. Resolution and fetching stay with the core. */
export function publicAddress(raw: string, base: string, blocked: readonly string[]): URL | undefined {
  const checked = checkAddress(raw, base, blocked);
  if (checked.ok && classifyHostnameLexically(checked.url.hostname)?.public !== false) return checked.url;
  return undefined;
}

/** A page's own preview. The order of the tags needn't be the order of preference. */
export function pagePreview(html: string, base: string, blocked: readonly string[]) {
  let title: string | undefined, image: string | undefined, fallback: string | undefined;
  new HTMLRewriter().on("meta", {
    element(tag) {
      const key = (tag.getAttribute("property") ?? tag.getAttribute("name"))?.toLowerCase();
      const content = tag.getAttribute("content")?.trim();
      if (!content) return;
      if (key === "og:title") title ??= decodeHtmlEntities(content);
      if (key === "og:image") image ??= publicAddress(decodeHtmlEntities(content), base, blocked)?.href;
      if (key === "twitter:image") fallback ??= publicAddress(decodeHtmlEntities(content), base, blocked)?.href;
    },
  }).transform(html);
  return { title, image: image ?? fallback };
}
