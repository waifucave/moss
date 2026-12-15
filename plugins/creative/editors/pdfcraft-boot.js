// MOSS: loads the pdfcraft web build's glue (the unmodified upstream release, staged in ./pdfcraft-web/ by the release) for a page that runs
// the editor in its own document, and leaves it where the Creative panel looks (plugins/creative/client/editor.ts `findBundled`). The
// module is the plugin's own file, as the layer's script policy requires; the glue's own relative imports resolve beside it.
import * as glue from "./pdfcraft-web/pdfcraft-web-4f567adfec4b02d7.js";
(globalThis.__mossCraftGlue ??= {})["pdfcraft"] = glue;
