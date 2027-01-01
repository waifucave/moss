// One save over a picked file, by a process with no more rights than a person's own program has: a test runner's has the rights of a backup
// program switched on, which Windows lets past any access list. Run as `bun save-as-a-person.ts <home>`, where the file was picked already;
// prints what the save said.
import { join } from "node:path";
import { grantFiles, PluginGrants } from "../../src/fence/plugin-grants";
import { ffiLib, ffiPtr } from "../../src/platform/ffi";

const home = process.argv[2]!;
const TOKEN = "grant:22222222-2222-4222-8222-222222222222";
const lib = ffiLib("save-as-a-person", "advapi32.dll", {
  OpenProcessToken: { args: ["u64", "u32", "ptr"], returns: "i32" },
  AdjustTokenPrivileges: { args: ["u64", "i32", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
})!;
const token = Buffer.alloc(8);
if (lib.OpenProcessToken!(0xffff_ffff_ffff_ffffn, 0x28, ffiPtr(token)) === 0) throw new Error("no token");
// TOKEN_PRIVILEGES: SeBackupPrivilege (17) and SeRestorePrivilege (18), each switched off. (The others stay: a person's programs have them.)
const off = Buffer.alloc(4 + 2 * 12);
off.writeUInt32LE(2, 0);
off.writeUInt32LE(17, 4);
off.writeUInt32LE(18, 16);
if (lib.AdjustTokenPrivileges!(token.readBigUInt64LE(0), 0, ffiPtr(off), 0, null, null) === 0) throw new Error("the rights stayed on");

const grants = new PluginGrants({ mossHome: join(home, ".moss"), userHome: home, installed: () => true, name: () => "Studio" });
const started = Date.now();
let message: string | undefined;
try {
  const backend = await grantFiles(grants).pieced("office", TOKEN);
  try {
    await backend.piece(0, Buffer.from("NEW"));
    await backend.commit(3);
  } catch (e) {
    await backend.abort();
    throw e;
  }
} catch (e) { message = (e as Error).message; }
console.log(JSON.stringify({ message, ms: Date.now() - started }));
