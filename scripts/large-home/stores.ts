// The generated usage store and rewind points belong only to this probe. They never enter either app.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { UsageDb } from "../../packages/core/src/usage/db";
import { FolderPoints } from "../../packages/core/src/sessions/work/points";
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
      measure("daily_real", () => db.dailyRealTotals(source, 0));
      measure("grouped_day", () => db.recordsGrouped(to - day, to, [source], day / 24));
      measure("all_hours", () => db.hourly(0, to, [source]));
      measure("one_day", () => db.storedRows(source, false, to - day, to));
      measure("estimates", () => db.syntheticRows(source));
      measure("sources", () => db.knownSources());
    }
  } finally { db.close(); }
  const points = new FolderPoints({ home, userHome, now: Date.now });
  const file = join(folder, "part-0", "page-0.txt"), old = readFileSync(file, "utf8");
  try {
    for (let i = 0; i < 3; i++) {
      if (i === 2) writeFileSync(file, "Another version\n");
      await time("point_" + ["first", "unchanged", "edited"][i], () => points.keep("measure", folder, "Review " + i));
      const kept = await points.list("measure", folder);
      if (kept?.length !== i + 1) throw new Error("missing rewind point");
    }
  } finally { writeFileSync(file, old); }
}
