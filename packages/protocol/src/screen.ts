// MOSS protocol area: remote control of a computer's screen. Built in, like the browser (not a plugin). On each
// computer the engine runs one native helper per OS (macOS first: `moss-screen`, native/screen); the person's phones
// and his other computers watch a display and drive it over the EXISTING device link, on link streams of their own:
// no new port, key or pairing.
//
// ## The calls
//
// * `screen.displays`: this computer's displays, from its helper. Where there is no helper (Windows and Linux for now,
//   or an engine run from source) the list is empty and says why (`reason`).
// * `screen.watch { display, maxKbps?, window?, codecs? }`: starts a session for the calling device and answers `{ stream, display,
//   window }`. The computer then OPENS a link stream to that device (`screen.stream`, below). Asking again for the same
//   display from the same device answers the same session, which goes on in what is named now ("Better video", below). The computer shares ONE capture among the devices watching
//   (one display at a time: a watch for another display while one is being watched is refused until its viewers have gone).
// * `screen.stop { stream }`: ends the caller's own session. A session ends by itself when its link goes down, when the
//   device is revoked, or when the helper stops. The capture runs while any viewer watches and stops with the last one.
//
// Who the caller is comes from the authenticated link, never from the params: a phone's `remote` link client is "the
// user on that device"; another computer calls through `peer.call` as the person (`as.kind: "user"`). All three calls are
// `noSessions`: a call made for a session, a plugin or the core of the calling computer is refused by `peerCallVerdict`.
//
// ## `screen.stream` (computer to viewer, video)
//
// The computer opens `link.openStream("screen.stream", "screenshots", meta)` with
// `meta = { v: 1, stream, display, acks: true, window }` (and `relayed: true` on a relayed link, below). The frames are the helper's, unchanged: the browser stream's
// frame format (`packages/core/src/browser/stream.ts`: a 16-byte header, then a config, H.264 Annex B frames or an
// ended), a config first and then a keyframe. The viewer acknowledges each frame it decodes or drops with an ack on the
// same stream (kind 4, the frame's timestamp, flags bit 0 = "I need a keyframe"); the computer keeps at most `window`
// frames unacknowledged for it and drops deltas for a viewer that falls behind. One slow viewer never holds back another.
//
// ## A relayed link: a smaller video
//
// A link that runs through a relay (`LinkView.path` is `relay`) carries about 92 KB/s, and the relay is shared. `screen.watch` then answers
// `relayed: true` and the stream's meta says the same; the computer sends H.264 at most 1280 pixels wide, 20 pictures a second and 600 kbit/s
// (4.5 MB a minute at the most; a still screen costs nothing), and less when the link carries less. A viewer shows `SCREEN_RELAY_NOTICE` while
// `relayed` is true. Input and the cursor (`screen.control`) work as on any link: their messages are tiny.
//
// The capture is one for every device watching, so while a relayed device watches, the others get the smaller video too. A link that falls back
// to a relay during a watch, or is direct again for five seconds, has the capture begun anew for everyone watching: a brief gap and a new config frame.
//
// `mode: "stills"` says still pictures: the config frame says `"codec":"jpeg"`, and each frame is one whole JPEG picture and a keyframe (the
// browser stream's `jpeg` codec), at half the display's size, about one a second, and only when the screen changed (and one every 5 seconds with
// no change). A `preview` gets them, and a computer from before the smaller video sent them on a relayed link.
//
// ## Better video
//
// A viewer that names nothing in `codecs` gets H.264 Baseline, as always. One names what its own system says it can decode: `h264-high` (H.264 High) and
// `hevc` (HEVC Main); a name the computer doesn't know is left out, and an older computer leaves out the whole field. The computer uses the best one that EVERY
// device watching has named and that it can make itself in hardware; the config frame says which: `"codec":"h264"` with its profile in `codecString`, or
// `"codec":"hevc"`, Annex B too, with the VPS, SPS and PPS in band before each keyframe. An HEVC config goes only to a viewer that named it. When the best one
// changes (a device joins or leaves) the capture is begun anew for everyone watching, as for a relay: a new config and a keyframe, and a viewer keeps its
// last picture until then. A viewer whose decoder fails asks `screen.watch` again without that one, and doesn't name it again for that watch.
//
// ## The two macOS grants (`screen.permissions`, `screen.ask`)
//
// On macOS the helper is the program "MOSS Screen" (`MOSS Screen.app`, identifier `com.waifucave.moss.screen`; the dev profile's is the
// same folder with the identifier `.dev` and the display name "MOSS Screen Dev"), and it alone holds Screen Recording (viewing) and Accessibility (control): the engine and the apps
// hold neither, and the same grant serves both apps. `screen.permissions` reads them and never raises a macOS prompt. `screen.ask`
// asks macOS for them (its own prompts) and is the person's own press in a window (Settings, "Allow…"); nothing else asks. Both are
// the app's own calls on its own engine (role `app`, `userOnly`) and are not on the remote list. A phone learns of a missing grant
// in the words of `screen.displays`' `reason` (Screen Recording), the control stream's `notice` line (Accessibility) and a session's
// `ended` message (macOS asking again, about once a month, whether to keep allowing viewing: someone has to click Allow on that computer).
//
// ## `screen.control` (both ways, input and cursor)
//
// After `screen.watch` the viewer opens `link.openStream("screen.control", "control", { stream })` to the computer, for a
// session its OWN device started (a stream for another device's session is refused, as is a second one for the same
// session). Both ways it carries UTF-8 JSON lines: one object per line, ended by "\n", at most `SCREEN_CONTROL_LINE_MAX`
// bytes.
//
// * Viewer to computer: `ScreenInput`. Coordinates are in the watched display's own POINTS, from its top-left corner
//   (0 to the display's `width` and `height`): the computer adds the display's origin, so a viewer never needs the
//   desktop's global layout. A position outside the display is brought to its edge. Keys are the computer's virtual key
//   codes (macOS: Carbon's `kVK_*`), with the held modifiers named in `flags`. When the control stream ends, or the
//   session does, every button and key still held is released.
// * Computer to viewer: `ScreenControlEvent`. `cursor` says where the pointer is, in the same display points (it may lie
//   outside the display when the pointer is on another one), and which shape it has; each shape is sent once, with its
//   picture (`cursorShape`), before the first `cursor` that names it, and a viewer that opens its control stream late is
//   sent the shapes known so far. The pointer is never in the video.
// * Lines about the session itself: `ScreenControlNotice` (one plain line for the person), `ScreenControlStats` (once a second: which way the link
//   runs, the pictures sent, what holds them back), and the pair that measures the delay from an input to its picture: the viewer's
//   `ScreenViewerNote` `mark` after an input, answered with `ScreenControlMark`. The viewer's `report` goes to both computers' logs.
//
// ## Copy and paste
//
// While the person controls a computer, what he copies there goes to the computer he sits at, and what he pastes comes from it: text, and pictures as PNG.
// It goes on the control stream, cut into lines of `SCREEN_CLIP_PART` (`ScreenClipPart`, base64), so a line stays under the limit; one that knows it
// says so (`clip` in `ScreenControlStats`; the viewer's note `clips`), and an older one skips the lines.
//   * Pasting: the viewer sends the clip (`ScreenViewerClip`) and then the paste keys; the computer puts it on its own clipboard before it presses them. The
//     viewer reads its own clipboard only for the person's own paste.
//   * Copying: when the computer's clipboard changes within a few seconds of an input of this viewer's, and only then, the computer reads it and sends it
//     (`ScreenControlClip`); the person's own engine puts it on the clipboard there. A device that only watches is never sent any.
//   * At most `SCREEN_CLIP_MAX` bytes; through a relay text alone, at most `SCREEN_CLIP_RELAY_MAX`. Its content is never written to a log.
//
// ## Whose sound
//
// A viewer hears everything the computer plays (the note `sound`), or only one app of it, or whichever app is in front there (the note `hear`). A computer that
// can do the latter says so once a second with the apps that play something now (`soundFrom` in `ScreenControlStats`), and only to one that says so is `hear`
// sent: an older computer, or an older engine between the two, skips that line, and then nothing is heard, never everything. The choice is the session's own:
// two viewers of one screen each hear what they chose, and it ends with the session. An app's helper programs are the app. An app that has ended is silent
// (`gone`), and is heard again when it is opened again.
//
// ## The person's own app watching ANOTHER computer (`screen.remote.*`)
//
// The desktop app talks only to its own engine (A). The person at A watches and drives computer B's screen through it:
// `screen.remote.displays {computer}` and `screen.remote.watch {computer, display?, maxKbps?, window?}` (role `app`, the
// person's own call) make engine A call B's `screen.displays` and `screen.watch` through `peer.call` as the person (the
// calls are `noSessions`, which is what lets a peer's call for the person through), take B's `screen.stream` link stream
// as it arrives, and open `screen.control` to B. The answer is B's own, passed through unchanged (`relayed` and `mode`
// included, see above), with A's own `session`. `screen.remote.stop {session}` ends
// both sides. A session whose app view doesn't attach within 15 seconds is stopped, and so is one whose app view ends or
// whose connection closes.
//
// The bytes go to the app's view as the browser stream's frames, UNCHANGED (B's config, keyframes, deltas and ended), on
// the engine's core streams (the app view's own `StreamHub` endpoints, one each way, the general mechanism a plugin's
// channel uses), never a second carrier:
//   * engine to app (the downlink): B's frames as they came, plus kind 5, `SCREEN_FRAME_EVENT`: a frame whose payload is one
//     JSON `ScreenControlEvent` (the cursor and its shapes), timestamp 0;
//   * app to engine (the uplink): the viewer's acks (kind 4, the frame's timestamp, flags bit 0 = "I need a keyframe"),
//     which the engine forwards to B on its `screen.stream` unchanged, and kind 6, `SCREEN_FRAME_INPUT`: a frame whose
//     payload is one JSON `ScreenInput` (display points of B's display), which the engine writes to B's `screen.control`.
// A downlink that backs up has its deltas dropped until the next keyframe, with B asked for one (an ack with bit 0); the
// dropped frames are acknowledged to B by the engine so its window moves.
import { z } from "zod";
import { AnyPluginId, BotId, ComputerName, Ok, SCREEN_BOT_PICTURE_MAX, SessionId, ViewerRelayed, Whose } from "./common";
import { LinkPath } from "./devices";
import { NOT_A_SETTING } from "./chat-reach";
import { coreEvent, defineEvent, defineMethod } from "./rpc";
import { utf16 } from "./strings";

