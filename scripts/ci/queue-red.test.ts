// Main's queue says red as soon as it is red (scripts/ci/queue-red.ts, .github/workflows/queue-red.yml): which job ends a landing's run, when, and that
// `gate` stays what it was. Against made-up runs: nothing reaches GitHub.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BLIND_ROUNDS, counts, look, readPlan, watch, type Job } from "./queue-red";
import { ROOT } from "./job-limits";

const plan = readPlan();
const read = (file: string) => Bun.YAML.parse(readFileSync(join(ROOT, ".github", "workflows", file), "utf8")) as Record<string, any>;
const ci = read("ci.yml");

let n = 0;
/** A job as GitHub lists it: `state` is its conclusion, or a status while it hasn't ended. */
const job = (name: string, state: string, at = 0): Job => {
  const open = ["queued", "in_progress", "waiting"].includes(state);
  return { id: ++n, name, status: open ? state : "completed", conclusion: open ? null : state, completed_at: open ? null : `2026-12-24T14:${String(at).padStart(2, "0")}:00Z`, html_url: `https://example.test/job/${n}` };
};
/** Rounds of a run, one list of jobs each (the last one stands); what the watcher did and said. */
async function run(rounds: (Job[] | Error)[], find: (number | undefined)[] = [7]) {
  const said: string[] = [], ended: number[] = [];
  let round = 0, looks = 0, waits = 0;
  const as = await watch(plan, {
    find: async () => (find.length > 1 ? find.shift() : find[0]),
    jobs: async () => { looks++; const r = rounds[Math.min(round++, rounds.length - 1)]!; if (r instanceof Error) throw r; return r; },
    end: async (id) => { ended.push(id); },
    wait: async () => { if (++waits > 100) throw new Error("it never ends"); },
    say: (line) => said.push(line),
  });
  return { as, ended, said: said.join("\n"), looks, waits };
}

describe("which job counts", () => {
  test("every job the gate needs, by the name GitHub shows, a matrix leg and a called workflow's among them; no job outside it", () => {
    for (const name of ["agent adapters · ubuntu-24.04", "typecheck", "names and layout", "acceptance · plugin-app", "acceptance-linux · computers (engines from source, the launcher installed as the deb installs it)", "macOS (core, cli, scripts, verify, link) 2/3", "gallery 4 of 10", "core · linux 2/3", "linux-x64 (workspaces, daemon, app)", "parity / parity · windows (admin)", "installers · windows-latest (a)"]) {
      expect([name, counts(plan, name)]).toEqual([name, true]);
    }
    for (const l of plan.limits.filter((x) => x.key.startsWith("ci.yml:windows-fence/"))) expect([l.name, counts(plan, l.name)]).toEqual([l.name, true]);
    const outside = Object.keys(ci.jobs).filter((id) => id !== "gate" && !plan.needs.has(id));
    expect(outside).toContain("acceptance-windows");
    for (const id of outside) { const name = String(ci.jobs[id].name).replace(/\$\{\{.*?\}\}/g, "x"); expect([name, counts(plan, name)]).toEqual([name, false]); }
    expect([counts(plan, "gate"), counts(plan, "a job nobody knows")]).toEqual([false, false]);
  });

  test("a job the gate needs is red for the gate too: none may fail and still pass there", () => {
    for (const id of plan.needs) expect([id, ci.jobs[id]["continue-on-error"]]).toEqual([id, undefined]);
  });
});

