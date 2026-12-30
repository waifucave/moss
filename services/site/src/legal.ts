// The privacy policy, the page on deleting an account and the support page, which the App Store asks for (content/legal/). What each sentence of them stands on is the code; a change there is a change here.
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
  lang?: "ja";
}

/** Each page in English, which is the one that counts, and in Japanese (`<slug>.ja.md`). */
const PAGES = ["privacy", "delete-account", "support"].flatMap((slug) => [
  { slug, url: `/${slug}/`, other: `/ja/${slug}/`, lang: undefined },
  { slug: `${slug}.ja`, url: `/ja/${slug}/`, other: `/${slug}/`, lang: "ja" as const },
]);

/** The day, in the page's language. */
export const day = (since: string, ja: boolean): string =>
  since === "" ? "" : new Intl.DateTimeFormat(ja ? "ja-JP" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(since));

/** Who answers, from the file outside the repository (config.ts's `CONTACT_ENV`). A draft says that it is missing; a released site can't be built
 *  without it (`configProblem`). `responsible`: said as the privacy policy has to say it. */
function contact(config: SiteConfig, ja: boolean, responsible: boolean): string {
  const c = config.contact;
  if (c.name === "" || c.email === "") return ja ? html`<p>MOSSの責任者と連絡先は、最初のリリースまでにここに記載します。</p>`.html
    : html`<p>Who is responsible for MOSS, with an address to write to, will stand here before the first release.</p>`.html;
  const lines = [c.name, ...c.address.split(/\r?\n/), ...(c.number ? [`${ja ? "会社の登録番号：" : "Company number: "}${c.number}`] : [])].map((l) => l.trim()).filter((l) => l !== "");
  const lead = !responsible ? "" : ja ? html`<p>次の会社がMOSSとMOSS Codeを提供し、このポリシーで説明する個人データの扱いに責任を負います（管理者）。</p>`
    : html`<p>This company makes MOSS and MOSS Code, and is responsible for the personal data this policy is about (its “controller”):</p>`;
  return html`${lead}<p>${lines.map((l) => html`${l}<br>`)}<a href="mailto:${c.email}">${c.email}</a></p>`.html;
}

export function legalPages(config: SiteConfig): LegalPage[] {
  const released = config.release.state === "released" || config.phones.state === "released";
  const blocks = (ja: boolean) => ({
    draft: () => (ja ? (released ? html`<p>${day(config.contact.since, true)}から有効です。英語版が正式な内容です。</p>`
      : html`<blockquote><p><strong>下書きです。</strong>最初のリリースから有効になります。現在のコードの動作を説明しています。英語版が正式な内容です。</p></blockquote>`)
      : released ? html`<p>In force from ${day(config.contact.since, false)}.</p>` : html`<blockquote><p><strong>A draft.</strong> It takes effect with the first release. It says what the code does today.</p></blockquote>`).html,
    contact: () => contact(config, ja, false),
    responsible: () => contact(config, ja, true),
  });
  return PAGES.map(({ slug, url, other, lang }) => {
    const file = `content/legal/${slug}.md`;
    const doc = renderDoc(readFileSync(join(SITE_DIR, file), "utf8"), file, blocks(lang === "ja"), lang ?? "en");
    return {
      url, ...(lang === undefined ? {} : { lang }), title: `${doc.meta.title}: MOSS`, description: doc.meta.description,
      body: html`<section class="wrap legal"><header class="doc__head"><h1>${doc.meta.title}</h1><p>${lang === "ja" ? html`<a href="${other}" lang="en">English</a>` : html`<a href="${other}" lang="ja">日本語</a>`}</p></header><div class="prose">${raw(doc.html)}</div></section>`,
    };
  });
}