/** The link stream a session's video goes on, computer to viewer. */
export const SCREEN_STREAM_LABEL = "screen.stream";
/** The link stream a session's input and cursor go on, both ways. */
export const SCREEN_CONTROL_LABEL = "screen.control";
/** A frame of the screen link's frame format that carries one JSON `ScreenControlEvent` (engine to app view). */
export const SCREEN_FRAME_EVENT = 5;
/** A frame of the screen link's frame format that carries one JSON `ScreenInput` (app view to engine). */
export const SCREEN_FRAME_INPUT = 6;
/** A frame of the screen link's frame format that carries one Opus packet of what the computer plays: 48 kHz, stereo, 20 ms, stamped by the pictures' clock.
 *  It goes on `screen.stream` between the pictures, is never acknowledged, and comes only to a viewer that asked (`sound` or `hear` in `ScreenViewerNote`). */
export const SCREEN_FRAME_SOUND = 7;
/** The most a `screen.remote.watch` session may wait for its app view's attach. */
export const SCREEN_REMOTE_ATTACH_MS = 15_000;

/** What a viewer shows while `screen.watch` says `relayed: true`: the computer sends a smaller video (an older one still pictures). */
export const SCREEN_RELAY_NOTICE = "Less detail: the connection goes through a relay";
/** The largest `window` a viewer may ask for: frames in flight before the computer waits for an ack. */
export const SCREEN_WINDOW_MAX = 8;
/** The default `window`. */
export const SCREEN_WINDOW_DEFAULT = 2;
/** A line on the control stream is at most this many bytes, "\n" included: a longer one ends the stream. */
export const SCREEN_CONTROL_LINE_MAX = 64 * 1024;
/** The most base64 one line of a copy carries (whole groups of four), the most bytes one copy has, and the most through a relay (text only there). */
export const SCREEN_CLIP_PART = 24_000;
export const SCREEN_CLIP_MAX = 8 * 1024 * 1024;
export const SCREEN_CLIP_RELAY_MAX = 256 * 1024;
/** The most text one `text` input carries, in UTF-16 code units. */
export const SCREEN_TEXT_MAX = 1024;

