# wm-win-mount: WinFsp facts for the Windows mount (lane WM, a measurement branch; never merged)

What the official, unmodified WinFsp installer (pinned version and SHA-256 in `lib.ps1`) does on GitHub's Windows
runners, for the cross-computer mount: install and uninstall, a directory mount point inside a bot's scratch, which
accounts can reach it, pool commands through the patched srt-win, a frozen or killed host, and a rough speed figure.
Nothing here runs on a developer's computer: every script refuses to run anywhere but a GitHub-hosted runner.

- `probe.ps1`: plain local accounts (`wmperson` hosts, `wmpool1` and `wmpool2` stand in for pool accounts).
  `-Lite` for the arm64 runner, `-Irp` for the long freeze.
- `fence.ps1`: pool commands launched by srt-win as the engine launches them.
- The workflow is `.github/workflows/wm-win-mount-facts.yml`; every fact is one `[wm] key=value` line in the job log.
