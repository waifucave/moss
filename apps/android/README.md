# MOSS for Android

Two phone apps built from one shared module, mirroring the iPhone apps (`apps/ios`):

- `moss/`: **MOSS** (`com.waifucave.moss.android`), the bots.
- `code/`: **MOSS Code** (`com.waifucave.moss.code.android`), sessions with coding agents.
- `shared/`: the models, the `EngineClient` interface (the same calls and names as the iPhone's, so the shared core's binding
  fits both), `FakeEngineClient` with the iPhone fake's sample data, the faces (a port of the desktop kit, held to the
  JavaScript by `LivingBotsTest`), and every screen in Jetpack Compose and Material 3.

Two builds of each app, picked by the product flavour `engine`:

- `real`: what a person runs. The screens run on the shared phone core (`native/phone-core`, through the `:engine` module and its
  Kotlin binding): pairing, the link to the computer, bots, sessions and cards. It holds no sample data and no test hook.
- `fake`: the in-memory sample (`FakeEngineClient`), for the pictures, the JVM tests and a run with no computer.

The core and the binding are built, and the real build proven against a real engine in an emulator (both apps pair, list, talk,
answer a card, survive the engine restarting and unpair), by `.github/workflows/android-engine.yml`. Nothing here asks for a
fingerprint, a face or the device credential.

A conversation whose bot or coding session has a browser tab open on the computer shows a Browser button: that tab
(`TabWatchScreen`, `TabWatchModel`), as on the iPhone, in its newest picture (`browser.picture`), asked for once a second and only in front. "Take over" starts
its stream (`browser.stream`), and giving it back ends it. H.264 goes through `MediaCodec` (low-latency mode on Android 11 and
newer) onto a `SurfaceView`, whole JPEG pictures through `BitmapFactory`; VP8 is said to be unsupported. "Take over" holds the tab
(the bot waits): taps, a one-finger drag, a two-finger pan and the keyboard then go to the tab, and "Give back" or leaving the
screen lets the bot go on. Over a slow relay the computer sends pictures only, and the screen says so.

## Tabs on the phone or tablet

Keep MOSS or MOSS Code open and connected. When a bot or coding session attaches to this environment, OpenSky's
`js` opens new built-in tabs here. Each tab has its own Android WebView profile and sign-ins. Its page opens over
the app. Touch it to take over, then tap **Give back** or **Done**. If the link ends while you're using the page,
it stays yours until you leave. The other tabs close. A background connection can keep messages current without
offering the browser.

The app checks for separate profiles and isolated script worlds in Android System WebView. Update WebView if the
phone is connected but its browser is unavailable. The page has no app interface or file access. As on iPhone,
scripted clicks and typing don't work on every site, you enter passwords yourself and tabs don't save downloads.

`PhoneBrowserLink` takes the shared core's `browser.phone` stream. The shared module's `browser/` folder holds the
server, tab, script world and sheet. The engine workflows run the same OpenSky steps against a local sample site
in both phone apps (`apps/ios/EngineTests/harness/browser-js.mjs`). Android uses a second emulator for this suite.

Settings has a Screen row (`ScreenFlow`, `ScreenWatchModel`): the paired computer's displays, then the live view of one, decoded
as the tab view is. A drag moves the pointer like a trackpad (a tap clicks, a two-finger tap right-clicks, a two-finger drag
scrolls, hold then drag drags), or "Direct touch" puts it where the finger is; a mouse or trackpad pointer acts where it points;
the soft keyboard sends text and Return, Backspace, Tab, Escape and the arrows as keys, and a hardware keyboard's keys go as the
computer's key codes with their modifiers. Input is in the display's own points. A cancelled touch, lost keyboard focus and
leaving the screen let go of every button and key held before the watch stops.

MOSS asks for the camera (`android.permission.CAMERA`, not required: `android.hardware.camera.any` is optional). It is asked
for once, when the pairing screen shows its scanner and after a line saying what it is for, to read the QR code on the computer
(CameraX and ZXing's own reader; no Google Play services). Nothing is recorded or kept. If it is refused, or the phone has no
camera, the pairing code can be pasted into the field that is always under the scanner. The composer's Camera row (a picture
for a message) asks for the same permission the first time it is used.
The microphone in the message box writes down what the person says (`ui/SystemEar.kt`, `vm/Dictation.kt`), at the cursor and never
sent by itself. It is shown only on a phone whose Android has a recogniser that runs on the phone (`SpeechRecognizer`'s on-device
one, Android 12 and newer); `android.permission.RECORD_AUDIO` is asked for once, at the first tap on it.
MOSS Code also declares the foreground-service permissions and the notification permission of its tab bar's keep-current service
(below).

