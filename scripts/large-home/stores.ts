// The generated usage store and rewind points belong only to this probe. They never enter either app.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UsageDb } from "../../packages/core/src/usage/db";
import { FolderPoints, pointsDir } from "../../packages/core/src/sessions/work/points";
import { personGit } from "../../packages/core/src/sessions/work/git";
import { millis, report, time } from "./meter";

export async function profile(root: string) {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("runner only");
  const home = join(root, "store-bench"), userHome = join(root, "user"), folder = join(userHome, "work", "ledger");
  const db = new UsageDb(join(home, "usage", "usage.db"));
  try {
    const source = "sample", day = 86_400_000, from = Date.UTC(2025, 0, 1), to = from + 180 * day;
    for (let b = 0; b < 400; b++) {
      const n = db.insert(Array.from({ length: 1_000 }, (_, i) => {
        const k = b * 1000 + i;
        return { source, at: from + (k * 1140071489) % (to - from), dedupe: "item-" + k, model: "model-" + k % 5,
          provider: "service-" + k % 2, input: k % 788, output: k % 124, cacheRead: k % 1137, cacheWrite: k % 201, costBasis: "list" as const, costUsd: k % 37 / 1000, synthetic: k % 503 === 0 };
      }));
      if (n !== 1000) throw new Error("wrong usage count");
    }
    const measure = (kind: string, f: () => unknown[]) => {
      const start = performance.now(), values = f();
      report("usage_" + kind, { rows: values.length, ms: millis(start) });
      return values;
    };
    for (let i = 0; i < 3; i++) {
      const want = measure("daily_real", () => db.dailyRealTotals(source, 0));
      let longest = 0, last = performance.now();
      const tick = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; };
      const timer = setInterval(tick, 5);
      const got = await time("usage_ingest", () => db.daysForIngest(source)).finally(() => clearInterval(timer));
      tick();
      if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error("daily totals changed");
      report("usage_read", { same: true, rows: got.length, longestGapMs: Math.round(longest) });
      measure("grouped_day", () => db.recordsGrouped(to - day, to, [source], day / 24));
      measure("all_hours", () => db.hourly(0, to, [source]));
      measure("one_day", () => db.storedRows(source, false, to - day, to));
      measure("estimates", () => db.syntheticRows(source));
      measure("sources", () => db.knownSources());
    }
  } finally { db.close(); }
  const points = new FolderPoints({ home, userHome, now: Date.now, log: line => { if (line.startsWith("rewind:")) report("rewind", line); } });
  const file = join(folder, "part-0", "page-0.txt"), old = readFileSync(file, "utf8");
  try {
    for (let i = 0; i < 3; i++) {
      if (i === 2) writeFileSync(file, "Another version\n");
      await time("point_" + ["first", "unchanged", "edited"][i], () => points.keep("measure", folder, "Review " + i));
      const kept = await points.list("measure", folder);
      if (kept?.length !== i + 1) throw new Error("missing rewind point");
    }
    // Check the snapshot itself against the repo, independently of rewind's own comparison.
    const dir = pointsDir(home, "measure");
    const saved = JSON.parse(readFileSync(join(dir, "points.json"), "utf8")) as { tree: string }[];
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, encoding: "utf8", env: {
      PATH: process.env.PATH, HOME: userHome, GIT_OBJECT_DIRECTORY: join(dir, "objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: join(folder, ".git", "objects"),
    } });
    for (const [i, p] of saved.entries()) {
      if (git("diff-tree", "-r", "--name-only", "HEAD", p.tree).trim() !== "part-0/page-0.txt" ||
          git("show", p.tree + ":part-0/page-0.txt") !== (i === 2 ? "Another version\n" : old)) throw new Error("wrong snapshot");
    }
    report("snapshots", { verified: saved.length, unchangedTree: saved[0]!.tree === saved[1]!.tree });
    // Measure both complete walks on the same checkout only after timing the real points.
    // The second form lets Git preload the tracked paths while listing untracked ones.
    const scan = async (...args: string[]) => {
      const r = await personGit(folder, ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], 15_000, { env: { HOME: userHome } });
      if (!r.ok) throw new Error("could not compare file scans");
      return r.out;
    };
    const together = () => scan("ls-files", "-o", "-m", "--exclude-standard", "-z");
    const separate = async () => (await Promise.all([
      scan("ls-files", "-o", "--exclude-standard", "-z"),
      scan("diff-files", "--name-only", "--no-ext-diff", "--no-textconv", "--no-renames", "--ignore-submodules=none", "-z"),
    ])).join("");
    for (let i = 0; i < 5; i++) {
      const a = performance.now(), x = await (i % 2 ? separate : together)();
      const b = performance.now(), y = await (i % 2 ? together : separate)();
      const first = Math.round(b - a), second = millis(b);
      if (x !== y || x !== "part-0/page-0.txt\0") throw new Error("file scans differed");
      report("file_scans", { together: i % 2 ? second : first, separate: i % 2 ? first : second });
    }
  } finally { writeFileSync(file, old); }
}
