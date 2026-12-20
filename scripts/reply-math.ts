import { cpSync } from "node:fs";
import { join } from "node:path";

/** Both renderers serve the font beside the conversation stylesheet. */
export function copyReplyMath(out: string) {
  const modules = join(import.meta.dir, "../plugins/moss/plugins/conversation/node_modules");
  const font = join(modules, "@fontsource/noto-sans-math");
  cpSync(join(font, "files/noto-sans-math-math-400-normal.woff2"), join(out, "reply-math.woff2"));
  cpSync(join(font, "LICENSE"), join(out, "reply-math-OFL.txt"));
  cpSync(join(modules, "temml/LICENSE"), join(out, "temml-MIT.txt"));
}
