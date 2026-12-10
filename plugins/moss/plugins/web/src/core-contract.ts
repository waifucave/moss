// The tool-result item the core moves into a session's scratch (an MCP `resource_link` to a regular file written
// inside `os.tmpdir()`); the download option and the size and time limits come from the plugin SDK.
export interface ResourceLinkItem {
  type: "resource_link";
  uri: string;
  name: string;
  mimeType?: string;
  /** Never set; it lets a result item be read as text or as a link without a cast. */
  text?: undefined;
}
