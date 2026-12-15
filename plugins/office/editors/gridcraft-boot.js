// MOSS: loads the gridcraft web build's glue (the unmodified upstream release, staged in ./gridcraft-web/ by the release) for a page that runs
// the editor in its own document, and leaves it where the Office panel looks (plugins/office/client/editor.ts `findBundled`). The module
// is the plugin's own file, as the layer's script policy requires; the glue's own relative imports resolve beside it.
import * as glue from "./gridcraft-web/gridcraft-web-1e8d4f6cb124dea7.js";
(globalThis.__mossCraftGlue ??= {})["gridcraft"] = glue;
