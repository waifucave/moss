// The simulator tool against a REAL simulator, on a GitHub macOS runner only (ci.yml's `preview-device` job): it builds the small app beside it, starts a
// simulator and prints what the helper really answers.
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { downloadPinned } from "../release/plugin-staging";
import { onRunner, previewPhone, readManifest } from "./preview-device-step";

const REPO = resolve(import.meta.dir, "..", "..");
if (!onRunner() || process.platform !== "darwin") { console.error("simulator-real: runs on GitHub's macOS runners only"); process.exit(2); }

const row = (line: string) => console.log(`ROW simulator ${line.replace(/\s+/g, " ")}`);
const sh = async (argv: string[], ms = 420_000) => {
  const p = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill("SIGKILL"), ms);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { out, err, code };
};
const must = async (argv: string[], ms?: number) => {
  const r = await sh(argv, ms);
  if (r.code !== 0) throw new Error(`${argv.slice(0, 4).join(" ")} ended with ${r.code}: ${(r.err || r.out).slice(-1500)}`);
  return r.out;
};

const dir = mkdtempSync(join(tmpdir(), "simulator-real-"));

async function helper(): Promise<string> {
  const d = readManifest().downloads.baguette!;
  const bytes = await downloadPinned(d);
  const archive = join(dir, "helper.tar.gz");
  writeFileSync(archive, bytes);
  const to = join(dir, "helper");
  mkdirSync(to);
  await must(["/usr/bin/tar", "-xzf", archive, "-C", to]);
  const root = join(to, d.root!);
  row(`helper archive_bytes=${bytes.length} unpacked_kb=${(await must(["/usr/bin/du", "-sk", root])).split("\t")[0]}`);
  const program = join(root, "Baguette");
  chmodSync(program, 0o755);
  return program;
}

async function sampleApp(): Promise<string> {
  const app = join(dir, "Sample.app");
  mkdirSync(app);
  cpSync(join(REPO, "scripts/acceptance/simulator-sample/Info.plist"), join(app, "Info.plist"));
  await must(["/usr/bin/xcrun", "-sdk", "iphonesimulator", "swiftc", "-target", "arm64-apple-ios17.0-simulator", "-parse-as-library", "-O", join(REPO, "scripts/acceptance/simulator-sample/Sample.swift"), "-o", join(app, "Sample")]);
  await must(["/usr/bin/codesign", "-s", "-", "-f", app]);
  return app;
}

