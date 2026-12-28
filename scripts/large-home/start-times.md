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

## Other systems

[Linux](https://github.com/waifucave/moss/actions/runs/52259493618) verified files faster with eight reads in all twelve comparisons. The restarted window improved in all six pairs, from 8.01 to 7.63 s at the median. The fresh window barely changed (6.04 to 6.02 s).

[Windows](https://github.com/waifucave/moss/actions/runs/52259488826) verified the existing private copy faster in all six A versus original pairs (981 to 747 ms). The whole window did not consistently improve. Only that verification path uses eight reads on Windows. The first copy retains serial reads. No platform takes B.