/** A display's id, as the helper names it (macOS: `CGDirectDisplayID`, an unsigned 32-bit number). */
export const ScreenDisplayId = z.number().int().min(0).max(2 ** 32 - 1);

/** One display of the computer. Points are the operating system's layout units; pixels are the display's own. */
export const ScreenDisplay = z.object({
  id: ScreenDisplayId,
  /** The display's top-left corner in the computer's global layout, in points. */
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  pixelWidth: z.number().int().positive(),
  pixelHeight: z.number().int().positive(),
  /** Pixels per point (2 on a Retina display). */
  scale: z.number().positive(),
  main: z.boolean(),
});
export type ScreenDisplay = z.infer<typeof ScreenDisplay>;

/** The videos beyond H.264 Baseline that a viewer may name, the best first. */
export const SCREEN_CODECS = ["hevc", "h264-high"] as const;
export type ScreenCodec = (typeof SCREEN_CODECS)[number];
/** What a viewer names. Not an enum: one this computer doesn't know is no reason to refuse the watch. */
const Codecs = z.array(utf16(32, 1)).max(16);
/** An uplink frame's payload (`SCREEN_FRAME_INPUT`) that is the person's own engine's alone and never goes further: this view's decoder failed, and the engine
 *  asks the computer again with what is named here. An older engine skips it. */
export const ScreenRemoteAgain = z.object({ kind: z.literal("codecs"), codecs: Codecs });
export type ScreenRemoteAgain = z.infer<typeof ScreenRemoteAgain>;

/** Which kind of computer a screen belongs to: its viewers name the modifier keys by it (Ctrl, Alt, Win or Super on Windows and Linux; ⌃ ⌥ ⌘ on a Mac). */
export const ScreenOs = z.enum(["macos", "windows", "linux"]);
export type ScreenOs = z.infer<typeof ScreenOs>;

/** The lines a viewer shows under "When no one is there": the computer's own fixed sentences about itself. */
export const ScreenAway = z.array(utf16(256, 1)).max(8);

const Point = z.number().finite().min(-1_000_000).max(1_000_000);
const Button = z.enum(["left", "right", "middle"]);
const Modifier = z.enum(["shift", "control", "option", "command"]);

/** One input event, viewer to computer, a line of the control stream. */
export const ScreenInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), x: Point, y: Point }),
  z.object({ kind: z.literal("down"), button: Button.default("left"), x: Point, y: Point, clicks: z.number().int().min(1).max(3).default(1) }),
  z.object({ kind: z.literal("up"), button: Button.default("left"), x: Point, y: Point, clicks: z.number().int().min(1).max(3).default(1) }),
  /** Pixels; a wheel acts where the pointer is. */
  z.object({ kind: z.literal("wheel"), dx: z.number().finite().min(-100_000).max(100_000), dy: z.number().finite().min(-100_000).max(100_000) }),
  z.object({ kind: z.literal("keyDown"), code: z.number().int().min(0).max(0xffff), flags: z.array(Modifier).max(4).optional() }),
  z.object({ kind: z.literal("keyUp"), code: z.number().int().min(0).max(0xffff), flags: z.array(Modifier).max(4).optional() }),
  z.object({ kind: z.literal("text"), text: utf16(SCREEN_TEXT_MAX, 1) }),
]);
export type ScreenInput = z.infer<typeof ScreenInput>;

export const ScreenClipType = z.enum(["text", "png"]);
export type ScreenClipType = z.infer<typeof ScreenClipType>;
const clipPart = { id: z.number().int().min(0).max(2 ** 31), type: ScreenClipType, data: utf16(SCREEN_CLIP_PART).regex(/^[A-Za-z0-9+/]*={0,2}$/), last: z.literal(true).optional() };
/** One piece of something copied: the pieces of one `id` come in order, the last says so. */
export type ScreenClipPart = { id: number; type: ScreenClipType; data: string; last?: true | undefined };
/** What the person pastes, viewer to computer, before the paste keys. */
export const ScreenViewerClip = z.object({ kind: z.literal("clip"), ...clipPart });
export type ScreenViewerClip = z.infer<typeof ScreenViewerClip>;
/** What the person copied there, computer to viewer. */
export const ScreenControlClip = z.object({ ev: z.literal("clip"), ...clipPart });
export type ScreenControlClip = z.infer<typeof ScreenControlClip>;

