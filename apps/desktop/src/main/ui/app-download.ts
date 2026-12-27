// An MCP Apps export belongs to the window. Only inline content is supported: a URI supplies a suggested name, never a path to read.
import { writeWhole } from "./session-export";

type Pick = (name: string, bytes: number) => Promise<string | undefined>;
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function embedded(params: unknown): { name: string; data: Buffer } | undefined {
  const contents = object(params) ? params.contents : undefined;
  if (!Array.isArray(contents) || contents.length !== 1) return;
  const item: unknown = contents[0];
  const r = object(item) && item.type === "resource" ? item.resource : undefined;
  if (!object(r) || typeof r.uri !== "string" || !r.uri || r.uri.length > 2048) return;
  let leaf = r.uri.split(/[?#]/, 1)[0]!.split("/").pop() ?? "";
  try { leaf = decodeURIComponent(leaf); } catch { return; }
  const name = leaf.replace(/[\\/:*?"<>|\p{C}]/gu, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  if (!name || Buffer.byteLength(name) > 240 || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return;
  if (typeof r.text === "string" && r.blob === undefined) return { name, data: Buffer.from(r.text) };
  if (typeof r.blob !== "string" || r.text !== undefined) return;
  const data = Buffer.from(r.blob, "base64");
  if (data.toString("base64") !== r.blob) return;
  return { name, data };
}

/** The window already consumed this view's press. No path or filesystem error goes back to the page. */
export async function downloadFile(params: unknown, pressed: boolean, pick: Pick): Promise<{ isError?: true }> {
  if (!pressed) return { isError: true };
  try {
    const file = embedded(params);
    if (!file) return { isError: true };
    const path = await pick(file.name, file.data.length);
    if (!path) return { isError: true };
    await writeWhole(path, file.data);
    return {};
  } catch {
    return { isError: true };
  }
}
