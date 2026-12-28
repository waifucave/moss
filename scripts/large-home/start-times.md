# MOSS Code startup measurements

Run `pictures-code.yml` with `walk_only=true`, `full_window_scenes=start-times` and `walk_on=macos`, `linux` or `windows`. The current probe measures the selected revision. Each sample opens a fresh home and then restarts the app and engine on that home. The three Mac samples share one runner. Linux and Windows use three runners each.

The window clock runs from Electron launch until typed text appears in New session. The acceptance, model and command clocks all start at the same request to create a coding session with its first prompt. They end at acknowledgement, the first model request and the command result reaching the local fake provider. Library runs from the sidebar press to a paint with a file card. The probe checks the command output and all 300 files.

## Mac comparison on 28 December 2026

[Run 52208525836](https://github.com/waifucave/moss/actions/runs/52208525836) compared six variants of `a67ea38a5d` on one three-core Mac. Each appeared once in each position across six rounds. All 72 openings completed with 122 tools. The table gives medians and full ranges in seconds, six observations per cell.

| Variant | Fresh window | Restarted window | Fresh model request | Restarted model request |
|---|---:|---:|---:|---:|
| Original | 8.37 (7.65–18.02) | 11.42 (6.97–15.58) | 4.33 (3.31–5.55) | 2.01 (0.98–2.52) |
| A, eight file reads | 9.03 (7.62–10.92) | 10.43 (9.58–14.41) | 4.74 (3.49–6.16) | 1.80 (1.45–2.94) |
| B, earlier tool discovery and joining pending listings | 9.23 (6.20–15.35) | 13.54 (7.32–17.26) | 6.58 (4.37–10.71) | 1.98 (1.45–2.90) |
| A and B | 8.54 (5.33–11.62) | 11.55 (6.62–17.17) | 6.01 (3.00–8.15) | 1.97 (1.07–2.54) |
| Two reads and priority for the opening window | 7.70 (5.67–12.39) | 10.17 (8.95–14.73) | 5.11 (4.65–10.29) | 1.96 (1.38–3.55) |
| Overlap network setup, pairing and window construction | 8.79 (5.10–15.38) | 12.14 (6.09–16.13) | 5.41 (3.46–5.75) | 1.79 (1.08–2.41) |

The original fresh window spent 2.85 s from receiving the UI list to a usable sidebar, 2.62 s scanning the registry and 1.65 s finishing plugin staging after launch. Electron reached its main process in 0.79 s and connected at 2.79 s, overlapping engine work. From pressing New session to seeing text took 0.40 s. On restart the largest intervals were engine startup before staging (3.59 s), UI list to sidebar (3.00 s) and the registry scan (1.80 s).

On fresh homes the harness started the engine a median 3.04 s before Electron. On restarts they started together. Compare variants within each column. The first launch's unusually long 4.28 s to the main process remains in the range. No gain is attributed to that outlier or to CPU contention alone.

Window priority held background starts until the editor asked for its choices or a turn began, subject to the existing start queue bound. It improved five of six fresh windows but delayed all six first requests. The overlap experiment also had no consistent benefit. The Mac keeps its original scheduling.

## The restarted window, second pass

A restart did two pieces of work again although nothing had changed. The registry read all of the bundled plugins' scripts for their imports, and for a tree it had already recorded nothing used the answer. It now takes what the record holds for that very tree. It also read a bundled plugin a second time for the words of an OK card that such a plugin never has. Any other tree, and every plugin that isn't bundled, is read as before. The figures cover both changes together. The first is by far the larger, about 1 s against 0.1 to 0.2 s.

Both runs alternated the start before and after on one three-core Mac. Medians in seconds, with the lowest and highest.

| Restarted | [Run 52309387849](https://github.com/waifucave/moss/actions/runs/52309387849), 10 pairs | Shorter in | [Run 52317472313](https://github.com/waifucave/moss/actions/runs/52317472313), 9 pairs | Shorter in |
|---|---:|---:|---:|---:|
| Registry scan | 1.81 (1.63–2.71) → 0.80 (0.65–1.32) | 10 of 10 | 2.22 (1.16–2.91) → 0.92 (0.62–1.19) | 9 of 9 |
| Window | 11.41 (9.72–14.35) → 9.59 (7.61–12.19) | 8 of 10 | 11.74 (7.60–16.60) → 9.95 (8.23–11.71) | 7 of 9 |
| First model request | 1.90 (1.56–3.22) → 1.86 (1.33–2.27) | 7 of 10 | 2.14 (1.02–2.71) → 1.99 (1.29–2.33) | 5 of 9 |

About one second of the window's difference is this change. The rest also shows in steps before it and is the machine's. The second run's "after" had the direct file reads below as well. A fresh home has no record yet, so its first start gains nothing. All openings had 122 tools and 300 files. One opening of the unchanged start in the second run never showed a usable New session field, so that run is red and that round is left out.

Where the restarted window's time goes now: about 3 s load the engine's modules from source, which is this probe's cost and says nothing about an installed engine. Then 1.1 to 1.4 s check the private plugin copy, 0.8 to 0.9 s scan, 0.4 to 0.6 s until the app has the list, 1.3 to 1.7 s until the shell's page runs (its process, React and the bundle), and 1 to 1.3 s until text is in the field.

Tried and taken out:

- The shell's files compiled ahead in a hidden frame while the window waits ([run 52313902122](https://github.com/waifucave/moss/actions/runs/52313902122), 8 rounds): no gain in any step.
- The same files run ahead: the page came 0.25 to 0.4 s sooner, but the engine started later, on a fresh home in all nine rounds of run 52317472313, and the fresh window was slower in seven of nine.
- The private copy's small files read without a wait for each: 0.2 to 0.3 s in 13 of 18 pairs, as much as that step moves by itself.
- A cache of compiled code on disk was not tried: the window's session is kept in memory on purpose.

Library's goal of 300 ms belongs to the large home with 2,000 files, which this probe doesn't open. In this probe's home of 300 files, 60 of the 72 openings above are under 300 ms, with a median of 205 ms, and the slow ones are slow in every step.

## Other systems

[Linux](https://github.com/waifucave/moss/actions/runs/52259493618) verified files faster with eight reads in all twelve comparisons. The restarted window improved in all six pairs, from 8.01 to 7.63 s at the median. The fresh window barely changed (6.04 to 6.02 s).

[Windows](https://github.com/waifucave/moss/actions/runs/52259488826) verified the existing private copy faster in all six A versus original pairs (981 to 747 ms). The whole window did not consistently improve. Only that verification path uses eight reads on Windows. The first copy retains serial reads. No platform takes B.

The 31 s once seen at a computer's very first New session did not come back in 24 fresh Windows starts. Three of them were the first on their machine. The longest took 9.6 s to the typed text and 0.3 s from the press. The cause is not known. A stall of the same shape was seen twice on the Mac, both on unchanged code and in a fresh home: 30 s after the press on New session its field was still not there, while the engine was up and the page connected (run 52317472313 above and [run 52112438175](https://github.com/waifucave/moss/actions/runs/52112438175)). The logs don't show why.
