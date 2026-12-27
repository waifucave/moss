#!/bin/bash
# One GitHub Mac, two builds, one set of measurement scripts, a fresh home per launch.
# compare-home isolates the original changes. compare-head measures the current work against those changes.
# compare-preload holds both windows and the engine at the revision with the
# slower bot opens. Only the earlier preload is substituted in the before build.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] && [ "$(uname)" = Darwin ] || exit 2
if [ "$1" = prepare ]; then
  before=972c0d9220548ea52658bc022472a6096ee92fbf
  after=70465cf7dafad15c95610b4a3c0c80f117688e86
  original=$after
  if [ "$FULL_WINDOW_SCENES" = compare-head ]; then before=$after; after=$GITHUB_SHA; fi
  # Same code for the loader experiment. For a product change compare against
  # the shared version that already has the measured window improvements.
  if [[ "$FULL_WINDOW_SCENES" =~ ^compare-(bundle|first|catalog|checkout|preparation|rest|tools)$ ]]; then
    NODE_OPTIONS=--max-old-space-size=6144 bun run typecheck:scripts
    before=993df9d5d47b6db3cf7bd5f94b6252182e40411c
    after=$GITHUB_SHA
    if [[ "$FULL_WINDOW_SCENES" =~ ^compare-(bundle|catalog|preparation)$ ]]; then after=$before; fi
    if [[ "$FULL_WINDOW_SCENES" =~ ^compare-(checkout|rest)$ ]]; then after=6aed12584c758812d323adf78760534d8b43a903; fi
  fi
  # The shared version is the merge's second parent. Pin both tested sources
  # so a change to the probe itself never becomes one of the two app builds.
  if [ "$FULL_WINDOW_SCENES" = compare-shared ] || [ "$FULL_WINDOW_SCENES" = compare-answers ]; then
    before=f803d95aa136077258593c4ecc1f2eaab8810e6f
    after=b0ea6a107d664d2064d4c77cf16b1e3dbab492ce
  fi
  # Compare one change with its first parent, also in a shallow runner checkout.
  if [ "$FULL_WINDOW_SCENES" = compare-tools ]; then before=cacb3ccbe2e368972ebc91ceb182a1a752f44c8a; fi
  if [ "$FULL_WINDOW_SCENES" = compare-conversation ]; then
    before="$(git cat-file -p "$GITHUB_SHA" | awk '/^parent / && !found { print $2; found=1 }')"
    [[ "$before" =~ ^[0-9a-f]{40}$ ]]
    after=$GITHUB_SHA
  fi
  if [ "$FULL_WINDOW_SCENES" = compare-preload ]; then
    before=d6db055b236785fa10eed702da0bd7f10265a54a
    after=$before
    git fetch --depth 1 origin "$original"
  fi
  git fetch --depth 1 origin "$before" "$after"
  for side in before after; do
    at="$RUNNER_TEMP/compare-$side"
    ref=$before
    if [ "$side" = after ]; then ref=$after; fi
    git worktree add --detach "$at" "$ref"
    if [ "$FULL_WINDOW_SCENES" = compare-preload ] && [ "$side" = before ]; then
      echo "[pair] before uses only apps/moss/src/main/preload.ts from $original"
      git show "${original}:apps/moss/src/main/preload.ts" > "$at/apps/moss/src/main/preload.ts"
    fi
    # The same two timestamps in each disposable renderer, around the very
    # same request. Neither mark changes the fixture, the call or the answer.
    (cd "$at" && bun -e '
      const path = "apps/moss/src/window/conversation/Conversation.tsx";
      const source = await Bun.file(path).text();
      const line = /^ +const newest = await bridge\(\)\.conversation\(id.*\);$/gm;
      if (source.match(line)?.length !== 1) throw new Error("cannot locate the conversation read");
      await Bun.write(path, source.replace(line, m => `performance.mark("moss-open-ask");\n${m}\nperformance.mark("moss-open-reply");`));
      if (process.env.FULL_WINDOW_SCENES === "compare-conversation") {
        const lib = "plugins/moss/plugins/panel/client/library/entry.tsx";
        const list = / +\(core\.call\("library\.list", \{ \.\.\.ask, limit: PAGE \}\).*?\.then\(\(p\) => \{/g;
        const file = await Bun.file(lib).text();
        if (file.match(list)?.length !== 1) throw new Error("cannot locate the library read");
        await Bun.write(lib, file.replace(list, m => `performance.mark("lib-ask");\n${m}\nperformance.mark("lib-reply");`));
        const side = "plugins/moss/plugins/sidebar/client/Sidebar.tsx";
        const start = "export function Sidebar(props: SidebarProps) {";
        const rows = await Bun.file(side).text();
        if (rows.split(start).length !== 2) throw new Error("cannot locate sidebar");
        await Bun.write(side, rows.replace(start, start + `\nperformance.mark("lib-side"); useLayoutEffect(() => { performance.mark("lib-laid"); });`));
      }
    ')
    cp scripts/large-home/*.ts "$at/scripts/large-home/"
    cp scripts/acceptance/ui-probe.ts "$at/scripts/acceptance/"
    cp scripts/check-idle-wakeups.ts "$at/scripts/"
    if [[ "$FULL_WINDOW_SCENES" =~ ^compare-(preparation|tools)$ ]]; then
      # One launch with a new sign-in, one with the same provider already
      # signed in. Time the two branches of the same Promise.all separately.
      (cd "$at" && bun -e '
        const path = "packages/core/src/agents/manager.ts", code = await Bun.file(path).text();
        const line = "[e.memory] = await Promise.all([this.#memoryOf(e), this.#settleTools()]);";
        if (code.split(line).length !== 2) throw new Error("cannot locate tool preparation");
        await Bun.write(path, code.replace(line, `
          const began = performance.now(), since = () => Math.round(performance.now() - began);
          let memory = 0, tools = 0;
          [e.memory] = await Promise.all([
            this.#memoryOf(e).finally(() => { memory = since(); }),
            this.#settleTools().finally(() => { tools = since(); })
          ]);
          this.#o.log?.("setup clocks " + JSON.stringify({memory, tools}));`));
        const mcp = "packages/core/src/runtime-sdk/turn-loop/plugin-mcp.ts", source = await Bun.file(mcp).text();
        const first = "await this.#startingSettled(Math.min(timeoutMs, MCP_STARTING_PLUGIN_WAIT_MS), signal);";
        const last = "await this.#settledListings(timeoutMs, signal);";
        if (source.split(first).length !== 2 || source.split(last).length !== 2) throw new Error("cannot locate first listings");
        await Bun.write(mcp, source.replace(first, `const waiting = this.stillStarting().map(x => x.id); ${first}
          const started = Date.now() - began;`).replace(last, `${last}
          this.#o.log?.("setup clocks " + JSON.stringify({waiting, started, listed: Date.now() - began}));`));
      ')
    fi
    if [ "$FULL_WINDOW_SCENES" = compare-checkout ]; then
      # Generate the checkout before the engine or the window starts, as in
      # the larger fixture. Never block a running window's CDP connection on Git.
      (cd "$at" && bun -e '
        const path = "scripts/acceptance/ui-probe.ts", open = "let daemon = startEngine();";
        const code = await Bun.file(path).text();
        if (code.split(open).length !== 2) throw new Error("cannot locate engine launch");
        await Bun.write(path, code.replace(open, `(await import("../large-home/seed")).repository(userHome);\n${open}`));
      ')
    fi
    (cd "$at" && bun install --frozen-lockfile)
    if [ "$FULL_WINDOW_SCENES" = compare-tools ] && [ "$side" = after ]; then
      (cd "$at/packages/core" && unset NODE_AUTH_TOKEN && bun test ./test/runtime-sdk/turn-loop/plugin-mcp.test.ts -t 'listing cleanup reads overlap|each server lists on its own')
    fi
    if [ "$FULL_WINDOW_SCENES" = compare-conversation ] && [ "$side" = after ]; then
      (cd "$at/plugins/moss/plugins/shell" && unset NODE_AUTH_TOKEN && bun run typecheck &&
        bun test ./test/shell.test.tsx -t 'the unchanged sidebar uses|a page that edits a file asks|closing the shown tab from the sidebar')
    fi
    if [ "$FULL_WINDOW_SCENES" = compare-first ]; then
      echo "[pair] idle wake-ups $side"
      (cd "$at" && env -u NODE_AUTH_TOKEN bun run check:idle-wakeups)
      if [ "$side" = after ]; then
        (cd "$at/packages/core" && unset NODE_AUTH_TOKEN &&
          bun test ./src/sessions/tests/points.test.ts -t 'list and shutdown wait|two file scans|files go back to before' &&
          bun test ./src/agents/tests/moss-code.test.ts -t 'coding answer can arrive|first write waits for the point|the base options.*hooks are kept')
      fi
    fi
    if [[ "$FULL_WINDOW_SCENES" = compare-catalog || ( "$FULL_WINDOW_SCENES" = compare-bundle && "$side" = after ) ]]; then
      (cd "$at" && env -u NODE_AUTH_TOKEN bun scripts/large-home/worker-cost.ts "$side")
    fi
  done
  exit
fi
[ "$1" = measure ] || exit 2
for side in before after; do
  (
    cd "$RUNNER_TEMP/compare-$side/apps/desktop"
    bun run build --acceptance
    pkg="$(bun -e 'console.log(require("node:path").dirname(require.resolve("electron/package.json")))')"
    [ -f "$pkg/path.txt" ] || node "$pkg/install.js"
    cd ../moss
    bun run build --test-build
  )
done
failed=0
for round in 1 2 3 4 5; do
  for side in before after; do
    (
      cd "$RUNNER_TEMP/compare-$side"
      export MEASURE_HEAD="$(git rev-parse HEAD)" MEASURE_PAIR="$round-$side"
      if [ "$FULL_WINDOW_SCENES" = compare-answers ]; then export MEASURE_INSTANT=1; fi
      if [ "$FULL_WINDOW_SCENES" = compare-rest ]; then export MEASURE_INSTANT=1 MEASURE_POINTS=1; fi
      echo "[pair] $MEASURE_PAIR $MEASURE_HEAD"
      result=0
      if [[ "$FULL_WINDOW_SCENES" =~ ^compare-(checkout|preparation|tools)$ ]]; then
        bun scripts/acceptance/ui-probe.ts scripts/large-home/one.ts
        exit $?
      fi
      if [[ "$FULL_WINDOW_SCENES" =~ ^compare-(bundle|first|catalog)$ ]]; then
        # A separate home and engine so the one session warms nothing for the ten.
        bun scripts/acceptance/ui-probe.ts scripts/large-home/one.ts || result=1
        export MEASURE_INSTANT=1
        export MEASURE_POINTS=1
      fi
      bun scripts/acceptance/ui-probe.ts scripts/large-home/run.ts || result=1
      exit "$result"
    ) || failed=1
  done
done
exit "$failed"
