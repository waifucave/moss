// The sign of a file's kind, as the iPhone and the iPad have it (`AttachmentSymbol`): a sheet, slides, a page of words, a PDF, a picture, an
// archive, a film, a sound, code; a plain file where the ending says nothing.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";

const SIGNS = [
  ["sheet", /\.(xlsx?|numbers|csv|tsv|ods)$/i], ["slides", /\.(pptx?|key|odp)$/i], ["file-text", /\.(md|txt|docx?|rtf|pages|odt|ics)$/i], ["pdf", /\.pdf$/i],
  ["file-image", /\.(jpe?g|png|gif|webp|svg|heic)$/i], ["zip", /\.(zip|tar|gz|tgz|7z|rar)$/i], ["film", /\.(mp4|mov|m4v|webm|mkv)$/i], ["waveform", /\.(mp3|m4a|wav|flac|aac|ogg)$/i],
  ["code", /\.(json|[jt]sx?|py|swift|sh|rs|go|c|cpp|java|css|ya?ml)$/i],
] as const;
export const fileSign = (name: string, size = 16) => <MossIcon name={SIGNS.find(([, ends]) => ends.test(name))?.[0] ?? "file"} size={size} />;
