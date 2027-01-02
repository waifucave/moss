import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore, type SecretStore } from "../../src/auth/secret-store";
import {
  CODEX_SECRET_NAMES,
  CREDENTIAL_MATERIAL_NAMES,
  CodexAuthStore,
  clearCredentialMaterial,
  migrateLegacyCredentialMaterial,
  readCredentialMaterial,
  readOpenAiApiKey,
  writeCredentialMaterial,
  writeOpenAiApiKey,
  type CredentialMaterial,
} from "../../src/auth/credential-material";
import { OPENAI_API_KEY_SECRET } from "../../src/providers/manager";
import { createHostCredentialBroker, sessionCredentialAllowlist } from "../../src/runtime-sdk/host-credentials";

function store(): FileSecretStore {
  return new FileSecretStore(mkdtempSync(join(tmpdir(), "moss-cred-material-")));
}

// -------------------------------------------------------------------------------------------
// mirror of clover-sdk v0.0.4 keychain-store.ts coerceMaterial — the child's parser; not
// exported. Copied here (api-key + oauth arms only, the only two MOSS ever writes) so this test
// verifies the ACTUAL contract the spawned child enforces, independent of our own module's
// internal validation, which could drift from the child's without anyone noticing.
// -------------------------------------------------------------------------------------------
const MATERIAL_KINDS = new Set(["api-key", "bearer", "oauth", "aws", "gcp-service-account", "gcp-access-token"]);
function coerceMaterial(value: unknown): CredentialMaterial | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.kind !== "string" || !MATERIAL_KINDS.has(v.kind)) return undefined;
  switch (v.kind) {
    case "api-key":
      return typeof v.key === "string" ? { kind: "api-key", key: v.key } : undefined;
    case "oauth":
      return typeof v.accessToken === "string"
        ? {
            kind: "oauth",
            accessToken: v.accessToken,
            ...(typeof v.refreshToken === "string" ? { refreshToken: v.refreshToken } : {}),
            ...(typeof v.expiresAt === "number" ? { expiresAt: v.expiresAt } : {}),
            ...(typeof v.accountId === "string" ? { accountId: v.accountId } : {}),
            ...(typeof v.idToken === "string" ? { idToken: v.idToken } : {}),
          }
        : undefined;
    // (bearer / aws / gcp arms omitted here — no test below exercises a bearer round-trip through
    // this file's own coerceMaterial mirror yet, even though MOSS's console-broker DOES write
    // "bearer" material as of Winter Phase 10a; see the tripwire test's own comment above)
    default:
      return undefined;
  }
}

/** Mirror of clover-sdk v0.0.32 keychain-store.ts `parseStoredCredentialMaterial` (not exported):
 *  the child's parse of a credential string the HOST answered over `credential_resolve`. */
function parseStoredMaterialMirror(raw: string): CredentialMaterial {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("malformed: not valid JSON credential material");
  }
  const material = coerceMaterial(parsed);
  if (material === undefined) throw new Error("malformed: not a recognized credential material shape");
  return material;
}