A session's terminal (`TerminalView`) takes the keyboard while it has the focus: each key goes to the program at once, as on the desktop
(`TerminalKeys`). The row under it has the keys a phone's keyboard lacks; Ctrl and Alt go with the next key. What the program writes is read by
`TerminalScreen`: colours, the cursor, and programs that draw the whole screen. A paste of several lines is asked about first.

A text file of a session's folder can be changed where it is shown (`FileEditor`, `FileEdit`; at most 512 KiB). A save names the file as it was
opened: one that changed on the environment meanwhile isn't written over, and the person replaces it, loads the new one or goes on editing.
Unsaved words are asked about before the file is left. A folder on another environment is
judged there: a refusal is said in that environment's words, and a save that waits for a card goes on, its words kept, while the person answers it.

In the browser tab a phone watches, the person can point at a part of the page (`PagePointer`; `browser.point`): they choose in a picture of
it, so the page gets no press, and the part goes into the message as a picture with the page's own words as a file, each line marked as the page's.
**Device** shows the page as a phone's or a tablet's, turned or at a size of their own (`browser.device`), while the person has it taken over.

A **private chat** is in no list and not kept on the phone (`SessionsListModel.privates`). When the phone was away for a moment it goes on as it was, and
the start page offers it again; the environment deletes it after a minute without the phone, and the start page says so.

## Sharing and the icon's shortcuts

On an attached keyboard Return sends in either composer, Shift+Return adds a line and Escape stops the turn; the keys on the screen keep their
Return as a line. Ctrl+Return sends too. While a coding agent takes messages during a turn, Ctrl+Shift+Return queues the message for the end of
the turn. The other shortcuts are the iPad's with Ctrl for Command (`PhoneKeys`; Meta works in place of Ctrl): in MOSS Code Ctrl+N, T, comma, F or
K, [ and ], Tab, W and 1 to 4 for the sessions and their tabs, Ctrl+Shift with a letter for the session's panels, and a question's letters answer it.
The system lists them with Meta+/.
Photos takes multiple pictures and, where the conversation accepts files, videos. A picture or file can go without a caption.

"Share" in any app offers MOSS and MOSS Code (`DoorActivity`, SEND and SEND_MULTIPLE). What is shared goes into the message box of the
bot or session chosen last and waits there unsent; "Choose another" over the box takes it to another one. It goes in as a picked file
does, with the same limits, and is only ever data: shared words are no command and choose no setting. MOSS's bots stand in the share
sheet themselves, with their faces. A long press on the icon shows "New message" and the last bots, or "New session" and the last
sessions (`AppShortcuts`); a shortcut only opens its place.

## MOSS Code's tab bar and the keep-current service

MOSS Code's drawer has an icon-only bar of up to four sessions. A tap opens a session. A long press lets the person
move a tab, remove it or edit the list. A session tab shows the shared shard for MOSS agents, or the agent chooser's mark
for other agents. The sessions list below keeps only the status and pin. Home uses the MOSS Code app tile.

Every session on the bar is followed live (`session.attach`; the client holds up to 32 followed sessions, the bar's are pinned
and never let go for another conversation, and a conversation the bar drops is detached), and coming back to the front dials the computer at once and
follows each again from its last event, in one pass.

When the app leaves the front with something on the bar, `KeepCurrentService` (a foreground service of type `remoteMessaging`,
started from `onStop` while the app is still visible) keeps the link and the bar's sessions current for up to 10 minutes, with a
low-importance notification "Keeping N sessions current". It stops at 10 minutes, when the app is back in front, or when the bar
is empty. Permissions: `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_REMOTE_MESSAGING` and `POST_NOTIFICATIONS` (asked once, when the
bar first has an item; if it is refused the service still runs, only its line is hidden). If Android refuses to start it
(`ForegroundServiceStartNotAllowedException`), the app logs it once and carries on.

Older clients can still send a session icon. The bar ignores it. The shared line icons remain available for projects.

