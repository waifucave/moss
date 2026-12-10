// What the core's plugin API gives a tool that saves a file. These names MIRROR the plugin SDK's
// (`@waifucave/moss-plugin-sdk`: `KeyedFetchOptions.download`, the `PUBLIC_DOWNLOAD_*` and `TOOL_FILE_MAX_BYTES`
// constants, the `resource_link` tool-result item); they are declared here until the SDK on this branch carries them.

/** `api.net.fetch(url, init, { download: true })`: a body up to `PUBLIC_DOWNLOAD_MAX_BYTES` and a total time up to
 *  `PUBLIC_DOWNLOAD_TOTAL_MS` (a plain fetch has 10 MiB and 60 s). */
export interface DownloadFetchOptions {
  download?: boolean;
}

export const PUBLIC_DOWNLOAD_MAX_BYTES = 2 * 1024 ** 3;
export const PUBLIC_DOWNLOAD_TOTAL_MS = 9 * 60_000;
export const TOOL_FILE_MAX_BYTES = 2 * 1024 ** 3;

/** A tool-result item the core moves into the session's scratch: a regular file written inside `os.tmpdir()`. */
export interface ResourceLinkItem {
  type: "resource_link";
  uri: string;
  name: string;
  mimeType?: string;
  /** Never set; it lets a result item be read as text or as a link without a cast. */
  text?: undefined;
}
