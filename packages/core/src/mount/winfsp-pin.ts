// The one WinFsp MOSS carries in its Windows packages (scripts/release/winfsp-msi.ts fetches and checks it on CI) and
// `sandbox setup` installs (winfsp-setup.ts): kept in a file of its own, with nothing imported, so the release scripts read it
// without the engine's modules.
/** The one WinFsp MOSS carries: the official release asset, its SHA-256 from the release's own digest. The CI rows'
 *  copy (native/mount/ci/windows/lib.ps1) is held to the same values by a test. */
export const WINFSP_PIN = {
  version: "2.2.26323",
  file: "winfsp-2.2.26323.msi",
  url: "https://github.com/winfsp/winfsp/releases/download/v2.2/winfsp-2.2.26323.msi",
  sha256: "36ce01f9eedbbe6842b7fb4bedc79d7d4f71983e8aceb6877b46a07b331c7e19",
} as const;

/** WinFsp's notice and its repository, as its open-source exception asks them shown. */
export const WINFSP_CREDIT = "WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos";
export const WINFSP_REPOSITORY = "https://github.com/winfsp/winfsp";

