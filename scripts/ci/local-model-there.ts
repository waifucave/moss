// Whether the model's files are where a person's engine fetches them (packages/core/src/local-model/model.ts): each address is asked for its size, and
// no file is downloaded.
//
//   bun scripts/ci/local-model-there.ts
import { MOSS_LOCAL_MODEL } from "../../packages/core/src/local-model/model";

let wrong = 0;
for (const f of [MOSS_LOCAL_MODEL.weights, MOSS_LOCAL_MODEL.vision, MOSS_LOCAL_MODEL.license.file]) {
  let said = "";
  for (let i = 0; i < 4; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 2_000 * 2 ** i));
    const r = await fetch(f.url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(30_000) }).catch((err: Error) => err);
    said = r instanceof Error ? r.message : `${r.status}, ${r.headers.get("content-length")} bytes`;
    // Asked again only while the server is briefly unwell, as any download is.
    if (!(r instanceof Error) && r.status !== 429 && r.status < 500) break;
  }
  const ok = said === `200, ${f.bytes} bytes`;
  if (!ok) wrong++;
  console.log(`${ok ? "ok   " : "FAIL "} ${f.url}: ${said}${ok ? "" : `, not 200 and ${f.bytes} bytes`}`);
}
process.exit(wrong === 0 ? 0 : 1);