describe("child-parser contract (clover-sdk coerceMaterial)", () => {
  test("WS-25 §7: what the daemon's credential_resolve answers for a stored oauth record parses on the child (refresh token withheld), and an api key too", async () => {
    const s = store();
    await new CodexAuthStore(s).save({
      accessToken: "a", refreshToken: "r", idToken: "i", accountId: "acc", expiresAt: 1_800_000_000_000,
    });
    await writeCredentialMaterial(s, "deepseek:default", { kind: "api-key", key: "sk-test" });
    const broker = createHostCredentialBroker({ secrets: s, keychainService: "ws25.credential-material.test" });
    const allow = sessionCredentialAllowlist({ provider: { providerId: "codex-oauth", authRef: { kind: "keychain", account: "codex-oauth:default" } } } as never, {});
    const resolve = broker.resolverFor(allow);
    const signal = new AbortController().signal;
    const oauth = await resolve({ ref: { kind: "keychain", account: "codex-oauth:default" } }, { signal });
    if (!oauth.ok) throw new Error(`expected an answer, got ${oauth.reason}`);
    expect(parseStoredMaterialMirror(oauth.material)).toEqual({ kind: "oauth", accessToken: "a", expiresAt: 1_800_000_000_000, accountId: "acc", idToken: "i" });
    const key = await resolve({ ref: { kind: "keychain", account: "deepseek:default" } }, { signal });
    if (!key.ok) throw new Error(`expected an answer, got ${key.reason}`);
    expect(parseStoredMaterialMirror(key.material)).toEqual({ kind: "api-key", key: "sk-test" });
    expect(() => parseStoredMaterialMirror("{not json")).toThrow("malformed");
  });

  test("tripwire (hotfix review r1, m2): the installed clover-sdk is the version the coerceMaterial mirror above was copied from — re-diff it on a bump", () => {
    // the coerceMaterial mirror above was copied from this version — re-diff it on a bump
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve("@waifucave/clover-agent-sdk/package.json");
    const pkg = require(pkgPath) as { version: string };
    // 0.0.9 → 0.0.10 → 0.0.11 → 0.0.12 (Winter Phase 10b, D1-5/D1-9 pins; re-diffed for fix rounds
    // 1 and 3): at 0.0.12 the re-diff was a `git diff 4f76696 HEAD --
    // packages/runtime/src/provider/keychain-store.ts` in that same sibling checkout (branch main,
    // commit a40303e, `packages/runtime/package.json` version 0.0.12) and came back EMPTY — the
    // child's parser is byte-identical to the 0.0.11 source the paragraph below describes, so that
    // line-by-line account stands unchanged and nothing in the mirror needed to move.
    //
    // this mirror WAS re-diffed at 0.0.11, line by line, against a local sibling checkout of the
    // `clover-sdk` repo (branch main, commit 4f76696, `package.json` version 0.0.11) —
    // `packages/runtime/src/provider/keychain-store.ts`'s own `coerceMaterial` (its
    // `MATERIAL_KINDS` at line 124, the function at lines 134-171).
    // Confirmed semantically identical to this file's mirror (lines 32-56) for every arm the mirror
    // implements: the `MATERIAL_KINDS` set is byte-identical (same six kinds, same order); the
    // `api-key` arm is identical; the `oauth` arm is identical (`accessToken` required,
    // `refreshToken`/`expiresAt`/`accountId`/`idToken` all optional via the same conditional-spread
    // pattern); the `bearer` arm is identical, including the optional `expiresAt` (the SDK's own
    // P10a-4 comment there names the exact same host-brokered-Console-refresh reason this repo's
    // `credential-material.ts` doc gives for the same field). The only divergence is the SDK's
    // `aws`/`gcp-service-account`/`gcp-access-token` arms, which this mirror deliberately omits
    // (falls through to `default: undefined`, matching the child's own refusal for a kind MOSS
    // never sends) — an intentional narrowing already documented above, not a drift. Re-diff again
    // on the next bump.
    //
    // 0.0.12 → 0.0.13 (Winter Phase 11, WS-20 catalog release): `git diff v0.0.12 v0.0.13 --
    // packages/runtime/src/provider/keychain-store.ts` in the sibling checkout came back EMPTY
    // (0 lines) — the 0.0.13 release touched only provider-catalog + version stamps; the mirror
    // stands unchanged.
    //
    // 0.0.13 → 0.0.14 (the Codex usage-limit hotfix): `git diff v0.0.13 v0.0.14 --
    // packages/runtime/src/provider/keychain-store.ts` came back EMPTY (0 lines) — only
    // provider-runtime/src/errors.ts and version stamps moved; the mirror stands unchanged.
    //
    // 0.0.14 → 0.0.15 (task-frame + spawn-surface parity): `git diff v0.0.14 v0.0.15 --
    // packages/runtime/src/provider/keychain-store.ts` came back EMPTY (0 lines); the mirror stands
    // unchanged.
    //
    // 0.0.15 → 0.0.16 (request-layout + background-delivery parity): `git diff v0.0.15 v0.0.16 --
    // packages/runtime/src/provider/keychain-store.ts` came back EMPTY (0 lines) too; the mirror
    // stands unchanged.
    //
    // 0.0.16 → 0.0.17 (the two web tools): `git diff v0.0.16 v0.0.17 --
    // packages/runtime/src/provider/keychain-store.ts` is +29/-0 and touches NOTHING the mirror
    // covers — it ADDS `KeychainSecretReader`/`createKeychainSecretReader`, the RAW single-item read
    // a TOOL's key (the Exa search key) is resolved through, beside the provider-credential `get`
    // this mirror describes. `coerceMaterial` itself, its `MATERIAL_KINDS` set and every arm are
    // untouched, so the line-by-line account below stands unchanged. (The raw reader deliberately
    // interprets nothing — `provider/tool-secret.ts` accepts a BARE key string as well as
    // `{"kind":"api-key",…}` — which is exactly why it is NOT a second thing for this mirror to
    // mirror: no `CredentialMaterial` parse happens on that path at all.)
    //
    // 0.0.17 → 0.0.20 (the dist-session parity fixes; 0.0.18 and 0.0.19 were tagged but never
    // published): `git diff v0.0.17 v0.0.20 -- packages/runtime/src/provider/keychain-store.ts` came
    // back EMPTY (0 lines); the mirror stands unchanged.
    //
    // 0.0.20 → 0.0.22 (WS-21, the shared ~/.moss/sdk home; 0.0.21 was tagged but its release CI
    // failed on pre-existing, unrelated defects and was never published): `git diff v0.0.20 v0.0.22
    // -- packages/runtime/src/provider/keychain-store.ts` came back EMPTY (0 lines); the mirror
    // stands unchanged.
    //
    // 0.0.22 → 0.0.24 (the first-party catalog refresh + the Anthropic adapter fix; 0.0.23 was published
    // but never pinned): `git diff v0.0.22 <0.0.24> -- packages/runtime/src/provider/keychain-store.ts`
    // came back EMPTY (0 lines); the mirror stands unchanged.
    //
    // 0.0.24 → 0.0.27 (WS-23; 0.0.25 and 0.0.26 were tagged but never published): `git diff v0.0.24
    // v0.0.27 -- packages/runtime/src/provider/keychain-store.ts` came back EMPTY (0 lines); the mirror
    // stands unchanged.
    //
    // 0.0.27 → 0.0.28 (WS-24 follow-ups): `git diff v0.0.27 v0.0.28 --
    // packages/runtime/src/provider/keychain-store.ts` came back EMPTY (0 lines); the mirror stands
    // unchanged.
    //
    // 0.0.28 → 0.0.29 (security: no-autoload build flags): `git diff v0.0.28 v0.0.29 --
    // packages/runtime/src/provider/keychain-store.ts` came back EMPTY (0 lines); the mirror stands
    // unchanged.
    //
    // 0.0.29 → 0.0.30 (WS-25: MCP OAuth + prompt-free credentials): `git diff v0.0.29 v0.0.30 --
    // packages/runtime/src/provider/keychain-store.ts` is +70/-0 and changes NOTHING the mirror covers:
    // `coerceMaterial`, `MATERIAL_KINDS` and every arm are byte-identical. It ADDS (1) `KeychainRawStore` /
    // `createKeychainRawStore`, an uninterpreted read/write/remove store (the MCP OAuth token and client
    // records, JSON the SDK validates itself -- no `CredentialMaterial` parse on that path), and (2)
    // `parseStoredCredentialMaterial(raw, ref)`: `JSON.parse` then `coerceMaterial`, "malformed" when either
    // fails -- the SAME interpretation `get` applies, now for a string that arrives OVER THE CONTROL CHANNEL
    // (a host-brokered child receives the item's string from the daemon's `credential_resolve` instead of
    // reading the Keychain). That makes the daemon's ANSWER a second producer this contract must hold for:
    // `parseStoredMaterialMirror` below mirrors it, and the test after this one sends the broker's real
    // answer for an oauth record (refresh token withheld) through it.
    //
    // 0.0.30 → 0.0.31 (init-order fix): `git diff v0.0.30 v0.0.31 --
    // packages/runtime/src/provider/keychain-store.ts` came back EMPTY (0 lines); the mirror stands unchanged.
    // 0.0.31 → 0.0.32 (reconnect deadlock fix): keychain-store.ts diff EMPTY again; the mirror stands.
    // 0.0.32 → 0.0.33 (WS-27): keychain-store.ts diff EMPTY again; the mirror stands.
    // 0.0.33 → 0.0.34: keychain-store.ts gained only the test-only WINTER_TEST_KEYCHAIN in-memory backend;
    // parseStoredCredentialMaterial is untouched, so the mirror stands.
    // 0.0.34 → 0.0.35 (Sonnet 5.5 catalog rows): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.35 → 0.0.36 (tool-result images): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.36 → 0.0.38 (the tool-surface rework; 0.0.37 never published): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.38 → 0.0.39 (host messaging): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.39 → 0.0.40 (per-call tool-result frames): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.40 → 0.0.41 (host-declared concurrentTools): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.41 → 0.0.43 (clean-room rewrite; 0.0.42 never published): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.43 → 0.0.44 (mid-turn fold, clearQueuedInput): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.44 → 0.0.46 (exit on host death; 0.0.45 never published): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.46 → 0.0.47 (system/reasoning_progress, Claude display "updates"): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.47 → 0.0.48 (Claude "summarized" again, more summary rows, unverified-org fallback): the keychain-store
    // module of the two PUBLISHED runtime bundles (and its .d.ts) is byte-identical; the mirror stands.
    // 0.0.48 → 0.0.49 (mid-stream Anthropic error frames explained and classified by type): keychain-store.ts
    // untouched in source; its region of the published runtime bundle (and its .d.ts) is byte-identical; the mirror stands.
    // 0.0.49 → 0.0.50 (GPT-6.1 Sol catalog rows): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.50 → 0.0.51 (codex-oauth rows' 872K window): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.51 → 0.0.52 (compaction transcript note, pre_tokens estimate): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.52 → 0.0.53 (host-tool images reach the model): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.53 → 0.0.54 (sandbox violations reach the model): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.54 → 0.0.55 (free-text questions, case-variant write roots): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.55 → 0.0.63 (A-M1: the packages are @waifucave/moss-*): keychain-store.ts diff is its three import
    // specifiers only (`git diff v0.0.55 HEAD -- packages/runtime/src/provider/keychain-store.ts`); the mirror stands.
    // 0.0.64 → 0.0.65 (A-M2's review): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.63 → 0.0.64 (A-M2: every provider a model plugin): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.65 → 0.0.69 (A-M3's 0.0.66 and 0.0.67, K-M3's ACP package and stopTask): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.69 → 0.0.70 (A's F8: what a command leaves running is adopted): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.70 → 0.0.71 (F8's review: the notification frame): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.71 → 0.0.72 (#281's follow-up: the look-alike map): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.72 → 0.0.75 (the Linux sandbox, tighten-only settings files, the compiled adapter fallback): keychain-store.ts
    // diff EMPTY; the mirror stands.
    // 0.0.75 → 0.0.76 (the floor's `**` globs, Grep's path-before-size order): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.76 → 0.0.77 (no-follow file writes, the file tools' write roots): keychain-store.ts diff EMPTY; the mirror stands.
    // 0.0.77 → 0.0.78 (a write whose target moved mid-check refused as moved; errno errors as tool errors): `git diff
    // v0.0.77 v0.0.78 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.78 → 0.0.79 (a path the process can't read denies only that call): `git diff v0.0.78 v0.0.79 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.79 → 0.0.80 (edits by the model's hand-set strength): `git diff v0.0.79 v0.0.80 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.80 → 0.0.81 (a tool that returns in one session is never referenced against an eager declaration):
    // `git diff v0.0.80 v0.0.81 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.81 → 0.0.82 (a tool the request offers is never refused after a reopen): `git diff v0.0.81 v0.0.82 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.82 → 0.0.83 (reasoning native-only, the ACP error result, the catalog): `git diff v0.0.82 v0.0.83 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.83 → 0.0.84 (the runtime starts on Windows): `git diff v0.0.83 v0.0.84 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.84 → 0.0.85 (a host tool named like a built-in is offered as the host wrote it; the catalog refresh): `git diff v0.0.84
    // v0.0.85 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.85 → 0.0.86 (host tools under a built-in's name lose its approvals; the thinking control per row): `git diff v0.0.85
    // v0.0.86 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.86 → 0.0.87 (a host's PreToolUse hook may answer a call itself): `git diff v0.0.86 v0.0.87 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.87 → 0.0.88 (Windows file rules: a path outside a rule's folder, network and device paths): `git diff v0.0.87 v0.0.88 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.88 → 0.0.89 (Linux: the held-names walk has one budget per command and fails closed): `git diff v0.0.88 v0.0.89 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.89 → 0.0.90 (Linux: the held-names patterns gathered once, the walk's order and shares): `git diff v0.0.89
    // v0.0.90 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.90 → 0.0.91 (the `./sandbox` entry; Linux: swaps moved aside by identity, the opt-in sweep, never delete): `git diff
    // v0.0.90 v0.0.91 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.91 → 0.0.92 (Linux: an inner root kept writable, the not-writable line on every command, mounts re-applied):
    // `git diff v0.0.91 v0.0.92 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.92 → 0.0.93 (a round's hooks start together, the call id in MCP _meta, Read's not-text refusal): `git diff
    // v0.0.92 v0.0.93 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.93 → 0.0.95 (allowRead enforced; whose inline sandbox; Linux binds by descriptor; source reads honour the host's
    // allows): `git diff v0.0.93 v0.0.95 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.95 → 0.0.97 (path-recheck leaves out an allow with any writable ancestor; macOS nests allows by depth):
    // `git diff v0.0.95 v0.0.97 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.97 → 0.0.98 (the launcher stages, sandboxFor, walkStops where a mount is): `git diff v0.0.97 v0.0.98 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.98 → 0.0.99 (sandboxFor across an embedded Worker, unixSocketRoots on macOS): `git diff v0.0.98 v0.0.99 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.99 → 0.0.101 (an answer merged with the person's denies; other names of a file; rewind's write check):
    // `git diff v0.0.99 v0.0.101 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.101 → 0.0.102 (allowWriteWithin; ruleSandboxPathsFor): `git diff v0.0.99 v0.0.102 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.102 → 0.0.103 (deny patterns through links; read walks; served write roots): `git diff v0.0.102 v0.0.103 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.103 → 0.0.104 (Windows `//` rules; Linux write roots bound as probed; networkNamespace): `git diff v0.0.103 v0.0.104 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.105 → 0.0.106 (Linux: a write root not there yet is made, or left out and named on the result): `git diff v0.0.105
    // v0.0.106 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.106 → 0.0.107 (Linux: folders made for protection kept at a command's end; writeRootsReadOnly; shallowest-first binds): the
    // keychain store file is unchanged in that release; the mirror stands.
    // 0.0.107 → 0.0.108 (faster modes as catalog rows): `git diff v0.0.107 v0.0.108 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.108 → 0.0.110 (Responses WebSocket, Anthropic threads, fewer fsyncs, hook_batch): the keychain store file is unchanged in
    // those releases (checked 2026-12-10: `git diff v0.0.108 v0.0.110 -- packages/runtime/src/provider/keychain-store.ts` EMPTY); the mirror stands.
    // 0.0.110 → 0.0.113 (sandbox profile as a file, too-many-mounts, Query.runCommand, keyed sockets, the holder's exit code): the keychain store file is unchanged
    // (checked 2026-12-11: `git diff v0.0.110 v0.0.113 -- packages/runtime/src/provider/keychain-store.ts` EMPTY); the mirror stands.
    // 0.0.113 → 0.0.114 (lease identity, Seatbelt prune): checked 2026-12-12 with `git diff v0.0.113 v0.0.114 --
    // packages/runtime/src/provider/keychain-store.ts`; the mirror stands.
    // 0.0.114 → 0.0.115 (a failing Bash is a tool error, interrupts drop the request, a compact read profile): checked 2026-12-13 with `git diff v0.0.114 v0.0.115 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.115 → 0.0.116 (the call's live working folder reaches the host): checked 2026-12-13 with `git diff v0.0.115 v0.0.116 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.116 → 0.0.117 (exec, apply_patch, workdir, write_stdin, a stdin pipe: all opt-in): checked 2026-12-15 with `git diff v0.0.116 v0.0.117 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.117 → 0.0.119 (the shell-task kit, exec's top level when offered, path keys without starting git): checked 2026-12-18 with `git diff v0.0.117 v0.0.119 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.119 → 0.0.120 (a host server's per-call `concurrentCalls` answer): checked 2026-12-19 with `git diff v0.0.119 v0.0.120 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.120 → 0.0.121 (the web package's media entry): checked 2026-12-19 with `git diff v0.0.120 v0.0.121 --
    // packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.122 → 0.0.123 (X pictures and WeChat Channels posts): checked 2026-12-20 with
    // `git diff v0.0.122 v0.0.123 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.123 → 0.0.124 (the runtime runs a language model itself): checked 2026-12-22 with
    // `git diff v0.0.123 v0.0.124 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.124 → 0.0.125 (a second stop of the local engine waits for its end): checked 2026-12-22 with
    // `git diff v0.0.124 v0.0.125 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.125 → 0.0.126 (new models): checked 2026-12-23 with
    // `git diff v0.0.125 v0.0.126 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.126 → 0.0.127 (a resumed session's task list; Linux: a command starts while settings are saved): checked 2026-12-23 the same way, EMPTY.
    // 0.0.127 → 0.0.129 (a withdrawn tool offered again; ended models' successors; speech to text): checked 2026-12-23 with
    // `git diff v0.0.127 v0.0.129 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.129 → 0.0.130 (the tokens of a running answer; xAI's address): checked 2026-12-23 the same way, EMPTY.
    // 0.0.130 → 0.0.132 (text to speech; the keyed socket's bytes; Bun 1.4.4): checked 2026-12-23 the same way, EMPTY.
    // 0.0.132 → 0.0.135 (what a session's context holds, a live spoken conversation): checked 2026-12-23 with
    // `git diff v0.0.132 lane/ctl-sdk-0.0.135 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.135 → 0.0.137 (MCP servers' own instructions, Gemini Live 1): checked 2026-12-23 with
    // `git diff v0.0.132 v0.0.137 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.137 → 0.0.139 (a stopped writer's session opens again; a spoken conversation as a plugin's handlers): checked 2026-12-24 with
    // `git diff v0.0.132 v0.0.139 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.139 → 0.0.140 (Linux: a project inside a folder too full to look through keeps its shell): checked 2026-12-24 with
    // `git diff v0.0.132 v0.0.140 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.140 → 0.0.141 (Linux: a project stays writable when a protected file is missing in a folder above it): checked 2026-12-24 with
    // `git diff v0.0.132 v0.0.141 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.141 → 0.0.142 (the host names the git the runtime runs for its own questions): checked 2026-12-24 with
    // `git diff v0.0.132 v0.0.142 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.142 → 0.0.144 (a sign-in that comes back on localhost; apps register as MOSS): checked 2026-12-24 with
    // `git diff v0.0.132 v0.0.144 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.144 → 0.0.145 (the host has a word before each agent of a workflow): checked 2026-12-25 with
    // `git diff v0.0.132 v0.0.145 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.145 → 0.0.147 (a command leaves the project as it was on Linux; the lease on Windows): checked 2026-12-25 with
    // `git diff v0.0.132 v0.0.147 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.147 → 0.0.148 (memory notes and protected folders on Windows): checked 2026-12-25 with
    // `git diff v0.0.132 v0.0.148 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.148 → 0.0.149 (a session's thread loads one model catalog, and a refused call counts as failed): checked 2026-12-25 with
    // `git diff v0.0.132 v0.0.149 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.149 → 0.0.150 (a video's captions in the language spoken, and the person's sign-in once after a refusal): checked 2026-12-25 with
    // `git diff v0.0.132 v0.0.150 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.150 → 0.0.151 (a session's first message never waits for ever on a git question): checked 2026-12-25 with
    // `git diff v0.0.132 v0.0.151 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.151 → 0.0.152 (a command with no sandbox can have its host's launcher in front of it (another computer's live folder)): checked 2026-12-25 with
    // `git diff v0.0.132 v0.0.152 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.152 → 0.0.153 (a copy of the agent that knows the whole conversation shares its parent's cache, and an ordinary agent can still be waited for): checked 2026-12-25 with
    // `git diff v0.0.132 v0.0.153 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.153 → 0.0.155 (how long each model's prompt cache lives, a longer life for a conversation that pauses, Claude on Bedrock cached, and one cache for a copied conversation; what is written to a cache is counted at its own price): checked 2026-12-26 with
    // `git diff v0.0.132 v0.0.155 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.155 → 0.0.156 (a background command has no time limit unless it is given one, and then two hours at most): checked 2026-12-26 with
    // `git diff v0.0.132 v0.0.156 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.156 → 0.0.157 (the models on Amazon Bedrock have prices): checked 2026-12-26 with
    // `git diff v0.0.132 v0.0.157 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.157 → 0.0.159 (a compaction keeps whole tool rounds, tool answers say how much was shown): checked 2026-12-26 with
    // `git diff v0.0.132 v0.0.159 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.159 → 0.0.160 (a failed tool result with a picture no longer stops a conversation): checked 2026-12-26 with
    // `git diff v0.0.132 v0.0.160 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.160 → 0.0.161 (every provider's conversations hold, and a refused one is repaired): checked 2026-12-27 with
    // `git diff v0.0.132 v0.0.161 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.161 → 0.0.162 (Claude on Google Cloud; no waiting on a dead connection after a change of network): checked 2026-12-28 with
    // `git diff v0.0.132 v0.0.162 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.162 → 0.0.163 (a provider that stalls, refuses or answers in pieces is always reported, and the file, search and command tools keep files whole): checked 2026-12-29 with
    // `git diff v0.0.132 v0.0.163 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.163 → 0.0.164 (a turn whose reader leaves ends its retries on the OpenAI adapters too): checked 2026-12-29 with
    // `git diff v0.0.132 v0.0.164 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.164 → 0.0.165 (cut streams and silent ends are told apart, Stop ends a stalled stream at once, Read on large files, the Asian makers' thinking switches and refusals): checked 2026-12-29 with
    // `git diff v0.0.132 v0.0.165 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.165 → 0.0.166 (local models keep the whole conversation, more makers and hosts, announced prices, scripts on other computers): checked 2026-12-29 with
    // `git diff v0.0.132 v0.0.166 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.166 → 0.0.168 (live conversations and decision models of more makers, WebSocket connections that last from step to step, what speech costs, pictures as a plugin's handlers (0.0.167 was not taken here)): checked 2026-12-30 with
    // `git diff v0.0.132 v0.0.168 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.168 → 0.0.169 (what OpenAI's pictures cost before they are made, no cost of a talk before its first count, Google's thoughts counted apart): checked 2026-12-30 with
    // `git diff v0.0.132 v0.0.169 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.169 → 0.0.170 (what a provider says a request cost counts as its cost, summaries and reviews counted): checked 2026-12-31 with
    // `git diff v0.0.132 v0.0.170 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.170 → 0.0.171 (a short temp folder for a session's commands, so programs that keep a socket there start): checked 2027-01-01 with
    // `git diff v0.0.132 v0.0.171 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.171 → 0.0.172 (a frame says when the provider has the session's request): checked 2027-01-01 with
    // `git diff v0.0.132 v0.0.172 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.172 → 0.0.173 (tools, effort and instructions change without losing the cached beginning; families for the other kinds of models): checked 2027-01-01 with
    // `git diff v0.0.132 v0.0.173 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.173 → 0.0.174 (Claude on Bedrock and OpenRouter keeps the cached beginning when tools, effort or instructions change; the organisation's name): checked 2027-01-01 with
    // `git diff v0.0.132 v0.0.174 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    // 0.0.174 → 0.0.175 (a date or plan note, or a tool change, before a reply without a word no longer stops a conversation): checked 2027-01-02 with
    // `git diff v0.0.132 v0.0.175 -- packages/runtime/src/provider/keychain-store.ts` EMPTY; the mirror stands.
    expect(pkg.version).toBe("0.0.175");
  });


  test("CodexAuthStore.save() writes codex-oauth:default as JSON the child's parser accepts, with every field present", async () => {
    const s = store();
    await new CodexAuthStore(s).save({
      accessToken: "a", refreshToken: "r", idToken: "i", accountId: "acc", expiresAt: 1_800_000_000_000,
    });
    const raw = await s.get(CREDENTIAL_MATERIAL_NAMES.codexOauth);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    const coerced = coerceMaterial(parsed);
    expect(coerced).toEqual({
      kind: "oauth", accessToken: "a", refreshToken: "r", idToken: "i", accountId: "acc", expiresAt: 1_800_000_000_000,
    });
    expect(typeof (coerced as { expiresAt: unknown }).expiresAt).toBe("number");
  });

  test("writeOpenAiApiKey() writes openai:default as JSON the child's parser accepts", async () => {
    const s = store();
    await writeOpenAiApiKey(s, "sk-x");
    const raw = await s.get(CREDENTIAL_MATERIAL_NAMES.openai);
    const coerced = coerceMaterial(JSON.parse(raw!));
    expect(coerced).toEqual({ kind: "api-key", key: "sk-x" });
  });

  // WS-19 (W19-2) CHANGED THE WRITE SIDE DELIBERATELY: `clearCredentialMaterial` now DELETES the
  // item (`SecretStore.delete`, which did not exist before) instead of writing an empty string, so
  // a cleared credential leaves no row behind at all. The READ side is unchanged and must stay so —
  // a home written by an older build still holds blanked items, and they must keep reading as
  // absent. Both halves are pinned here, in that order.
  test("clearCredentialMaterial DELETES the record outright (W19-2) — nothing is left behind", async () => {
    const s = store();
    await writeOpenAiApiKey(s, "sk-x");
    await clearCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.openai);
    expect(await s.get(CREDENTIAL_MATERIAL_NAMES.openai)).toBeNull();
    expect(await readCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.openai)).toBeNull();
  });

  test("MIGRATION COMPATIBILITY: a blanked record ('') written by an OLDER build still reads as absent — presence must gate the spawn because the child JSON.parses ANY non-null string", async () => {
    const s = store();
    await s.set(CREDENTIAL_MATERIAL_NAMES.openai, ""); // exactly what pre-WS-19 `clearCredentialMaterial` wrote
    expect(await s.get(CREDENTIAL_MATERIAL_NAMES.openai)).toBe("");
    expect(await readCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.openai)).toBeNull();
  });

  test("writeOpenAiApiKey blanks the legacy raw record so a rotated key is never left live under the old name (hotfix review r1, m4)", async () => {
    const s = store();
    await s.set(OPENAI_API_KEY_SECRET, "sk-old-stale");
    await writeOpenAiApiKey(s, "sk-new");
    expect(await s.get(OPENAI_API_KEY_SECRET)).toBe("");
    expect(await readOpenAiApiKey(s)).toBe("sk-new");
  });
});