describe("a landing in the queue", () => {
  test("a red job ends the rest in the same round, by name; a green run is never ended", async () => {
    const going = [job("typecheck", "success", 1), job("agent adapters · ubuntu-24.04", "in_progress"), job("acceptance · plugin-app", "in_progress"), job("packages · linux-x64 (deb, rpm, AppImage)", "queued"), job("gate", "queued")];
    const red = [going[0]!, job("agent adapters · ubuntu-24.04", "failure", 43), ...going.slice(2)];
    const r = await run([going, going, red]);
    expect([r.as, r.ended, r.waits]).toEqual(["ended", [7], 2]);
    expect(r.said).toContain("::error title=the queue is red::agent adapters · ubuntu-24.04 (failure). 2 other job(s) are ended");

    const green = await run([going, [...going.slice(0, 1), job("agent adapters · ubuntu-24.04", "success", 43), job("acceptance · plugin-app", "success", 60), job("packages · linux-x64 (deb, rpm, AppImage)", "skipped", 60), job("gate", "in_progress")]]);
    expect([green.as, green.ended]).toEqual(["over", []]);
  });

  test("a job cut off by its time limit is red; one outside the gate, or a skipped one, ends nothing", async () => {
    const open = job("acceptance · plugin-app", "in_progress");
    expect((await run([[job("typecheck", "cancelled", 5), open]])).ended).toEqual([7]);
    expect((await run([[job("typecheck", "timed_out", 5), open]])).ended).toEqual([7]);
    const outside = Object.keys(ci.jobs).find((id) => id !== "gate" && !plan.needs.has(id) && !String(ci.jobs[id].name).includes("${{"))!;
    const r = await run([[job(ci.jobs[outside].name, "failure", 5), job("a job nobody knows", "failure", 5), job("parity", "skipped", 1), open], [open, job("gate", "completed")]]);
    expect(r.ended).toEqual([]);
  });

  test("red with nothing left to end: the gate says it by itself", async () => {
    expect(await run([[job("typecheck", "failure", 5), job("lockfiles", "success", 4), job("gate", "queued")]])).toMatchObject({ as: "over", ended: [] });
  });

  test("the first red is named first", () => {
    expect(look(plan, [job("typecheck", "failure", 9), job("lockfiles", "failure", 3), job("names and layout", "in_progress")]).red.map((j) => j.name)).toEqual(["lockfiles", "typecheck"]);
  });

  test("a run that isn't there yet, a list that can't be read and an end that is refused are tried in the next round; after ten blind ones it leaves the queue as it was", async () => {
    const red = [job("typecheck", "failure", 5), job("acceptance · plugin-app", "in_progress")];
    expect(await run([new Error("GET: 502"), red], [undefined, 7])).toMatchObject({ as: "ended", ended: [7], waits: 2 });
    const blind = await run([new Error("GET: 403")]);
    expect([blind.as, blind.ended, blind.looks]).toEqual(["blind", [], BLIND_ROUNDS]);
    expect(blind.said).toContain("the queue reports once every job has ended");
  });
});

describe("the workflows", () => {
  test("the watcher runs on the queue alone and may end a run; no gate waits for it", () => {
    const wf = read("queue-red.yml");
    expect(wf.on).toEqual({ merge_group: { types: ["checks_requested"] } });
    expect(wf.permissions).toEqual({ contents: "read", actions: "write" });
    expect(wf.jobs.watch.steps.at(-1).run).toBe('bun scripts/ci/queue-red.ts --repo "$REPO" --sha "$SHA"');
    expect(Object.keys(ci.jobs)).not.toContain("watch");
  });

  const steps = ci.jobs.gate.steps as { name: string; if?: string; run: string; "continue-on-error"?: boolean }[];
  const bash = (script: string, needs: Record<string, string>, listed: string[] = []) => {
    const dir = mkdtempSync(join(tmpdir(), "moss-queue-red-"));
    writeFileSync(join(dir, "gh"), `#!/bin/bash\ncat <<'X'\n${listed.join("\n")}\nX\n`);
    chmodSync(join(dir, "gh"), 0o755);
    const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], { cwd: dir, encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, NEEDS: JSON.stringify(Object.fromEntries(Object.entries(needs).map(([k, v]) => [k, { result: v }]))), REPO: "x/y", RUN_ID: "7", GITHUB_STEP_SUMMARY: join(dir, "summary") } });
    return { ok: r.status === 0, out: r.stdout + r.stderr };
  };

  test("the gate's verdict is what it was: green only when every job passed or was not needed, and an ended job never passes", () => {
    const verdict = steps.at(-1)!;
    expect([ci.jobs.gate.if, verdict.name, verdict.if, steps.length]).toEqual(["always()", "Every job passed, or was not needed", undefined, 2]);
    expect(bash(verdict.run, { a: "success", b: "skipped" }).ok).toBe(true);
    for (const bad of ["failure", "cancelled"]) expect([bad, bash(verdict.run, { a: "success", b: bad }).ok]).toEqual([bad, false]);
  });

  test("the gate names what was red by itself, in the queue only, and can't change the verdict", () => {
    const name = steps[0]!;
    expect([name.name, name["continue-on-error"], name.if!.startsWith("${{ github.event_name == 'merge_group' && ")]).toEqual(["What is red, by name", true, true]);
    const said = bash(name.run, { "agent-adapters": "failure", acceptance: "cancelled", names: "success" }, ["2026-12-24T14:45:10Z cancelled acceptance · plugin-app", "2026-12-24T14:43:00Z failure agent adapters · ubuntu-24.04"]);
    expect(said.out).toContain("::error title=red in the queue::agent-adapters. The run's failed jobs, the first one first: agent adapters · ubuntu-24.04\n");
    // A job cut off by its own time limit, before the others were ended for it.
    expect(bash(name.run, { typecheck: "cancelled", acceptance: "cancelled" }, ["2026-12-24T14:45:10Z cancelled acceptance · plugin-app", "2026-12-24T14:30:00Z cancelled typecheck"]).out).toContain("::error title=red in the queue::a job cut off. The run's failed jobs, the first one first: typecheck\n");
  });
});