/** One event, computer to viewer, a line of the control stream. */
export const ScreenControlEvent = z.discriminatedUnion("ev", [
  z.object({ ev: z.literal("cursor"), x: z.number().finite(), y: z.number().finite(), shapeId: utf16(128) }),
  z.object({ ev: z.literal("cursorShape"), shapeId: utf16(128), /** The picture at the pointer's own size, base64 PNG: one pixel is one point of the display, and the hot spot is in points. */ png: utf16(2 * 1024 * 1024), hotspot: z.object({ x: z.number().finite(), y: z.number().finite() }), /** The same picture with `scale` pixels a point, for a sharp display. */ sharp: z.object({ png: utf16(2 * 1024 * 1024), scale: z.number().finite().gt(1).max(8) }).optional() }),
]);
export type ScreenControlEvent = z.infer<typeof ScreenControlEvent>;

/** One plain line for the person at the viewer, written to the control stream once, when input arrives that the computer can't act on (control needs
 *  Accessibility for MOSS Screen, which that computer hasn't allowed; viewing works without it). Not a `ScreenControlEvent`: no viewer is made to
 *  know it. A viewer that doesn't read it skips the line (the phones' core and the engine's relay both skip a line they don't know). */
export const ScreenControlNotice = z.object({ ev: z.literal("notice"), text: utf16(256), /** About what he just did (a copy that couldn't be taken), or that something is over: shown for a moment. A line without it stands until one with `over`, or another that stands, comes. */ brief: z.literal(true).optional(), /** The line that stands is no longer so. */ over: z.literal(true).optional() });
export type ScreenControlNotice = z.infer<typeof ScreenControlNotice>;

/** Why a viewer gets fewer pictures than the computer would send: `relay` (its link is relayed), `shared` (another viewer's relay made the one
 *  capture stills), `preview` (stills until it takes over), `encoder` (no video encoder there), `link` (the bitrate was lowered: the link or the
 *  viewer falls behind), `busy` (the encoder can't keep up), `quiet` (the screen itself changes no more often). */
export const ScreenLimit = z.enum(["relay", "shared", "preview", "encoder", "link", "busy", "quiet"]);
export type ScreenLimit = z.infer<typeof ScreenLimit>;

/** An app there, as a viewer lists and asks for it: what it is known by on that computer (a Mac: its bundle identifier), and its name for the person. */
export const ScreenSoundApp = z.object({ app: utf16(256, 1), name: utf16(80, 1) });
export type ScreenSoundApp = z.infer<typeof ScreenSoundApp>;
/** The most apps a viewer is told of. */
export const SCREEN_SOUND_APPS_MAX = 12;

/** How a session runs, computer to viewer, a line of the control stream once a second while pictures are sent. Like the notice it is not a
 *  `ScreenControlEvent`: a viewer or a relaying engine that doesn't know it skips the line. A viewer that gets one may send `ScreenViewerNote`s. */
export const ScreenControlStats = z.object({
  ev: z.literal("stats"),
  /** Which way the link to this viewer runs, as the computer sees it. */
  path: LinkPath,
  /** Pictures sent to this viewer in the last second. */
  fps: z.number().finite().min(0).max(1000),
  /** The bitrate the pictures are held to now, and the most this session may use. */
  kbps: z.number().int().min(0),
  maxKbps: z.number().int().min(0),
  limit: ScreenLimit.optional(),
  /** The screen is locked: the pictures are of the lock screen, where the person may type their password as they would there. */
  locked: z.literal(true).optional(),
  /** Another user's session is on that screen: nothing of this one can be seen until it is switched back. */
  otherUser: z.literal(true).optional(),
  /** This computer can send what it plays (`SCREEN_FRAME_SOUND`). */
  sound: z.literal(true).optional(),
  /** This computer can send the sound of one app, or of the one in front (`hear` in `ScreenViewerNote`): the apps that play something now, and `gone` while the
   *  app this viewer chose isn't open there. */
  soundFrom: z.object({ apps: z.array(ScreenSoundApp).max(SCREEN_SOUND_APPS_MAX), gone: z.literal(true).optional() }).optional(),
  /** This computer takes a paste and sends what is copied (`ScreenViewerClip`, `ScreenControlClip`). */
  clip: z.literal(true).optional(),
  /** Where the time goes there, the last second's means: from the screen's change to the encoded picture, and from sending a picture to its ack. */
  encodeMs: z.number().finite().min(0).optional(),
  roundMs: z.number().finite().min(0).optional(),
});
export type ScreenControlStats = z.infer<typeof ScreenControlStats>;

/** The answer to a viewer's `mark`: the stream's own time (microseconds, as the pictures are stamped) when the mark arrived. The first picture
 *  stamped at or after `at` was taken after the input before the mark. */
export const ScreenControlMark = z.object({ ev: z.literal("mark"), id: z.number().int().min(0).max(2 ** 31), at: z.number().finite() });
export type ScreenControlMark = z.infer<typeof ScreenControlMark>;

/** A viewer's own lines on the control stream that are no input: `mark` follows an input whose delay the viewer measures, `report` says what the
 *  viewer sees (both computers write it to their log). Sent only to a computer that sent `ScreenControlStats`; an older one skips the line. */
