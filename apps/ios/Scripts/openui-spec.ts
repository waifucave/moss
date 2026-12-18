// Writes plugins/moss/plugins/conversation/openui-spec.json: the desktop's OpenUI Lang catalogue (`catalog.toSpec()`,
// client/openui/catalog.ts) as the phones read it. The phones draw the same component names in the same positional
// order; their parity tests read this file, and a row in the conversation plugin's openui.test.tsx fails while it
// differs from the catalogue. Run from the repository root after a catalogue change, and commit the file:
//
//   scripts/pinned-bun apps/ios/Scripts/openui-spec.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalog } from "../../../plugins/moss/plugins/conversation/client/openui/catalog";

const file = join(import.meta.dir, "../../../plugins/moss/plugins/conversation/openui-spec.json");
writeFileSync(file, `${JSON.stringify(catalog.toSpec(), null, 2)}\n`);
console.log(`wrote ${file}`);
