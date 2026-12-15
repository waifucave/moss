// MOSS: loads the wordcraft web build's glue (the unmodified upstream release, staged in ./wordcraft-web/ by the release) for a page that runs
// the editor in its own document, and leaves it where the Office panel looks (plugins/office/client/editor.ts `findBundled`). The module
// is the plugin's own file, as the layer's script policy requires; the glue's own relative imports resolve beside it.
import * as glue from "./wordcraft-web/wordcraft-web-b872e7deba1bf0a8.js";
(globalThis.__mossCraftGlue ??= {})["wordcraft"] = glue;