export const ScreenViewerNote = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("mark"), id: z.number().int().min(0).max(2 ** 31) }),
  /** This viewer puts what is copied there on the person's own clipboard. */
  z.object({ kind: z.literal("clips") }),
  /** This viewer wants to hear the computer, or no longer. */
  z.object({ kind: z.literal("sound"), on: z.boolean() }),
  /** This viewer wants to hear that app alone, or without `app` the one in front, whichever it is: in place of what it heard. `sound` ends it, or brings
   *  everything again. Sent only to a computer that said `soundFrom`. */
  z.object({ kind: z.literal("hear"), app: utf16(256, 1).optional() }),
  z.object({
    kind: z.literal("report"),
    /** Pictures drawn in a second. */
    fps: z.number().finite().min(0).max(1000),
    /** From an input to the first picture taken after it, on the viewer's screen (the middle one of the last few). */
    delayMs: z.number().finite().min(0).max(60_000).optional(),
    /** From a picture's arrival to its decoded image, the last second's mean. */
    decodeMs: z.number().finite().min(0).max(60_000).optional(),
    width: z.number().int().min(0).max(100_000),
    height: z.number().int().min(0).max(100_000),
  }),
]);
export type ScreenViewerNote = z.infer<typeof ScreenViewerNote>;

/** Why a session ended without its viewer asking: `failed` (the capture or the helper failed), `stopped` (the computer
 *  stopped it: the helper ended the stream, or the engine is closing). */
export const ScreenEndReason = z.enum(["failed", "stopped"]);
export type ScreenEndReason = z.infer<typeof ScreenEndReason>;

export const SCREEN_LINK_METHODS = {
  screenDisplays: defineMethod({
    name: "screen.displays", owner: "L", roles: ["remote", "peer"], noSessions: true,
    params: z.object({ ...Whose }),
    result: z.object({ /** Whose they are. One whose MOSS is older doesn't say it, and knows no `computer`: then they are its own. */ computer: utf16(128).optional(), displays: z.array(ScreenDisplay).max(64), /** Why the list is empty, when it is empty for a reason. */ reason: utf16(256).optional(), /** The computer's own kind, from the engine's platform; a computer that doesn't say is read as a Mac. */ os: ScreenOs.optional(), /** What can't be done from elsewhere while no one is at this computer, one plain sentence each. */ away: ScreenAway.optional() }),
    doc: "The displays of this environment, or of another one (`computer`), that another of the person's devices may watch.",
  }),
  screenWatch: defineMethod({
    /** Starts watching a display from the calling device, whose id the core takes from the authenticated link (never from
     *  these params). The computer opens the `screen.stream` link stream to that device; `window` asks for more frames in
     *  flight (default 2, at most 8: a longer round trip needs a larger one) and the answer says what the computer uses. */
    name: "screen.watch", owner: "L", roles: ["remote", "peer"], noSessions: true,
    params: z.object({
      display: ScreenDisplayId,
      preview: z.literal(true).optional(),
      maxKbps: z.number().int().min(50).max(50_000).optional(),
      window: z.number().int().min(1).max(SCREEN_WINDOW_MAX).optional(),
      /** What this viewer can decode beyond H.264 Baseline (`SCREEN_CODECS`); left out: nothing. */
      codecs: Codecs.optional(),
      ...Whose, ...ViewerRelayed,
    }),
    result: z.object({
      stream: utf16(128, 1), display: ScreenDisplayId, window: z.number().int().min(1).max(SCREEN_WINDOW_MAX),
      /** Present, `true`, when the link to the calling device is relayed: the computer then sends a smaller video, and the
       *  viewer shows `SCREEN_RELAY_NOTICE`. Absent on a direct or LAN link. */
      relayed: z.literal(true).optional(),
      /** `"stills"` when the pictures are JPEG stills and not H.264 (a `preview`; a computer from before the smaller video also when `relayed`). */
      mode: z.literal("stills").optional(),
    }),
    doc: "Streams a display of this computer to the calling device as video (a smaller one on a relayed link), and opens its input and cursor stream.",
  }),
  screenStop: defineMethod({
    name: "screen.stop", owner: "L", roles: ["remote", "peer"], noSessions: true,
    params: z.object({ stream: utf16(128, 1), ...Whose }), result: Ok,
    doc: "Ends the calling device's own screen session.",
  }),
} as const;

/** What a bot does on an environment's screen now, as another of the person's devices shows it before it takes over. */
export const ScreenBot = z.object({
  bot: BotId,
  /** `app`: one app, attached in the background, whose window the picture shows. `screen`: the whole screen, or the part of it the bot looked at. */
  on: z.enum(["app", "screen"]),
  /** The app, by its name; left out where none is known. */
  app: utf16(80, 1).optional(),
  /** What it does, in the words the bot gave its step. */
  doing: utf16(80, 1).optional(),
  /** The newest picture's number, which only grows; left out while there is none. */
  picture: z.number().int().min(1).optional(),
  /** The bot's own pointer in that picture, as parts of its width and height; left out where its place isn't known. */
  pointer: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
  /** One of the person's devices has the screen, and the bot waits. */
  taken: z.literal(true).optional(),
});
export type ScreenBot = z.infer<typeof ScreenBot>;

/** Whose work it is: a bot, or a coding session. Exactly one of the two is named. */
const Worker = { bot: BotId.optional(), session: SessionId.optional() };
const oneWorker = (w: { bot?: string; session?: string }): boolean => (w.bot === undefined) !== (w.session === undefined);
const ONE_WORKER = { message: "name a bot or a session, one of them" };

/** Of the person's devices: how one is named where it has taken a screen over. */
export const SCREEN_TAKEN_NAME_MAX = 200;

