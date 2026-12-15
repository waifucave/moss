// MOSS: loads the deckcraft web build's glue (the unmodified upstream release, staged in ./deckcraft-web/ by the release) for a page that runs
// the editor in its own document, and leaves it where the Office panel looks (plugins/office/client/editor.ts `findBundled`). The module
// is the plugin's own file, as the layer's script policy requires; the glue's own relative imports resolve beside it.
import * as glue from "./deckcraft-web/deckcraft-web-27935687ad1ad1bb.js";
(globalThis.__mossCraftGlue ??= {})["deckcraft"] = glue;
