// MOSS: loads the figcraft web build's glue (the unmodified upstream release, staged in ./figcraft-web/ by the release) for a page that runs
// the editor in its own document, and leaves it where the Creative panel looks (plugins/creative/client/editor.ts `findBundled`). The
// module is the plugin's own file, as the layer's script policy requires; the glue's own relative imports resolve beside it.
import * as glue from "./figcraft-web/figcraft-web-e8e5f40d18135c1b.js";
(globalThis.__mossCraftGlue ??= {})["figcraft"] = glue;
