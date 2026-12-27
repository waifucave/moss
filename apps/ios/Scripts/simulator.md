# How to read a stalled iPhone run

The package job builds for testing first. Each test job boots one iPhone, waits for a command inside it, then runs the built tests on that device with parallel testing off. The watchdog never restarts the test run. XCTest itself repeats a failed UI case once. The log, summary and a warning name each case that passed only on that second attempt. The separate, manually requested tall-card repetition still stops at the first failure.

* A boot that never answers, or a failed XCTest connection with no case reported, is a simulator startup failure. A build error keeps its own message.
* After a case starts, the log names the last XCTest event. A UI automation error can come from the app or the simulator. A stall or a failed second attempt fails the job. The full run still checks every assigned case for a result.
* Only case events reset the test clock. The limits are 240 seconds for boot, 300 for the first command inside iOS, 300 for the first case and 480 between events. The job and step limits still apply. In the 120 successful UI jobs below, the longest observed boot, first command and passing test were about 130, 200 and 420 seconds. The command time includes the handoff to the next step.

## Evidence from December 25–26, 2026

All three failures and the 30 matching jobs on ten green runs had distinct hosted worker IDs. All used westus MacCloud, image `xcode-27-arm64` version `20261216.0451.1`, macOS 27.0.1 (26A434), 3 CPUs, 7 GiB RAM, Xcode 27.1 (27A9275) and an iPhone 17 on iOS 27.2. The same simulator ID came with the image. No physical host allocation or free disk measurement was in those logs. Runner load now includes disk and swap.