/**
 * A computer in use: what a bot or a coding session does there now. It is there from the first act until the turn is over, the person stops it, or nothing was
 * done there for a minute; while one of the person's devices has it, until it is given back. The card in the chat is drawn from it alone.
 *
 * The words of the card are the client's: "<who> is using <computer>"; "your computer" for `computer` only in a window of the environment itself (`here`, and
 * never on a phone); "<who> is using a browser" for `on: "browser"`; with `taken`, "You have control of <computer>" (`mine`) or "Your <by> has control of <computer>".
 */
export const ScreenWork = z.object({
  ...Worker,
  /** The environment it is on, by its name: often another one than the bot's or the session's own. It is what `screen.work`, `screen.watch`, `screen.take` and
   *  `screen.giveBack` take as `computer`. */
  computer: ComputerName,
  /** That environment is the one asked, or the one that told of it. */
  here: z.literal(true).optional(),
  /** `app`: one app's window. `screen`: the whole screen, or a part of it. `browser`: MOSS's built-in browser, a page of its own that isn't on that screen. */
  on: z.enum(["app", "screen", "browser"]),
  /** The app, by its name; left out where none is known. */
  app: utf16(80, 1).optional(),
  /** What it does, in the words the agent gave its step. */
  doing: utf16(80, 1).optional(),
  /** The newest picture's number, which only grows; left out while there is none: the card is its bar alone. */
  picture: z.number().int().min(1).optional(),
  /** The agent's own pointer in that picture, as parts of its width and height. */
  pointer: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
  /** `browser` alone: the tab, as `browser.stream` and `browser.take` name it with `computer`. A browser is taken over through those, not through `screen.take`. */
  tab: utf16(128, 1).optional(),
  /** One of the person's devices has it, and the agent waits. `mine`: the device this is said to. `by`: how that device is called: its kind
   *  ("iPad", "iPhone", "Android phone", "Mac", "PC"), or its own name where the person has two of a kind; left out where it isn't known. */
  taken: z.object({ mine: z.literal(true).optional(), by: utf16(SCREEN_TAKEN_NAME_MAX, 1).optional() }).optional(),
});
export type ScreenWork = z.infer<typeof ScreenWork>;

const ScreenPicture = z.object({ number: z.number().int().min(1), width: z.number().int().positive(), height: z.number().int().positive(), /** A JPEG, base64. */ data: utf16(Math.ceil(SCREEN_BOT_PICTURE_MAX / 3) * 4) });

export const SCREEN_WORK_METHODS = {
  screenWorks: defineMethod({
    name: "screen.works", owner: "L", roles: ["app", "remote"], noSessions: true, userOnly: true,
    chat: NOT_A_SETTING.looking,
    params: z.object({}),
    /** Everything the environment asked knows of, its own and what the person's other environments told it. The newest use first. One bot or session may be at work on
     *  two environments at once: show the one that is shown until it ends, then the next. An environment whose MOSS is older tells of nothing. */
    result: z.object({ list: z.array(ScreenWork).max(256) }),
    doc: "Every bot and coding session that uses a computer now, on any of the person's environments. Without the pictures.",
  }),
  screenWork: defineMethod({
    name: "screen.work", owner: "L", roles: ["app", "remote", "peer"], noSessions: true, userOnly: true,
    chat: NOT_A_SETTING.looking,
    params: z.object({ ...Worker, /** The number of the picture the caller has: the same one isn't sent again. */ after: z.number().int().min(0).optional(), ...Whose }).refine(oneWorker, ONE_WORKER),
    /** `now` null: it uses nothing on that environment now. */
    result: z.object({ now: ScreenWork.nullable(), image: ScreenPicture.optional() }),
    doc: "What a bot or a coding session does on this environment, or on another one (`computer`), with the newest picture it took itself. Nothing is captured for this call.",
  }),
} as const;

export const SCREEN_BOT_METHODS = {
  screenBot: defineMethod({
    name: "screen.bot", owner: "L", roles: ["app", "remote", "peer"], noSessions: true, userOnly: true,
    chat: NOT_A_SETTING.looking,
    params: z.object({ bot: BotId, /** The number of the picture the caller has: the same one isn't sent again. */ after: z.number().int().min(0).optional(), ...Whose }),
    result: z.object({
      /** Null: the bot uses nothing on that environment's screen now. */
      now: ScreenBot.nullable(),
      image: ScreenPicture.optional(),
    }),
    doc: "What a bot does on the screen of this environment, or of another one (`computer`), with the newest picture it took itself. Nothing is captured for this call.",
  }),
  screenTake: defineMethod({
    /** `stream` is the caller's own `screen.watch`. While it holds the screen the bot's acts there are refused; the hold ends with `screen.giveBack` or a moment
     *  after the watch ended, unless the same device took over again by then (another display). */
    name: "screen.take", owner: "L", roles: ["app", "remote", "peer"], noSessions: true,
    params: z.object({ ...Worker, stream: utf16(128, 1), ...Whose }).refine(oneWorker, ONE_WORKER), result: Ok,
    doc: "The person takes the screen over from a bot or a coding session, through the screen they are watching: it stops there and is told.",
  }),
  screenGiveBack: defineMethod({
    name: "screen.giveBack", owner: "L", roles: ["app", "remote", "peer"], noSessions: true,
    params: z.object({ ...Worker, ...Whose }).refine(oneWorker, ONE_WORKER), result: Ok,
    doc: "Gives the screen back to the bot or the coding session it was taken from, which goes on.",
  }),
} as const;