### Play Console: foreground-service declaration (MOSS Code)

- Foreground service type: `remoteMessaging` (`android:foregroundServiceType="remoteMessaging"`, permission
  `FOREGROUND_SERVICE_REMOTE_MESSAGING`).
- What it does for the user: MOSS Code is a remote control for coding sessions running on the person's own computers. When the
  person puts the app away, the service keeps the app's connection to those computers open, and the sessions on the tab bar
  receive their new messages, for at most 10 minutes, so that coming back to the app shows each session current and the person
  can move between them at once.
- Why a foreground service and nothing lighter: the connection is a live, two-way link to the person's computer that must stay
  open while the app is not visible; scheduled or deferred work would let it close and every session would then have to be read
  again from the start. The person sees it at all times: a notification, "Keeping N sessions current".
- Limits: it starts only from the visible app (the activity's `onStop`), never at boot or from a broadcast; it stops itself
  after 10 minutes, as soon as the app is in front again, and when the bar is empty. It collects nothing and sends nothing but
  the link the app already has with the person's own computer.
- Demonstration for review: open MOSS Code with a computer paired and a session running, press Home; the notification appears
  and disappears after 10 minutes or on return.


## Building

Nothing is built on a developer Mac: `.github/workflows/android.yml` builds both apps (the `fake` build), runs the shared
module's tests and uploads a picture of every screen in light and dark (`android-pictures`). `android-engine.yml` builds the
`real` build of both apps and uploads the two APKs as the artifact `android-real-apks`. They are debug-signed with the runner's own
debug key, which is different every run, so a newer one cannot be installed over an older one: uninstall the older app first.

What a person installs is the `real` flavour's release build: `android-release.yml` builds both apps unsigned, and
`scripts/sign-release.sh` signs them with one key, in that workflow or in the owner's own terminal. A run without the owner's key
uses one made for the run, and every file it gives is called `THROWAWAY-…`. The same workflow installs both on Android 16, opens,
turns, leaves and updates them, and tries the background service there with the sample build. The version is `VERSION`'s.
A copy that didn't come from Google Play says in Settings when the environment runs a later version, with the way to the downloads;
the environment says its version as the phone connects, so no server is asked.

What the owner decides for the phone apps on both systems (where a reported answer goes, the privacy policy's page, the demo) is one
file: `apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Resources/phone-release.json`.

Locally, with a JDK 21 and the Android SDK, the fake build and its pictures:
`gradle -p apps/android :moss:assembleFakeDebug :code:assembleFakeDebug :shared:recordRoborazziFakeDebug` (Gradle 9.8.2, the
version the workflows pin; no wrapper jar is committed). The real build also needs the core's native libraries and binding
(the first steps of `android-engine.yml`).

Every dependency is checked against `gradle/verification-metadata.xml`. A new one is recorded by a by-hand run of
`android-engine.yml` with `write_verification_metadata`, which prints the change in its log.

For a picture of one state on a device (the fake build), the activity takes the iPhone's launch arguments as extras, for example
`adb shell am start -n com.waifucave.moss.android/.MainActivity --es screen conversation --es scenario midTurn`.

## The walks

`WalkTest` (in `:shared`'s JVM tests) taps, types into, scrolls and goes back from every control it finds, from a few starts on every run;
with `MOSS_WALK=up` or `MOSS_WALK=lost` in the environment it walks every start much longer, the second time with the link lost.
`scripts/walk.sh <folder> [moss|code]` does the same kind of thing on an emulator that is up, with the fake build installed: dark and
light, the largest text, a turned device, leaving and coming back, the process ended while away, and random touches.

## Minimum Android version: 8.0 (API 26)

- It covers practically every phone in use today: Google's own distribution figures put Android 8.0 and newer at well over
  ninety per cent of active devices (check the current figure in Android Studio's "API level distribution" before a release).
  Unlike the iPhone, Android phones stay on old versions for years, so the newest release alone would shut most people out.
- It is the floor the code needs without extra machinery: `java.time` (every time on screen) without desugaring, and adaptive
  launcher icons only, so the icons are two small vector files per app and no bitmaps.
- Going lower would buy little (a few per cent of phones, all past their last security update) and cost desugaring and
  bitmap icons. Predictive back needs Android 13 or newer; older phones get the plain back gesture, which the same code serves.
