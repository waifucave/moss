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

A conversation whose bot or coding session has a browser tab open on the computer shows a Browser button: the live view of that
tab (`TabWatchScreen`, `TabWatchModel`), as on the iPhone. H.264 goes through `MediaCodec` (low-latency mode on Android 11 and
newer) onto a `SurfaceView`, whole JPEG pictures through `BitmapFactory`; VP8 is said to be unsupported. "Take over" holds the tab
(the bot waits): taps, a one-finger drag, a two-finger pan and the keyboard then go to the tab, and "Give back" or leaving the
screen lets the bot go on. Over a slow relay the computer sends pictures only, and the screen says so. Not here yet: the phone as a browser place for a bot.

Settings has a Screen row (`ScreenFlow`, `ScreenWatchModel`): the paired computer's displays, then the live view of one, decoded
as the tab view is. A drag moves the pointer like a trackpad (a tap clicks, a two-finger tap right-clicks, a two-finger drag
scrolls, hold then drag drags), or "Direct touch" puts it where the finger is; a mouse or trackpad pointer acts where it points;
the soft keyboard sends text and Return, Backspace, Tab, Escape and the arrows as keys, and a hardware keyboard's keys go as the
computer's key codes with their modifiers. Input is in the display's own points. A cancelled touch, lost keyboard focus and
leaving the screen let go of every button and key held before the watch stops.

The one permission is the camera (`android.permission.CAMERA`, not required: `android.hardware.camera.any` is optional). It is asked
for once, when the pairing screen shows its scanner and after a line saying what it is for, to read the QR code on the computer
(CameraX and ZXing's own reader; no Google Play services). Nothing is recorded or kept. If it is refused, or the phone has no
camera, the pairing code can be pasted into the field that is always under the scanner. The composer's Camera row (a picture
for a message) asks for the same permission the first time it is used.

## Building

Nothing is built on a developer Mac: `.github/workflows/android.yml` builds both apps (the `fake` build), runs the shared
module's tests and uploads a picture of every screen in light and dark (`android-pictures`). `android-engine.yml` builds the
`real` build of both apps and uploads the two APKs as the artifact `android-real-apks`. They are debug-signed with the runner's own
debug key, which is different every run, so a newer one cannot be installed over an older one: uninstall the older app first.
Locally, with a JDK 21 and the Android SDK, the fake build and its pictures:
`gradle -p apps/android :moss:assembleFakeDebug :code:assembleFakeDebug :shared:recordRoborazziFakeDebug` (Gradle 9.8.2, the
version the workflows pin; no wrapper jar is committed). The real build also needs the core's native libraries and binding
(the first steps of `android-engine.yml`).

Every dependency is checked against `gradle/verification-metadata.xml`. A new one is recorded by a by-hand run of
`android-engine.yml` with `write_verification_metadata`, which prints the change in its log.

For a picture of one state on a device (the fake build), the activity takes the iPhone's launch arguments as extras, for example
`adb shell am start -n com.waifucave.moss.android/.MainActivity --es screen conversation --es scenario midTurn`.

## Minimum Android version: 8.0 (API 26)

- It covers practically every phone in use today: Google's own distribution figures put Android 8.0 and newer at well over
  ninety per cent of active devices (check the current figure in Android Studio's "API level distribution" before a release).
  Unlike the iPhone, Android phones stay on old versions for years, so the newest release alone would shut most people out.
- It is the floor the code needs without extra machinery: `java.time` (every time on screen) without desugaring, and adaptive
  launcher icons only, so the icons are two small vector files per app and no bitmaps.
- Going lower would buy little (a few per cent of phones, all past their last security update) and cost desugaring and
  bitmap icons. Predictive back needs Android 13 or newer; older phones get the plain back gesture, which the same code serves.
