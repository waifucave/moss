import { mkdirSync, writeFileSync } from "node:fs";
const out = process.argv[2]!; mkdirSync(out, { recursive: true });
const r = await Bun.build({ entrypoints: [`${import.meta.dir}/page.ts`], target: "browser", minify: false });
if (!r.success) { console.error(r.logs); process.exit(1); }
writeFileSync(`${out}/page.html`, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden;background:#fff;color:#222;font:13px system-ui}#bar{position:absolute;inset:0 0 auto;height:44px;z-index:2;display:flex;gap:8px;align-items:center;padding:0 14px;background:rgb(255 255 255/86%);border-bottom:1px solid #0001}.tab{display:inline-flex;gap:8px;align-items:center;width:150px;height:30px;padding:0 10px;border-radius:9px;background:#0000000a}main{position:absolute;inset:0;overflow:auto;padding:60px 200px}</style><body></body><script>${(await r.outputs[0]!.text()).replaceAll("</script", "<\\/script")}</script>`);