| Job | Boot reported by simctl | Seconds from boot command to first case | 1-minute load | Memory free | Peak sampled swap |
| --- | ---: | ---: | ---: | ---: | ---: |
| [MOSS Code 6](https://github.com/waifucave/moss/actions/runs/51909675907/job/160493998733) | 81 s | 384 | 618 | 53% | 20 MB |
| [MOSS 4](https://github.com/waifucave/moss/actions/runs/51926715212/job/160548366643) | 87 s | 340 | 581 | 57% | 826 MB |
| [MOSS 1, no retry](https://github.com/waifucave/moss/actions/runs/51949126174/job/160618693639) | 88 s | 339 | 689 | 57% | 1 MB |
| [MOSS Code 3, no retry](https://github.com/waifucave/moss/actions/runs/51949126174/job/160618693694) | 81 s | 333 | 616 | 57% | 343 MB |
| [MOSS Code 5, no retry](https://github.com/waifucave/moss/actions/runs/51949126174/job/160618693691) | 67 s | 303 | 513 | 59% | 305 MB |
| Same two UI jobs, ten green runs | 48–117 s | 198–452 | 378–659 | 53–59% | 0–474 MB in 12 jobs with samples |
| [Package](https://github.com/waifucave/moss/actions/runs/51942509289/job/160596042444) | Unmeasured | No case | 44 | 74% | Unmeasured |
| Package, ten green runs | Unmeasured | Unmeasured | 30–54 | 71–74% | Unmeasured |

Load and free memory were recorded just before UI testing, but **before compilation** for the package. All 13 runs reached 12 concurrent UI jobs on separate runners and three concurrent build jobs (apps, package and Release) on separate runners. Each UI snapshot showed one booted simulator and each package snapshot showed none. Each job selected one destination. The logs do not establish whether Xcode overlapped package compilation and first boot internally.

* MOSS Code passed two rules tests. The first app launch then lost its process ID during heavy diagnostic and spindump activity. Later query and termination errors coincided with wallpaper work. All 25 cases had results.
* MOSS passed 19 cases. During the tab-lens picture test, iOS started wallpaper prewarming at 09:37:10 UTC for 120 seconds. Termination failed at 09:38:56 and the next attempt timed out requesting a screenshot. Swap rose sharply. The following keyboard test never ended. Only 20 of 28 cases had results at the 38-minute cutoff.
* The package finished compiling, then logged three failures to connect to the simulator service hub and no XCTest case in 922 seconds. Green packages reached a case 136–256 seconds after the last module pruning line. Three also logged a service connection warning. A warning alone cannot diagnose a stall.
* In the separate no-retry run (51949126174), all 696 package tests passed and 345 of 348 UI cases passed. MOSS 1 lost the process ID on the app access audit. MOSS Code 3 and 5 timed out on UI queries for a project approval and a session rename while wallpaper processes were busy. All three hosts had 41 GiB free on disk. No job reached the watchdog limit.

The ten green runs were 51935034567, 51921410616, 51916188698, 51891709641, 51880978432, 51875611588, 51836315418, 51792087630, 51779639809 (integration) and 51898040640 (another full run). Across their 120 UI jobs, 28 cases in eight runs passed only on retry.

## First boot comparisons on December 26

These runs used the same iPhone 17, 28 MOSS cases, 25 MOSS Code cases and 696 package cases. Each run finished before the next started. Each group of three numbers is **MOSS 4 / MOSS Code 6 / package**. Load is the one-minute average when the first case was reported. Minutes cover the job from runner start to completion, including setup. The earlier table uses the pre-test load snapshot. A retry counts an actual second iteration, including one that passed.

| Run | Load at first case | Job minutes | Retries | Watchdog stops |
| --- | ---: | ---: | ---: | ---: |
| [iOS 27.2 baseline](https://github.com/waifucave/moss/actions/runs/51954253586) | 587 / 707 / 585 | 22.45 / 33.32 / 15.92 | 0 / 1 / 0 | 0 |
| [Wait up to four minutes](https://github.com/waifucave/moss/actions/runs/51959218627) | 307 / 274 / 397 | 34.75 / 34.90 / 20.27 | 1 / 1 / 0 | 0 |
| [Wallpaper, incomplete](https://github.com/waifucave/moss/actions/runs/51963970759) | 475 / — / — | 21.83 / 4.92 / 9.48 | 0 / — / — | 0 |
| [Wallpaper boot option](https://github.com/waifucave/moss/actions/runs/51967327257) | 580 / 520 / 567 | 25.12 / 30.63 / 14.32 | 0 / 1 / 0 | 0 |
| [Indexing and suggestions boot option](https://github.com/waifucave/moss/actions/runs/51972380395) | 477 / 618 / 547 | 29.55 / 29.97 / 18.00 | 1 / 1 / 0 | 0 |
| [Same iPhone on iOS 27.0](https://github.com/waifucave/moss/actions/runs/51976879137) | 668 / 522 / — | 16.02 / 51.58 / 35.00 | 1 / 0 / — | 2 confirmed |

* The wait looked for two consecutive samples with load at most 120 and startup processes using less than half of one CPU combined. All three reached the four-minute cap. Load fell, but the three jobs together cost 18 more minutes. Both UI jobs still hit query timeouts during wallpaper work.
* The runner's `simctl help ui` had no wallpaper or indexing switch. We tried `simctl boot --disabledJob` with the wallpaper job, then separately with the file indexer, Spotlight knowledge jobs and suggestions. A measurement-only job listing timed out after 30 seconds before testing on two runners in the incomplete run. Moving that listing after testing kept it out of startup. Both UI jobs still recorded wallpaper prewarming. All four search jobs were still listed after testing, so there is no evidence they stayed off.
* The baseline and wallpaper runs both retried the long press on the MOSS Code icon. The wait retried the light keyboard menu and the screen picture. The indexing run retried the bot header during a scroll and the device rename.
* On iOS 27.0 the first MOSS contrast test stalled on its second attempt and MOSS Code stalled on the branch test. The watchdog stopped each after 480 seconds without case progress. The package test step failed and the job reached its 30-minute limit during cleanup. GitHub recorded 35 minutes through cancellation and kept no package log. Its load and failure cause are unknown.
* Before MOSS Code started, the load report alone spent 2,057 seconds listing booted devices. That diagnostic now has a 30-second limit. A missed listing is reported and the tests still run.

None of the four variants showed a clear improvement in these single comparisons. The workflow keeps the newest available runtime, with no added wait or background job changes. It logs the load at the first case so future runs can be compared on the same basis.

## First launch and termination on December 26–27

The original attempts had 35 retained UI logs with 35 worker IDs. All show the image, region, CPUs, RAM, Xcode and phone described above. There were 30 successful parts. Excluded from the comparisons were the three failures below, the cancelled MOSS 3 in the second run, and two other failures in the third (Code 4 assertions and MOSS 4 reaching the step limit). A successful part can still have a failed first attempt.

Times in seconds start at the boot step, including startup. Boot is the elapsed time reported by simctl. Each load and memory entry gives the failed part followed by the range in the same run's successful parts. These were taken just before testing. The logs have no minute-by-minute RAM measurements.

| Part | Boot | First case | One-minute load | Memory free (%) | Peak minute-end swap (MB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Code 6, Dec 26](https://github.com/waifucave/moss/actions/runs/51909675907/job/160493998733) | 81 | 384 | 618 / 441–696 | 53 / 51–59 | 20 / 0–754 |
| [MOSS 4, Dec 26](https://github.com/waifucave/moss/actions/runs/51926715212/job/160548366643) | 87 | 340 | 581 / 502–635 | 57 / 53–60 | 810 / 0–640 |
| [Code 6, Dec 27](https://github.com/waifucave/moss/actions/runs/52170629111/job/161330821865) | 74 | 364 | 612 / 365–654 | 53 / 53–59 | 171 / 0–552 |

* In both Code parts, `BranchUITests.testAnAgentThatCantSaysSo` was the first app launch. It requests keyboard focus. The preceding `AuditRulesTests` cases (`testTheLargestSizeIsOneIOSKnows` and `testTextJustBelowTheSoftEdgeFails`, respectively) use no app. Launch began at 393 and 374 seconds. XCTest reported a missing PID at 567 and 560 seconds, both with zero sampled swap. On Dec 26 the branch test then passed. After `testChanges`, `testChatChoice` timed out on a query and failed to terminate on its second attempt. On Dec 27 the branch test itself failed to terminate on its second attempt at 660 seconds. Both parts reached every case. The same branch test after the same Dec 26 predecessor passed in 69 seconds in the second run, starting at 315 seconds.
* MOSS passed 19 cases through `OutsideDoorsUITests.testAFileFromAnotherAppGoesToTheOpenBotAndOnToAnother`. At 958 seconds `testHoldTabLensForPicture` began. Wallpaper drawing ran from 09:37:10 to 09:39:12 UTC. Termination failed at 1,099 seconds and the next screenshot timed out at 1,279. The finer failure report shows 826 MB of swap. The keyboard test at 1,310 seconds stopped at **Terminate** on the preceding app PID, before testing the keyboard. In the first run the same sequence passed, with the lens test starting at 918 seconds after wallpaper work.
* The minute reports show `spindump` in all three and seven of the 30 successful parts. All seven had a control error that recovered. A hang can itself trigger diagnostics. In Code the first two minutes of heavy `spindump` activity preceded the wallpaper extension burst. In MOSS the burst came first. No single preceding test, load threshold, swap spike or wallpaper start explains all three. The old samples cannot distinguish an app exit from XCTest losing contact.

### Minutes around the failures

In run order above, these are the first sample times in UTC and the corresponding `MAC BUSY` minutes since sampling started in each part. CPU is sampled process time out of 300%. Swap is the last reading in each bucket. Ranges include only successful parts with that minute recorded. Long sample gaps matter, including 64 seconds in Code on Dec 27.

| UTC | Minute | CPU | Green CPU | Swap MB | Green MB | Green parts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 06:45:27 | 0 | 250 | 234–254 | 0 | 0 | 11 |
| 06:46:30 | 1 | 244 | 225–257 | 0 | 0–1 | 10 |
| 06:47:32 | 2 | 210 | 215–260 | 0 | 0–1 | 11 |
| 06:48:30 | 3 | 225 | 232–259 | 0 | 0–1 | 11 |
| 06:49:32 | 4 | 239 | 179–254 | 0 | 0–1 | 11 |
| 06:50:28 | 5 | 213 | 196–259 | 0 | 0–1 | 10 |
| 06:51:45 | 6 | 253 | 176–269 | 20 | 0–2 | 11 |
| 06:52:47 | 7 | 192 | 230–277 | 20 | 0–168 | 9 |
| 06:53:32 | 8 | 206 | 191–263 | 20 | 0–346 | 10 |
| 06:54:34 | 9 | 233 | 151–259 | 20 | 0–338 | 11 |
| 09:36:01 | 10 | 236 | 183–257 | 0 | 0–2 | 10 |
| 09:37:03 | 11 | 240 | 188–255 | 0 | 0–2 | 10 |
| 09:38:10 | 12 | 263 | 168–251 | 50 | 0–2 | 10 |
| 09:39:01 | 13 | 194 | 205–254 | 810 | 0–2 | 9 |
| 09:40:21 | 14 | 219 | 200–259 | 706 | 0–2 | 8 |
| 09:41:05 | 15 | 226 | 220–252 | 682 | 0–2 | 7 |
| 09:42:04 | 16 | 236 | 208–261 | 666 | 0–286 | 7 |
| 09:43:01 | 17 | 224 | 222–268 | 642 | 0–286 | 7 |
| 21:21:39 | 0 | 241 | 228–247 | 0 | 0–4 | 9 |
| 21:22:44 | 1 | 242 | 213–263 | 0 | 0–4 | 9 |
| 21:24:39 | 2 | 229 | 194–264 | 0 | 0–6 | 9 |
| 21:24:45 | 3 | 216 | 208–253 | 0 | 0–6 | 8 |
| 21:25:50 | 4 | 273 | 160–255 | 0 | 0–6 | 9 |
| 21:26:54 | 5 | 222 | 150–264 | 171 | 0–6 | 8 |
| 21:27:41 | 6 | 249 | 220–259 | 171 | 0–5 | 7 |

Both Code failures shut down the simulator before asking for the wallpaper log. Both printed “device is not booted” followed by “nothing about it in the log”. Only the CPU samples establish wallpaper activity there. The workflow now reads the log first and distinguishes an unavailable log from an empty one. State and shutdown each have a 30-second bound within the existing cleanup step, which itself timed out in MOSS 4. The existing process and memory samples now report the app PID and free pages in MiB at the last sample. Those pages are different from the pre-test memory pressure percentage. A PID alone does not establish responsiveness.

## Frequency on the integration branch

For the seven days ending December 26 at 12:26 UTC, 36 of 39 runs of `ios.yml` on `lane-int/moss` finished without cancellation. Counting each run once, 13 had a failed job with at least one of the reported symptoms (missing process ID, termination failure, screenshot or query timeout, or runner hung before connection). Five had either multiple kinds of UI symptom in one failed job or the explicit pre-connection hang. Eight had a case marked as begun without a result. The groups overlap. These are counts of symptoms. Neither the host image nor wallpaper work alone explains all of them.
