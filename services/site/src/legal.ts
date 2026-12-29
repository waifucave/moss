// The privacy policy and the page on deleting an account (content/legal/). What each sentence of them stands on is the code; a change there is a change here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SITE_DIR, type SiteConfig } from "./config";
import { html, raw, type Html } from "./html";
import { renderDoc } from "./markdown";

export interface LegalPage {
  url: string;
  title: string;
  description: string;
  body: Html;
}

const PAGES = [
  { slug: "privacy", url: "/privacy/" },
  { slug: "delete-account", url: "/delete-account/" },
] as const;

/** Who answers: the owner's to say (site.json's `contact`). A draft says that it is missing; a released site can't be built without it (`configProblem`). */
function contact(config: SiteConfig): string {
  const c = config.contact;
  if (c.name === "" || c.email === "") return html`<p>Who is responsible for MOSS, with an address to write to, will stand here before the first release.</p>`.html;
  return html`<p>${c.name}${c.address === "" ? "" : `, ${c.address}`}: <a href="mailto:${c.email}">${c.email}</a></p>`.html;
}

export function legalPages(config: SiteConfig): LegalPage[] {
  const released = config.release.state === "released" || config.phones.state === "released";
  const blocks = {
    draft: () => (released ? html`<p>In force from ${config.contact.since}.</p>` : html`<blockquote><p><strong>A draft.</strong> It takes effect with the first release. It says what the code does today.</p></blockquote>`).html,
    contact: () => contact(config),
  };
  return PAGES.map(({ slug, url }) => {
    const file = `content/legal/${slug}.md`;
    const doc = renderDoc(readFileSync(join(SITE_DIR, file), "utf8"), file, blocks);
    return {
      url, title: `${doc.meta.title}: MOSS`, description: doc.meta.description,
      body: html`<section class="wrap legal"><header class="doc__head"><h1>${doc.meta.title}</h1></header><div class="prose">${raw(doc.html)}</div></section>`,
    };
  });
}
