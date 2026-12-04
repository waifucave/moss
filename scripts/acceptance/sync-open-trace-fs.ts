// `node:fs` as the acceptance run's TEST-ONLY tracer hands it to the engine's TypeScript modules (sync-open-trace-preload.ts
// points their `node:fs` imports here): everything of `node:fs`, with the traced functions (replaced on the module object
// by the preload before any of them loads) under their own names, so a named or namespace import calls the traced one.
// Never loaded by a release engine. The names are the preload's TRACED_FS (sync-open-trace.test.ts checks the two agree).
import fs from "node:fs";
export * from "node:fs";
export const openSync = fs.openSync;
export const readFileSync = fs.readFileSync;
export const writeFileSync = fs.writeFileSync;
export const appendFileSync = fs.appendFileSync;
export const readdirSync = fs.readdirSync;
export const opendirSync = fs.opendirSync;
export const realpathSync = fs.realpathSync;
export const statSync = fs.statSync;
export const lstatSync = fs.lstatSync;
export const statfsSync = fs.statfsSync;
export const existsSync = fs.existsSync;
export const accessSync = fs.accessSync;
export const readlinkSync = fs.readlinkSync;
export const rmSync = fs.rmSync;
export const unlinkSync = fs.unlinkSync;
export const rmdirSync = fs.rmdirSync;
export const mkdirSync = fs.mkdirSync;
export const mkdtempSync = fs.mkdtempSync;
export const renameSync = fs.renameSync;
export const copyFileSync = fs.copyFileSync;
export const cpSync = fs.cpSync;
export const linkSync = fs.linkSync;
export const symlinkSync = fs.symlinkSync;
export const chmodSync = fs.chmodSync;
export const lchmodSync = (fs as unknown as Record<string, unknown>).lchmodSync;
export const chownSync = fs.chownSync;
export const lchownSync = fs.lchownSync;
export const utimesSync = fs.utimesSync;
export const lutimesSync = fs.lutimesSync;
export const truncateSync = fs.truncateSync;
export const watch = fs.watch;
export const watchFile = fs.watchFile;
export const createReadStream = fs.createReadStream;
export const createWriteStream = fs.createWriteStream;
export default fs;