describe("migrateLegacyCredentialMaterial", () => {
  test("legacy five present + material absent -> codexOauth migrated, mapped fields, numeric expiresAt", async () => {
    const s = store();
    await s.set(CODEX_SECRET_NAMES.access, "at_legacy");
    await s.set(CODEX_SECRET_NAMES.refresh, "rt_legacy");
    await s.set(CODEX_SECRET_NAMES.id, "id_legacy");
    await s.set(CODEX_SECRET_NAMES.account, "acct_legacy");
    await s.set(CODEX_SECRET_NAMES.expires, "1800000000000");

    const report = await migrateLegacyCredentialMaterial(s);
    expect(report.codexOauth).toBe("migrated");

    const material = await readCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.codexOauth);
    expect(material).toEqual({
      kind: "oauth", accessToken: "at_legacy", refreshToken: "rt_legacy", idToken: "id_legacy",
      accountId: "acct_legacy", expiresAt: 1_800_000_000_000,
    });
    expect(typeof (material as { expiresAt: unknown }).expiresAt).toBe("number");
  });

  test("legacy openai-api-key present -> openai migrated", async () => {
    const s = store();
    await s.set(OPENAI_API_KEY_SECRET, "sk-legacy");
    const report = await migrateLegacyCredentialMaterial(s);
    expect(report.openai).toBe("migrated");
    expect(await readOpenAiApiKey(s)).toBe("sk-legacy");
  });

  test("idempotent: a second run reports present, record byte-identical", async () => {
    const s = store();
    await s.set(OPENAI_API_KEY_SECRET, "sk-legacy");
    await s.set(CODEX_SECRET_NAMES.access, "at_legacy");
    await migrateLegacyCredentialMaterial(s);
    const openaiBefore = await s.get(CREDENTIAL_MATERIAL_NAMES.openai);
    const codexBefore = await s.get(CREDENTIAL_MATERIAL_NAMES.codexOauth);

    const second = await migrateLegacyCredentialMaterial(s);
    expect(second).toEqual({ openai: "present", codexOauth: "present" });
    expect(await s.get(CREDENTIAL_MATERIAL_NAMES.openai)).toBe(openaiBefore);
    expect(await s.get(CREDENTIAL_MATERIAL_NAMES.codexOauth)).toBe(codexBefore);
  });

  test("existing material wins: fresh material + stale legacy -> present, material unchanged", async () => {
    const s = store();
    await writeCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.codexOauth, { kind: "oauth", accessToken: "fresh" });
    await s.set(CODEX_SECRET_NAMES.access, "stale");

    const report = await migrateLegacyCredentialMaterial(s);
    expect(report.codexOauth).toBe("present");
    expect(await readCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.codexOauth)).toEqual({ kind: "oauth", accessToken: "fresh" });
  });

  test("blank legacy -> absent, nothing written", async () => {
    const s = store();
    const report = await migrateLegacyCredentialMaterial(s);
    expect(report).toEqual({ openai: "absent", codexOauth: "absent" });
    expect(await s.get(CREDENTIAL_MATERIAL_NAMES.openai)).toBeNull();
    expect(await s.get(CREDENTIAL_MATERIAL_NAMES.codexOauth)).toBeNull();
  });

  test("missing codex-expires-at -> material without expiresAt", async () => {
    const s = store();
    await s.set(CODEX_SECRET_NAMES.access, "at_legacy");
    const report = await migrateLegacyCredentialMaterial(s);
    expect(report.codexOauth).toBe("migrated");
    const material = await readCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.codexOauth);
    expect(material).toEqual({ kind: "oauth", accessToken: "at_legacy" });
    expect(Object.prototype.hasOwnProperty.call(material, "expiresAt")).toBe(false);
  });

  test("a store whose get throws for one name -> that slot absent, the other slot still processed, no throw", async () => {
    class PartlyThrowingStore implements SecretStore {
      constructor(private readonly inner: SecretStore) {}
      async get(name: string): Promise<string | null> {
        if (name === CODEX_SECRET_NAMES.access) throw new Error("keychain locked");
        return this.inner.get(name);
      }
      async set(name: string, value: string): Promise<void> {
        await this.inner.set(name, value);
      }
      async delete(name: string): Promise<boolean> {
        return await this.inner.delete(name);
      }
    }
    const inner = store();
    await inner.set(OPENAI_API_KEY_SECRET, "sk-legacy");
    const s = new PartlyThrowingStore(inner);

    const report = await migrateLegacyCredentialMaterial(s);
    expect(report.codexOauth).toBe("absent");
    expect(report.openai).toBe("migrated");
  });
});

