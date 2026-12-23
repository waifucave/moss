# MOSS on the Mac and the iPad: the approved design

Written part by part as the owner approves it. What is not here is still open. Sizes are in points.

## The Mac's top bar (approved 2026-12-23)

One bar across the window's top, in the bots' strip's own ground, so bar and strip are one piece round the page. Mac only: the iPad has none, and the Windows and Linux windows are not designed yet.

| What | Value |
|---|---|
| Height | 40, the whole width; it drags the window |
| Ground | the strip's, `--list-bg`: `#F6F6F6` light, `#131313` dark; no line under it |
| The window's buttons | the system's own, at x 9, y 13 (`trafficLightPosition`) |
| Bell, sidebar button | at the right end: 36 x 36 each, 2 apart, 2 from the top, 8 from the right; signs 22; no glass, as nothing passes under them |
| Under the pointer, or open | `--hover` behind the sign, a circle of 36, the same as on every sign of both strips |
| The bell's list | its top 42 under the window's |
| The page | starts under the bar; radius 16 only where bar and strip meet (top left; top right while the right sidebar is open); a 1 pt rim (8 % black, 16 % white in dark) and a soft shadow (`0 0 20px`) |
| The bot's face and name | stay on the page, not in the bar |
| Plus | 2 under the bar |

States: light and dark, the small window (760 x 600) and the right sidebar open were looked at. Full screen (where the system hides its buttons) was not.

Where it is: the end of `src/window/window.css`, and `trafficLightPosition` in `src/main/index.ts`.
