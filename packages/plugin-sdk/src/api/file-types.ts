// The one table of file extensions by MIME type, read by the core (the name a saved file gets, `computers/mcp.ts`) and by
// the plugins that name their own downloads (the web plugin's `media.ts`): no second list.

/** The extension (no dot) a file of this MIME type is named with. */
export const FILE_EXT_BY_TYPE: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/svg+xml": "svg", "image/bmp": "bmp", "image/tiff": "tiff",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-matroska": "mkv", "video/mpeg": "mpg", "video/ogg": "ogv", "video/mp2t": "ts",
  "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/ogg": "ogg", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/flac": "flac", "audio/webm": "weba",
  "application/pdf": "pdf", "text/plain": "txt", "text/markdown": "md", "text/csv": "csv", "application/json": "json",
};
