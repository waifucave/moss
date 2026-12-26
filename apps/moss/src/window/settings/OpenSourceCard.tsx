import { windowText } from "../window-text";
// The open-source software MOSS installs on this computer, credited as its licence asks: on Windows, WinFsp (Windows File
// System Proxy), which `sandbox setup` installs for the live folders of the person's other computers. The words are
// WinFsp's own notice (packages/core/src/mount/winfsp-pin.ts holds the same). Shown on Windows only, at the bottom of
// Settings; one line of SettingsPage.tsx places it.
import { bridge } from "../bridge";

export const WINFSP_CREDIT = "WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos";
export const WINFSP_REPOSITORY = "https://github.com/winfsp/winfsp";

const onWindows = (): boolean => typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);

export function OpenSourceCard({ windows = onWindows() }: { windows?: boolean }) {
  if (!windows) return null;
  return (
    <section className="settings-section" data-settings="open-source">
      <h2>{windowText("moss.bots.openSourceSoftware")}</h2>
      <p className="muted small">{WINFSP_CREDIT}{windowText("moss.bots.mOSSInstallsItForTheLiveFolders")}</p>
      <p className="small">
        <button type="button" className="text-button" data-winfsp-link onClick={() => { void bridge().openLink(WINFSP_REPOSITORY); }}>{WINFSP_REPOSITORY}</button>
      </p>
    </section>
  );
}
