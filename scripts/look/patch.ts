// Temporary: what takes MOSS Code's window to New session in step 105 (removed again before this branch is joined). Patches the checkout in place.
import { readFileSync, writeFileSync } from "node:fs";
function sub(path: string, pairs: [string, string][]): void {
  let s = readFileSync(path, "utf8");
  for (const [a, b] of pairs) { if (s.split(a).length !== 2) throw new Error(`${path}: ${s.split(a).length - 1} times: ${a.slice(0, 80)}`); s = s.replace(a, () => b); }
  writeFileSync(path, s);
}
sub("plugins/moss/plugins/shell/client/Shell.tsx", [
  ["  const navigate = (asked: ShellRoute, looking?: string) => {\n", `  const navigate = (asked: ShellRoute, looking?: string) => {
    console.warn("LOOK " + Math.round(performance.now()) + " navigate " + JSON.stringify(asked) + " by " + (new Error().stack ?? "").split("\\n").slice(2, 9).map((l) => l.trim().replace(/\\(.*\\//, "(")).join(" < "));
`],
  ["  const goBack = walk(-1), goForward = walk(1);\n", `  const goBack = walk(-1), goForward = walk(1);
  useEffect(() => { console.warn("LOOK " + Math.round(performance.now()) + " route " + routeKey); }, [routeKey]);
  useEffect(() => { console.warn("LOOK " + Math.round(performance.now()) + " places " + places.at + " of " + places.list.map((p) => p.route + (p.params.session ?? "").slice(-4)).join(",")); }, [places]);
  useEffect(() => {
    console.warn("LOOK " + Math.round(performance.now()) + " the shell is made");
    const say = (e: Event) => { const k = e as KeyboardEvent, m = e as MouseEvent, t = e.target as Element; console.warn("LOOK " + Math.round(performance.now()) + " " + e.type + " " + (k.key ?? m.clientX + "," + m.clientY) + (k.metaKey ? " meta" : "") + (k.repeat ? " repeat" : "") + " on " + t.tagName + "." + String(t.className ?? "").slice(0, 60) + " " + (t.closest?.("button")?.getAttribute("aria-label") ?? "")); };
    for (const n of ["keydown", "keyup", "pointerdown", "pointerup", "click"]) document.addEventListener(n, say, true);
    return () => { console.warn("LOOK the shell goes"); for (const n of ["keydown", "keyup", "pointerdown", "pointerup", "click"]) document.removeEventListener(n, say, true); };
  }, []);
`],
]);
sub("scripts/acceptance/code-turns-step.ts", [
  ["  const drawn = (what: string, selector: string) => until(what, 30_000, () => holding(selector));", "  const drawn = (what: string, selector: string) => until(what, 6_000, () => holding(selector));"],
  ["  const part = async (what: string, run: () => Promise<string>) => {\n", `  const part = async (what: string, run: () => Promise<string>) => {
    if (!what.startsWith("keys from the message box")) return;
    const rounds = Number(process.env.LOOK_ROUNDS ?? "40");
    let bad = 0;
    for (let i = 0; i < rounds; i++) {
      const from = cdp.console.length;
      let why = "";
      await clearBox().catch(() => undefined);
      try { await run(); } catch (err) { bad++; why = String((err as Error).message).slice(0, 120); }
      if (why !== "" || i === 1) console.error(\`LOOK round \${i} \${why === "" ? "good" : "BAD " + why}\\n\` + cdp.console.slice(from).filter((e) => e.text.includes("LOOK")).map((e) => e.text.slice(0, 420)).slice(-70).join("\\n") + "\\nLOOK end of round");
    }
    console.error(\`LOOK \${bad} of \${rounds} rounds were bad\`);
    done.push("looked at");
    return;
`],
]);
