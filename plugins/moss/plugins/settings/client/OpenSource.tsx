// The open-source software MOSS installs on this computer, credited as its licence asks: the editors and programs that come with
// MOSS (the Craft editors' web builds and PhotoCraft's, WordCraft's, GridCraft's and DeckCraft's programs, and Mochi Maker's editor:
// each the unmodified upstream release, pinned in its plugin's moss.build.json, with its own LICENSE-MIT, LICENSE-APACHE and NOTICE
// files beside it in the app's plugins folder), and on Windows WinFsp (Windows File System Proxy), which `sandbox setup` installs for the
// live folders of the person's other computers. WinFsp's words are its own notice (packages/core/src/mount/winfsp-pin.ts holds the same).
// One line of the account page places it. Its links open in the person's browser (`onOpenLink`, the plugin SDK's `useOpenLink`).
export const WINFSP_CREDIT = "WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos";
export const WINFSP_REPOSITORY = "https://github.com/winfsp/winfsp";

/** What MOSS ships unmodified from its upstream release: the name, the release's version, its repository and where its licence texts are in the app. A
 *  test holds each entry equal to the plugins' moss.build.json pins. */
export interface Shipped { name: string; version: string; repository: string; licence: string; texts: string }
export const SHIPPED: readonly Shipped[] = [
  { name: "WordCraft", version: "0.21.0", repository: "storytold/wordcraft", licence: "MIT or Apache-2.0", texts: "office/editors/wordcraft-web, office/bin/wordcraft-cli" },
  { name: "GridCraft", version: "0.20.0", repository: "storytold/gridcraft", licence: "MIT or Apache-2.0", texts: "office/editors/gridcraft-web, office/bin/gridcraft-cli" },
  { name: "DeckCraft", version: "0.20.0", repository: "storytold/deckcraft", licence: "MIT or Apache-2.0", texts: "office/editors/deckcraft-web, office/bin/deckcraft-cli" },
  { name: "VectorCraft", version: "0.25.3", repository: "storytold/vectorcraft", licence: "MIT or Apache-2.0", texts: "creative/editors/vectorcraft-web" },
  { name: "PdfCraft", version: "0.23.2", repository: "storytold/pdfcraft", licence: "MIT or Apache-2.0", texts: "creative/editors/pdfcraft-web" },
  { name: "FigCraft", version: "0.20.0", repository: "storytold/figcraft", licence: "MIT or Apache-2.0", texts: "creative/editors/figcraft-web" },
  { name: "LightCraft", version: "0.22.0", repository: "storytold/lightcraft", licence: "MIT or Apache-2.0", texts: "creative/editors/lightcraft-web" },
  { name: "PhotoCraft", version: "0.24.6", repository: "storytold/photocraft", licence: "MIT or Apache-2.0", texts: "creative/bin/photocraft-cli" },
  { name: "FilmCraft", version: "0.21.1", repository: "storytold/filmcraft", licence: "MIT or Apache-2.0", texts: "media/editors/filmcraft-web" },
  { name: "EffectCraft", version: "0.26.0", repository: "storytold/effectcraft", licence: "MIT or Apache-2.0", texts: "media/editors/effectcraft-web" },
  { name: "Mochi Maker", version: "0.1.1", repository: "waifucave/Mochi-Maker", licence: "MIT", texts: "mochi-maker/LICENSES" },
];

const onWindows = (): boolean => typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);

export function OpenSourceRow({ windows = onWindows(), onOpenLink }: { windows?: boolean; onOpenLink?: (url: string) => void }) {
  const link = (url: string, attr: Record<string, string> = {}) => (
    <a className="cl-settings__value" href={url} {...attr} onClick={(e) => { e.preventDefault(); onOpenLink?.(url); }}>{url}</a>
  );
  return (
    <>
      <div className="cl-settings__row" role="group" aria-label="Open-source software that comes with MOSS" data-item="open-source-shipped">
        <div className="cl-settings__text">
          <span className="cl-settings__label">Open-source software that comes with MOSS</span>
          <span className="cl-settings__detail">Each is the unmodified upstream release. Its licence and notice texts are in the app's plugins folder, beside it.</span>
          <ul className="cl-settings__detail" data-shipped-list>
            {SHIPPED.map((x) => (
              <li key={x.name} data-shipped={x.name}>{x.name} {x.version}, {x.licence}: {link(`https://github.com/${x.repository}`)} (texts in {x.texts})</li>
            ))}
          </ul>
        </div>
      </div>
      {windows ? (
        <div className="cl-settings__row" role="group" aria-label="Open-source software" data-item="open-source">
          <div className="cl-settings__text">
            <span className="cl-settings__label">Open-source software</span>
            <span className="cl-settings__detail">{WINFSP_CREDIT}. MOSS installs it for the live folders of your other computers.</span>
          </div>
          <div className="cl-settings__control">{link(WINFSP_REPOSITORY, { "data-winfsp-link": "" })}</div>
        </div>
      ) : null}
    </>
  );
}