describe("CodexAuthStore.load()", () => {
  test("material first, fields mapped back, absent optional fields -> null, expiresAt ?? 0", async () => {
    const s = store();
    await writeCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.codexOauth, { kind: "oauth", accessToken: "at_m" });
    const tokens = await new CodexAuthStore(s).load();
    expect(tokens).toEqual({ accessToken: "at_m", refreshToken: null, idToken: null, accountId: null, expiresAt: 0 });
  });

  test("legacy fallback when material absent", async () => {
    const s = store();
    await s.set(CODEX_SECRET_NAMES.access, "at_legacy");
    await s.set(CODEX_SECRET_NAMES.refresh, "rt_legacy");
    await s.set(CODEX_SECRET_NAMES.expires, "1800000000000");
    const tokens = await new CodexAuthStore(s).load();
    expect(tokens).toEqual({ accessToken: "at_legacy", refreshToken: "rt_legacy", idToken: null, accountId: null, expiresAt: 1_800_000_000_000 });
  });

  test("null when both absent", async () => {
    const s = store();
    expect(await new CodexAuthStore(s).load()).toBeNull();
  });

  test("save() writes ONLY the material name — the five legacy names stay untouched/null", async () => {
    const s = store();
    await new CodexAuthStore(s).save({ accessToken: "a", refreshToken: "r", idToken: "i", accountId: "acc", expiresAt: 1 });
    expect(await s.get(CREDENTIAL_MATERIAL_NAMES.codexOauth)).not.toBeNull();
    for (const name of Object.values(CODEX_SECRET_NAMES)) {
      expect(await s.get(name)).toBeNull();
    }
  });

  test("a load→save round-trip of tokens with no expiry does not persist expiresAt: 0 (hotfix review r1, n1)", async () => {
    const s = store();
    await writeCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.codexOauth, { kind: "oauth", accessToken: "at_m" }); // no expiresAt stored
    const authStore = new CodexAuthStore(s);
    const loaded = await authStore.load();
    expect(loaded?.expiresAt).toBe(0); // OAuthTokens' own "unknown expiry" default (load()'s `?? 0`)
    await authStore.save(loaded!);
    const material = await readCredentialMaterial(s, CREDENTIAL_MATERIAL_NAMES.codexOauth);
    expect(material).toEqual({ kind: "oauth", accessToken: "at_m" });
    expect(Object.prototype.hasOwnProperty.call(material, "expiresAt")).toBe(false);
  });
});

describe("readOpenAiApiKey", () => {
  test("material first", async () => {
    const s = store();
    await writeOpenAiApiKey(s, "sk-m");
    await s.set(OPENAI_API_KEY_SECRET, "sk-legacy"); // material must win over legacy
    expect(await readOpenAiApiKey(s)).toBe("sk-m");
  });

  test("legacy fallback", async () => {
    const s = store();
    await s.set(OPENAI_API_KEY_SECRET, "sk-legacy");
    expect(await readOpenAiApiKey(s)).toBe("sk-legacy");
  });

  test("null when both absent", async () => {
    const s = store();
    expect(await readOpenAiApiKey(s)).toBeNull();
  });
});
