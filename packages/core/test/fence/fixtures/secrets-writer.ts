// Writes a throwaway home's secrets file over and over in a process of its own (`covered-file-replaced.linux.test.ts`), until its input ends:
// `store`, as the engine's store does; `replace`, each time another file renamed over the name, as the store did before on Linux too.
// Prints a line when it has begun and, at the end, how many times it wrote.
import { randomBytes } from "node:crypto";
import { EncryptedFileValues, secretDisk } from "../../../src/secrets/moss-secret-store";
import { writePrivateFile } from "../../../src/secrets/private-file";

const [path, way] = process.argv.slice(2) as [string, "store" | "replace"];
const store = new EncryptedFileValues(path, async () => Buffer.alloc(32, 7), "key-file");
let going = true, writes = 0;
void (async () => { for await (const _ of Bun.stdin.stream()) { /* only its end matters */ } going = false; })();
console.log("writing");
while (going) {
  if (way === "store") await store.set("dummy", `value-${writes}-${"x".repeat((writes % 5) * 40)}`);
  else await writePrivateFile(path, randomBytes(80), secretDisk(path));
  writes++;
  await new Promise((r) => setImmediate(r));
}
console.log(writes);
process.exit(0);
