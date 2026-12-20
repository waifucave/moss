import { cpSync } from "node:fs";
import { join } from "node:path";

/** Both renderers serve the font beside the conversation stylesheet. */
export function copyReplyMath(out: string) {
  const modules = join(import.meta.dir, "../plugins/moss/plugins/conversation/node_modules");
  const font = join(modules, "../client");
  cpSync(join(font, "reply-math.woff2"), join(out, "reply-math.woff2"));
  cpSync(join(font, "reply-math-OFL.txt"), join(out, "reply-math-OFL.txt"));
  cpSync(join(modules, "temml/LICENSE"), join(out, "temml-MIT.txt"));
}