const [program, app] = await Promise.all([helper(), sampleApp()]);
const phone = previewPhone(JSON.parse(await must(["/usr/bin/xcrun", "simctl", "list", "devices", "available", "-j"])).devices);
if (!phone) throw new Error("this runner has no iPhone simulator");
const simctl = (...a: string[]) => sh(["/usr/bin/xcrun", "simctl", ...a]);
let at = Date.now();
await simctl("boot", phone.udid);
await simctl("bootstatus", phone.udid, "-b");
row(`started ${phone.name} ms=${Date.now() - at}`);
try {
  row(`device_hub=${JSON.stringify((await simctl("spawn", phone.udid, "notifyutil", "-g", "com.apple.coredevice.dtuhidd.active")).out)}`);
  const child = Bun.spawn([program, "input", "--udid", phone.udid], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  let rest = "";
  const decoder = new TextDecoder();
  const ask = async (data: object, show = 700): Promise<Record<string, any>> => {
    const from = Date.now();
    child.stdin.write(JSON.stringify(data) + "\n");
    child.stdin.flush();
    while (!rest.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) throw new Error("the helper ended");
      rest += decoder.decode(value, { stream: true });
    }
    const line = rest.slice(0, rest.indexOf("\n"));
    rest = rest.slice(line.length + 1);
    row(`ask ${JSON.stringify(data)} ms=${Date.now() - from} chars=${line.length} ${show ? line.slice(0, show) : ""}`);
    return JSON.parse(line);
  };
  const flat = (n: any, depth = 0): string[] => {
    const f = n.frame;
    const own = `${"-".repeat(depth)}${n.role}/${n.subrole} l=${JSON.stringify(n.label)} v=${JSON.stringify(n.value)} t=${JSON.stringify(n.title)} i=${JSON.stringify(n.identifier)} ${[f.x, f.y, f.width, f.height].map(Math.round).join(",")}${n.enabled ? "" : " OFF"}${n.focused ? " FOCUS" : ""}${n.hidden ? " HIDDEN" : ""}${n.activationPoint ? " A" + JSON.stringify(n.activationPoint) : ""}`;
    return [own, ...n.children.flatMap((c: any) => flat(c, depth + 1))];
  };
  const read = async (what: string) => {
    const r = await ask({ type: "describe_ui" }, 0);
    if (!r.ok) { row(`tree ${what} NOT READ ${JSON.stringify(r)}`); return r; }
    row(`tree ${what} keys=${Object.keys(r).join(",")} screen=${JSON.stringify(r.tree.screen)}`);
    for (const l of flat(r.tree)) console.log(`   ${l}`);
    return r;
  };
  const size = (r: any) => ({ width: r.tree.screen.width, height: r.tree.screen.height });
  const find = (n: any, id: string): any => n.identifier === id || n.label === id ? n : n.children.map((c: any) => find(c, id)).find(Boolean);
  const mid = (n: any) => ({ x: n.frame.x + n.frame.width / 2, y: n.frame.y + n.frame.height / 2 });
  const png = async (what: string) => {
    const file = join(dir, `${what}.png`);
    await simctl("io", phone.udid, "screenshot", "--type=png", file);
    const b = readFileSync(file);
    row(`picture ${what} ${b.readUInt32BE(16)}x${b.readUInt32BE(20)} bytes=${b.length}`);
  };

  row(`install ${JSON.stringify(await simctl("install", phone.udid, app))}`);
  row(`launch ${JSON.stringify(await simctl("launch", "--terminate-running-process", phone.udid, "com.waifucave.moss.sample"))}`);
  await read("just after launch");
  await Bun.sleep(4000);
  const first = await read("app");
  await png("portrait");
  const field = find(first.tree, "name-field");
  await ask({ type: "tap", ...mid(field), ...size(first) });
  await Bun.sleep(2500);
  await read("field tapped");
  await ask({ type: "type", text: "Luna" });
  await Bun.sleep(1000);
  await ask({ type: "paste", text: " é日" });
  await Bun.sleep(1000);
  await read("typed and pasted");
  await ask({ type: "key", code: "Enter" });
  await Bun.sleep(1000);
  const greet = find((await ask({ type: "describe_ui" }, 0)).tree, "Greet");
  await ask({ type: "tap", ...mid(greet), ...size(first) });
  await Bun.sleep(1500);
  await read("greeted");
  await ask({ type: "describe_ui", ...mid(greet) }, 1500);
  await ask({ type: "tap", ...mid(find(first.tree, "More")), ...size(first), then_describe_ui: true }, 1500);
  await read("second page");
  row(`link ${JSON.stringify(await simctl("openurl", phone.udid, "mosssample://came-in"))}`);
  await Bun.sleep(3000);
  await read("after the link");
  await ask({ type: "button", button: "home" });
  await Bun.sleep(2500);
  await read("home");
  await simctl("launch", phone.udid, "com.waifucave.moss.sample");
  for (const to of ["landscape-left", "landscape-right", "portrait"]) {
    row(`rotate ${to} ${JSON.stringify(await sh([program, "orientation", "--udid", phone.udid, to]))}`);
    await Bun.sleep(3000);
    await read(to);
    await png(to);
  }
  await ask({ type: "button", button: "lock" });
  await Bun.sleep(2500);
  await read("locked");
  await ask({ type: "button", button: "lock" });
  await Bun.sleep(2500);
  await read("awake again");
  child.stdin.end();
  await child.exited;
} finally {
  await simctl("shutdown", phone.udid);
}
