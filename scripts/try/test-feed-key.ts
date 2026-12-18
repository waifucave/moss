// The try's own feed key (scripts/try/run.sh's feed step): an Ed25519 pair made for one try and gone at its end. It is NOT the
// release's key and has nothing to do with the owner's key commands (scripts/release/feed-key.ts and the release step's signing):
// this script neither calls, wraps nor imports them. It uses node:crypto alone, and the feed signature's FORMAT from
// packages/update-feed (`signedMessage`: the label, the file's name and its SHA-512), so the test twin's updater checks the
// try's feed exactly as a release's.
//
//   bun scripts/try/test-feed-key.ts make <key folder>          a new pair; the private half into <folder>/feed-key.pkcs8 (0600,
//                                                                the folder 0700, made new: it must not exist); prints only
//                                                                `public: <base64>` and `fingerprint: <hex>`
//   bun scripts/try/test-feed-key.ts sign <key folder> <file>... each file's signature beside it (`<file>.sig`, the update file's
//                                                                name as signed: its base name); prints the names it signed
//   bun scripts/try/test-feed-key.ts remove <key folder>        the folder and the private half in it, gone
//
// The private half never reaches a log, an output line, an artifact or the kept twin's folder (kept-twin.ts checks that folder
// for it): the folder is the try's temp folder's own, and the try removes it in its cleanup, whatever happened.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { rawPublicKey, signedMessage } from "../../packages/update-feed/src/index";

/** The private half's file in a key folder. */
export const PRIVATE_FILE = "feed-key.pkcs8";

/** PKCS#8's header for an Ed25519 private key, before the 32 secret bytes: what kept-twin.ts looks for, in bytes and in base64. */
export const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** The public half's fingerprint: the first 16 bytes of its SHA-256, in hex. */
export function fingerprint(publicKey: string): string {
  return createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex").slice(0, 32);
}

/** Makes the pair in a NEW folder (0700) and the private half's file (0600); returns the public half and its fingerprint. */
export function makeKey(dir: string): { publicKey: string; fingerprint: string } {
  if (existsSync(dir)) throw new Error(`${dir} is there already: the key folder is made new`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const pair = generateKeyPairSync("ed25519");
  const file = join(dir, PRIVATE_FILE);
  writeFileSync(file, pair.privateKey.export({ format: "der", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
  chmodSync(file, 0o600);
  const publicKey = rawPublicKey(pair.publicKey);
  return { publicKey, fingerprint: fingerprint(publicKey) };
}

function privateKeyOf(dir: string) {
  const file = join(dir, PRIVATE_FILE);
  const st = lstatSync(file);
  if (!st.isFile() || (st.mode & 0o077) !== 0) throw new Error(`${file} isn't a private file (0600)`);
  return createPrivateKey({ key: readFileSync(file), format: "der", type: "pkcs8" });
}

/** The public half of the folder's key. */
export function publicKeyIn(dir: string): string {
  return rawPublicKey(createPublicKey(privateKeyOf(dir)));
}

/** Signs `file` as the update file named by its base name (packages/update-feed's message format) and writes `<file>.sig`. */
export function signFile(dir: string, file: string): string {
  const bytes = new Uint8Array(readFileSync(file));
  const signature = sign(null, signedMessage(basename(file), bytes), privateKeyOf(dir)).toString("base64");
  writeFileSync(`${file}.sig`, signature);
  return `${file}.sig`;
}

/** Removes the key folder. */
export function removeKey(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

if (import.meta.main) {
  const [verb, dir, ...files] = process.argv.slice(2);
  try {
    if (verb === "make" && dir !== undefined && files.length === 0) {
      const k = makeKey(dir);
      console.log(`public: ${k.publicKey}`);
      console.log(`fingerprint: ${k.fingerprint}`);
    } else if (verb === "sign" && dir !== undefined && files.length > 0) {
      for (const f of files) console.log(`signed: ${basename(signFile(dir, f))}`);
    } else if (verb === "remove" && dir !== undefined && files.length === 0) {
      removeKey(dir);
      console.log("removed");
    } else {
      console.error("usage: test-feed-key.ts make <key folder> | sign <key folder> <file>... | remove <key folder>");
      process.exit(2);
    }
  } catch (err) {
    // Never the key: the error's own words name files, not their contents.
    console.error(`test-feed-key: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
