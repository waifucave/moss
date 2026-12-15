// MOSS: loads the effectcraft web build's glue (the unmodified upstream release, staged in ./effectcraft-web/ by the release) for a page that runs
// the editor in its own document, and leaves it where the Media panel looks (plugins/media/client/editor.ts `findBundled`). The module
// is the plugin's own file, as the layer's script policy requires; the glue's own relative imports resolve beside it.
import * as glue from "./effectcraft-web/effectcraft_web.js";
(globalThis.__mossCraftGlue ??= {})["effectcraft"] = glue;
