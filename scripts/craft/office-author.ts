// Read the actual signature of a comment from a DOCX or XLSX made by the picture and program checks.
import { entryData, listEntries } from "../../packages/core/src/browser/headless/unzip";

export function hasCommentAuthor(bytes: Uint8Array, name: string, text: string): boolean {
  const parts: string[] = [];
  for (const entry of listEntries(bytes)) {
    if (!/^(word\/comments|xl\/(?:persons\/person|threadedComments\/threadedComment|comments)\d*)\.xml$/i.test(entry.name)) continue;
    parts.push(new TextDecoder().decode(entryData(bytes, entry, data => Bun.hash.crc32(data), 4 * 1024 * 1024)));
  }
  // The fixture has one comment. A threaded spreadsheet comment names a person in a separate part.
  return parts.some(xml => xml.includes(text)) && parts.some(xml =>
    xml.includes(`w:author="${name}"`) || xml.includes(`displayName="${name}"`) || xml.includes(`<author>${name}</author>`));
}