/** What `screen.permissions` and `screen.ask` answer. Where this computer has no helper, `available` is false and the `reason` says why. */
const ScreenPermissionsResult = z.object({
  available: z.boolean(),
  reason: utf16(256).optional(),
  /** MOSS Screen may capture the screen. */
  screenRecording: z.boolean(),
  /** MOSS Screen may post input. */
  accessibility: z.boolean(),
  /** Said by a Windows or Linux computer, which has no macOS grants: the Settings row words itself by it. A Mac says neither. */
  os: z.enum(["windows", "linux"]).optional(),
  /** Linux: whether the desktop is X11 (nothing to allow) or Wayland (the desktop's own dialog). */
  session: z.enum(["x11", "wayland"]).optional(),
  /** A Mac from macOS 27.3 on, when control may be given for chosen apps only. */
  limited: z.literal(true).optional(),
});

export const SCREEN_PERMISSION_METHODS = {
  screenPermissions: defineMethod({
    name: "screen.permissions", owner: "L", roles: ["app"], userOnly: true,
    chat: "reads",
    params: z.object({ /** The state of this moment; without it an answer of the last minutes may come back. */ fresh: z.boolean().optional() }), result: ScreenPermissionsResult,
    doc: "What macOS has granted MOSS Screen (Screen Recording, Accessibility). Reads only: it never raises a macOS prompt.",
  }),
  screenAsk: defineMethod({
    name: "screen.ask", owner: "L", roles: ["app"], userOnly: true, windowOnly: true, noSessions: true,
    chat: { hand: "screenPermission" },
    params: z.object({}), result: ScreenPermissionsResult,
    doc: "The person pressed Allow…: on a Mac, opens MOSS Screen's small window, which asks macOS for its two permissions one after the other and shows what to switch on; the answer is what holds now. Nothing else asks.",
  }),
} as const;

const RemoteComputer = ComputerName;
const RemoteSession = utf16(128, 1);

export const SCREEN_REMOTE_METHODS = {
  screenRemoteDisplays: defineMethod({
    name: "screen.remote.displays", owner: "L", roles: ["app"], userOnly: true,
    chat: "reads",
    params: z.object({ computer: RemoteComputer }),
    result: z.object({ displays: z.array(ScreenDisplay).max(64), reason: utf16(256).optional(), os: ScreenOs.optional(), away: ScreenAway.optional() }),
    doc: "The displays of another of the person's computers, asked through this one (the app's own engine).",
  }),
  screenRemoteWatch: defineMethod({
    name: "screen.remote.watch", owner: "L", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.looking,
    params: z.object({
      computer: RemoteComputer,
      /** Left out: the only one. A computer with none or several is not watched then, and the answer is what it said of them, so the
       *  person's one press on a computer is enough for one display and costs nothing for several. */
      display: ScreenDisplayId.optional(),
      /** With none named: of several the main one is watched, for a screen that is taken over by one press. */
      main: z.literal(true).optional(),
      preview: z.literal(true).optional(),
      maxKbps: z.number().int().min(50).max(50_000).optional(),
      window: z.number().int().min(1).max(SCREEN_WINDOW_MAX).optional(),
      /** What this window can decode beyond H.264 Baseline, for `screen.watch` there. */
      codecs: Codecs.optional(),
      /** A plugin component of this window that will show the session: only that plugin may open it, and only with the answer's `viewer`. */
      viewerPlugin: AnyPluginId.optional(),
    }),
    result: z.union([z.object({
      /** What a plugin component of the window that started the session needs to open its streams: the stream names
       *  `screen.remote/<session>/<viewer>`. The window hands it to its own component; no other window or plugin has it. The window
       *  itself opens `screen.remote/<session>` through its own door and needs none. */
      viewer: utf16(128, 1),
      /** This engine's own id for the session: what the app's view attaches its streams to, and stops. */
      session: RemoteSession,
      /** The other computer's own id for it, which `screen.take` takes (with `computer`) for the bot or the session whose screen it is. */
      stream: utf16(128, 1).optional(),
      computer: RemoteComputer,
      display: ScreenDisplayId,
      window: z.number().int().min(1).max(SCREEN_WINDOW_MAX),
      /** The other computer's own `relayed` and `mode`, passed through unchanged. */
      relayed: z.literal(true).optional(),
      mode: z.literal("stills").optional(),
      /** With `display` left out: the one display, as `screen.remote.displays` says it. */
      only: ScreenDisplay.optional(), os: ScreenOs.optional(), away: ScreenAway.optional(),
    }), z.object({ displays: z.array(ScreenDisplay).max(64), reason: utf16(256).optional(), os: ScreenOs.optional(), away: ScreenAway.optional() })]),
    doc: "Watches and drives a display of another of the person's computers from this one's app, through this engine.",
  }),
  screenRemoteStop: defineMethod({
    name: "screen.remote.stop", owner: "L", roles: ["app"], userOnly: true,
    chat: NOT_A_SETTING.looking,
    params: z.object({ session: RemoteSession }), result: Ok,
    doc: "Ends a screen.remote session on both computers.",
  }),
} as const;

