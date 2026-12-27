import { windowText } from "./window-text";
// The open-source software MOSS installs on this computer, credited as its licence asks: on Windows, WinFsp (Windows File
// System Proxy), which `sandbox setup` installs for the live folders of the person's other computers. The words are
// WinFsp's own notice (packages/core/src/mount/winfsp-pin.ts holds the same). Shown on Windows only; one line of the
// account page places it. Its link opens in the person's browser (`onOpenLink`, the plugin SDK's `useOpenLink`).
export const WINFSP_CREDIT = "WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos";
export const WINFSP_REPOSITORY = "https://github.com/winfsp/winfsp";

const onWindows = (): boolean => typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);

export function OpenSourceRow({ windows = onWindows(), onOpenLink }: { windows?: boolean; onOpenLink?: (url: string) => void }) {
  if (!windows) return null;
  return (
    <div className="cl-settings__row" role="group" aria-label={windowText("moss.settings.ui.openSourceSoftware")} data-item="open-source">
      <div className="cl-settings__text">
        <span className="cl-settings__label">{windowText("moss.settings.ui.openSourceSoftware")}</span>
        <span className="cl-settings__detail">{WINFSP_CREDIT}{windowText("moss.settings.ui.mOSSInstallsItForTheLiveFolders")}</span>
      </div>
      <div className="cl-settings__control">
        <a className="cl-settings__value" href={WINFSP_REPOSITORY} data-winfsp-link onClick={(e) => { e.preventDefault(); onOpenLink?.(WINFSP_REPOSITORY); }}>{WINFSP_REPOSITORY}</a>
      </div>
    </div>
  );
}
