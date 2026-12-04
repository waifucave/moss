// The open-source software MOSS installs on this computer, credited as its licence asks: on Windows, WinFsp (Windows File
// System Proxy), which `sandbox setup` installs for the live folders of the person's other computers. The words are
// WinFsp's own notice (packages/core/src/mount/winfsp-pin.ts holds the same). Shown on Windows only; one line of the
// account page places it.
export const WINFSP_CREDIT = "WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos";
export const WINFSP_REPOSITORY = "https://github.com/winfsp/winfsp";

const onWindows = (): boolean => typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);

export function OpenSourceRow({ windows = onWindows() }: { windows?: boolean }) {
  if (!windows) return null;
  return (
    <div className="cl-settings__row" role="group" aria-label="Open-source software" data-item="open-source">
      <div className="cl-settings__text">
        <span className="cl-settings__label">Open-source software</span>
        <span className="cl-settings__detail">{WINFSP_CREDIT}. MOSS installs it for the live folders of your other computers.</span>
      </div>
      <div className="cl-settings__control">
        <span className="cl-settings__value" data-winfsp-link>{WINFSP_REPOSITORY}</span>
      </div>
    </div>
  );
}