// ## The app window's door to the engine's named streams (`stream.*`)
//
// A core feature may offer a named stream (`StreamHub.offer`): the screen offers `screen.remote/<session>`, `from` (the engine
// writes the frames, the viewer reads) and `into` (the viewer writes its acks and inputs, the engine reads). A plugin's component
// or host half opens one through the plugin API (`streams.fromEngine`, `streams.intoEngine`, capability `screen.remote`). The app's own window, the person's own connection, opens one here, by the same name and direction,
// through the same hub and its flow control, and no second carrier:
//   * `stream.open {name, dir}` answers `{stream}`. `dir: "from"`: the engine writes and the window reads; its pieces come as
//     `stream.event` notifications (`{stream, type: "chunk", data: base64}`, then `end` or `aborted` with a reason) and the window
//     acknowledges what it consumed with `stream.ack {stream, bytes}`: the engine sends no more than a window ahead.
//     `dir: "into"`: the window writes with `stream.write {stream, data: base64}` (at most 32 KiB a piece; the answer comes when the
//     hub has room: the back-pressure) and ends with `stream.end`.
//   * `stream.cancel {stream, reason?}` ends either direction. A window's closing ends every stream it opened.
export const STREAM_EVENT_NOTIFICATION = "stream.event";
/** A piece a window writes, base64, at most (32 KiB of bytes). */
export const STREAM_WRITE_B64_MAX = Math.ceil((32 * 1024) / 3) * 4;
const StreamId = utf16(128, 1);

export const STREAM_DOOR_METHODS = {
  streamOpen: defineMethod({
    name: "stream.open", owner: "L", roles: ["app"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({ name: utf16(128, 1), dir: z.enum(["from", "into"]) }),
    result: z.object({ stream: StreamId }),
    doc: "Opens a stream a core feature offers by name, for the app's own window: read what the engine writes (`from`) or write what it reads (`into`).",
  }),
  streamWrite: defineMethod({
    name: "stream.write", owner: "L", roles: ["app"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({ stream: StreamId, data: utf16(STREAM_WRITE_B64_MAX) }), result: Ok,
    doc: "One piece of a stream the window writes (base64, at most 32 KiB); answered when the engine has room.",
  }),
  streamAck: defineMethod({
    name: "stream.ack", owner: "L", roles: ["app"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({ stream: StreamId, bytes: z.number().int().min(1).max(2 ** 31) }), result: Ok,
    doc: "The window consumed this many bytes of a stream it reads: the engine may send more.",
  }),
  streamEnd: defineMethod({
    name: "stream.end", owner: "L", roles: ["app"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({ stream: StreamId }), result: Ok,
    doc: "The window has written all of a stream it writes.",
  }),
  streamCancel: defineMethod({
    name: "stream.cancel", owner: "L", roles: ["app"], userOnly: true, windowOnly: true,
    chat: NOT_A_SETTING.programs,
    params: z.object({ stream: StreamId, reason: utf16(256).optional() }), result: Ok,
    doc: "Ends a stream from the window's side; the engine's end is told why.",
  }),
} as const;

export const ScreenEndedEvent = coreEvent("screen_ended", { stream: utf16(128, 1), display: ScreenDisplayId, reason: ScreenEndReason, message: utf16(256).optional() });

/** What a bot does on this environment's screen changed; `now` null: it is done there. The picture itself is asked for (`screen.bot`). */
export const ScreenBotChangedEvent = coreEvent("screen_bot_changed", { bot: BotId, now: ScreenBot.nullable() });

/** A computer in use changed (`ScreenWork`), on the environment that says so or on another one it is linked to; `now` null: it is over there. */
export const ScreenWorkChangedEvent = coreEvent("screen_work_changed", { ...Worker, computer: ComputerName, now: ScreenWork.nullable() });

export const SCREEN_EVENTS = {
  screenWorkChanged: defineEvent({
    /** `taken.mine` is said to each connection for itself. `screen_bot_changed` goes on beside it, for clients that know only that one. */
    type: "screen_work_changed", owner: "L", roles: ["app", "remote", "layer"], capability: "screen.remote", schema: ScreenWorkChangedEvent, transient: true,
    fixture: { type: "screen_work_changed", ts: 1781270000000, session: "s_alpha", computer: "Studio", now: { session: "s_alpha", computer: "Studio", on: "app", app: "Notes", doing: "Write the packing list", picture: 3, taken: { by: "iPad" } } },
    doc: "What a bot or a coding session does on one of the person's environments changed, it has a new picture, or it is over.",
  }),
  screenBotChanged: defineEvent({
    type: "screen_bot_changed", owner: "L", roles: ["app", "remote"], schema: ScreenBotChangedEvent, transient: true,
    fixture: { type: "screen_bot_changed", ts: 1781270000000, bot: "alpha", now: { bot: "alpha", on: "app", app: "Notes", doing: "Write the packing list", picture: 3, pointer: { x: 0.4, y: 0.25 } } },
    doc: "What a bot does on this environment's screen changed, or it has a new picture.",
  }),
  screenEnded: defineEvent({
    /** A session ended without its viewer asking (the helper stopped, the capture failed, or the helper isn't there any
     *  more). Sent to the session's device only, and only to a phone (role `remote`): a viewer on another computer, which calls through `peer.call` and has no connection of its own here, learns the same from the video stream's own `ended` frame, which every viewer gets. */
    type: "screen_ended", owner: "L", roles: ["remote"], schema: ScreenEndedEvent,
    fixture: { type: "screen_ended", ts: 1781270000000, stream: "sc_k3x9a7mq2c4d", display: 1, reason: "failed", message: "the screen helper stopped" },
    doc: "A screen session ended on its own.",
  }),
} as const;

/** The area's methods: the three another device calls on this computer, the five about a bot or a session at work there, the three the app calls on its own engine to watch another computer, the two it calls for the grants, and the stream doors. */
export const SCREEN_METHODS = { ...SCREEN_LINK_METHODS, ...SCREEN_BOT_METHODS, ...SCREEN_WORK_METHODS, ...SCREEN_REMOTE_METHODS, ...SCREEN_PERMISSION_METHODS, ...STREAM_DOOR_METHODS } as const;
