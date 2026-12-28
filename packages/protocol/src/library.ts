// The library: what the person's bots, sessions and agents made and sent, what the person sent, and what they made in it (the engine's
// `sessions/library/`). Part of the sessions area.
import { z } from "zod";
import { NOT_A_SETTING } from "./chat-reach";
import { BotId, ComputerName, KeptFileId, Ok, SessionId, Timestamp } from "./common";
import { defineMethod } from "./rpc";
import { utf16 } from "./strings";

export const LIBRARY_KINDS = ["page", "document", "sheet", "slides", "picture", "video", "sound", "file"] as const;
export const LibraryKind = z.enum(LIBRARY_KINDS);
export type LibraryKind = z.infer<typeof LibraryKind>;
/** Whose files: from the bots' conversations and their routines' runs; from coding sessions, chats and agents, a bot's agents too; or the person's own: what
 *  they sent, and what they made here. */
export const LIBRARY_BY = ["bots", "sessions", "person"] as const;
export type LibraryBy = (typeof LIBRARY_BY)[number];
export const LIBRARY_LIST_MAX = 100;
/** The most of a file `library.read` answers; a text is cut there, any other file larger than it isn't shown. */
export const LIBRARY_READ_MAX = 12 * 1024 * 1024;
/** The most of one read for a viewer (`whole`): a document larger than it isn't shown. */
export const LIBRARY_VIEW_MAX = 64 * 1024 * 1024;
/** What one answer of `library.read` holds of it. */
export const LIBRARY_PIECE = 3 * 1024 * 1024;

/** What the person's environments ask each other about the files the library keeps (`link.library`): `offer` what lies here to the main
 *  one, `look` whether these are there, `read` a piece, `list` them all, how much is `waiting` to go to the main one, `again`: the
 *  main one is done fetching, so offer once more, and a picture's small `preview`. A new one is added at the end; an environment that doesn't know it says so. */
export const LIBRARY_LINK = "link.library";
export const LIBRARY_LINK_CALLS = ["offer", "look", "read", "list", "waiting", "again", "preview"] as const;
export type LibraryLinkCall = (typeof LIBRARY_LINK_CALLS)[number];

/** Whether a file of a message can be opened now: `ready`, and `on` which environment it lies; `away`, only on `on`, which is off; `deleted` from the library by the person;
 *  `none`, not kept (it was sent before the library kept any, or couldn't be taken): it is opened from its path, as ever. */
export const KEPT_FILE_STATES = ["ready", "away", "deleted", "none"] as const;
export const KeptFileState = z.object({ id: KeptFileId, state: z.enum(KEPT_FILE_STATES), on: ComputerName.optional(), name: utf16(255, 1).optional(), size: z.number().int().nonnegative().optional() });
export type KeptFileState = z.infer<typeof KeptFileState>;

/** One file's name for the calls below, as `library.list` gives it. */
const LibraryId = utf16(700, 1);
export const LibraryItem = z.object({
  id: LibraryId, name: utf16(255, 1), kind: LibraryKind, at: Timestamp, size: z.number().int().nonnegative().optional(),
  /** The coding session, chat or agent that made it; none for the person's own (`own`), nor for one of a bot's conversation (`bot`). And the environment it lies on. */
  session: SessionId.optional(), title: utf16(400, 1).optional(), computer: ComputerName,
  /** That session is a chat (`SessionView.chat`). */
  chat: z.literal(true).optional(),
  /** The bot it is of: of its conversation or a routine's run, where there is no `session`; or its agent's. */
  bot: z.object({ id: BotId, name: utf16(200, 1) }).optional(),
  /** The person made it here in the library, with no session. */
  own: z.object({
    /** Its folder as the page names it, from the home on. */
    folder: utf16(400, 1),
    /** Its tree path, for the editor that changes it: only of one that lies here. */
    path: utf16(2_000, 1).optional(),
  }).optional(),
  project: z.object({ id: utf16(256, 1), name: utf16(400) }).optional(),
  /** It lies on an environment that can't be reached now, and nowhere else. */
  off: z.literal(true).optional(),
  /** The library keeps it (`library.remove` deletes it): it stays when its session is deleted. The same file sent again in one conversation
   *  is one entry with each sending's id. `attached`: the person sent it; `bot`: it is of that bot's conversation. */
  kept: z.object({ files: z.array(KeptFileId).min(1).max(200), attached: z.literal(true).optional(), bot: utf16(200, 1).optional() }).optional(),
});
export type LibraryItem = z.infer<typeof LibraryItem>;

const only = { owner: "D", roles: ["app"], userOnly: true } as const;
export const LIBRARY_METHODS = {
  libraryList: defineMethod({
    name: "library.list", owner: "D", roles: ["app", "remote"], userOnly: true, capability: "conversation.*", chat: NOT_A_SETTING.session,
    params: z.object({
      /** Words of the name, or of the name of the bot whose conversation it is of, in any order. */
      query: utf16(200).optional(), kinds: z.array(LibraryKind).max(LIBRARY_KINDS.length).optional(),
      /** Only what sessions made, or only the person's own. */
      from: z.enum(["sessions", "own"]).optional(),
      /** Only whose. An older engine knows neither this nor `bot`, and answers with everybody's. */
      by: z.enum(LIBRARY_BY).optional(),
      /** Only this bot's: what it and its agents made, its routines' runs, and what the person sent it. */
      bot: BotId.optional(),
      /** Absent: newest first. */
      sort: z.enum(["newest", "oldest", "name"]).optional(),
      session: SessionId.optional(), project: utf16(256, 1).optional(), computer: ComputerName.optional(),
      limit: z.number().int().min(1).max(LIBRARY_LIST_MAX).optional(), cursor: utf16(800, 1).optional(),
    }),
    result: z.object({ items: z.array(LibraryItem).max(LIBRARY_LIST_MAX), more: z.boolean(), cursor: utf16(800, 1).optional(), asking: z.boolean() }),
    doc: "Every file of the person's, newest first unless `sort` says otherwise: what their bots, routines, coding sessions, chats and agents made or showed, on every environment, what the person sent, and what they made in the library itself, never their content. Answered from memory; `asking` while the list is still being brought up to date.",
  }),
  libraryPreview: defineMethod({
    name: "library.preview", owner: "D", roles: ["app", "remote"], userOnly: true, capability: "conversation.*", chat: NOT_A_SETTING.session,
    params: z.object({ id: LibraryId }),
    result: z.object({ picture: z.string().max(400_000).optional(), text: utf16(2_000).optional() }),
    doc: "A small preview of one file of the library: a small picture (longest side 480, base64 JPEG), or a text's first lines; one a message carries by `k.` and its id. Neither when there is none, or when the file can't be had now.",
  }),
  libraryRead: defineMethod({
    name: "library.read", owner: "D", roles: ["app", "remote"], userOnly: true, capability: "conversation.*", chat: NOT_A_SETTING.session,
    params: z.object({
      id: LibraryId, /** Of a picture, video or sound, or with `whole`: from this byte on. */ offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      /** The file's bytes whatever its kind, for a viewer that knows it. */
      whole: z.literal(true).optional(),
      /** With `whole`: at most so many bytes in one answer, for a phone, whose link carries less at once; a file is then read whatever its size. */
      piece: z.number().int().min(1).max(LIBRARY_PIECE).optional(),
    }),
    result: z.object({
      name: utf16(255, 1), size: z.number().int().nonnegative().optional(),
      text: z.string().optional(), dataBase64: z.string().optional(), mediaType: utf16(100, 1).optional(),
      /** Where the next piece begins, while there is one. */
      next: z.number().int().positive().optional(),
      /** Only the text's beginning. */
      cut: z.literal(true).optional(),
      /** Why it isn't shown, a sentence for the person. */
      why: utf16(500, 1).optional(),
    }),
    doc: "One file of the library to show beside the list: a text, or a picture, video or sound as bytes, a piece at a time. A file of another kind, or a larger one, comes without either; with `whole` it comes as bytes too.",
  }),
  libraryCreate: defineMethod({
    name: "library.create", owner: "D", roles: ["remote"], userOnly: true, chat: NOT_A_SETTING.session,
    params: z.strictObject({ name: utf16(255), extension: z.enum(["docx", "xlsx", "pptx", "whiteboard", "datapage", "svg", "figcraft"]) }),
    result: z.object({ id: LibraryId, name: utf16(255, 1) }),
    doc: "Make a new blank file in the person's library on this environment. Only the name and a supported format are accepted. Never replaces an existing file. Open the returned id with library.read.",
  }),
  libraryPlace: defineMethod({
    name: "library.place", ...only, chat: NOT_A_SETTING.session,
    params: z.object({ /** What the person calls it. */ name: utf16(255), extension: z.string().regex(/^[a-z0-9]{1,16}$/) }),
    result: z.object({ id: LibraryId, name: utf16(255, 1), path: utf16(2_000, 1), folder: utf16(400, 1) }),
    doc: "Where a new file the person made in the library is saved: its folder is made, and the name is one nothing there has yet. Nothing is written.",
  }),
  libraryOwn: defineMethod({
    name: "library.own", ...only, chat: NOT_A_SETTING.session,
    params: z.object({}),
    result: z.object({ folder: utf16(400, 1), root: utf16(2_000, 1).optional() }),
    doc: "The folder the person's own library files lie in on this environment: as the page names it, and as a session's folder once it is there.",
  }),
  libraryOpen: defineMethod({
    name: "library.open", ...only, chat: NOT_A_SETTING.session,
    params: z.object({ id: LibraryId, action: z.enum(["open", "reveal"]) }),
    result: z.object({ name: utf16(255, 1), exists: z.boolean().optional(), size: z.number().int().nonnegative().optional(), why: utf16(500, 1).optional() }),
    doc: "The person's own app opens one file of the library in its usual app, or shows it in its folder. A file of another environment is copied here at that press, by that environment's read rules.",
  }),
  libraryFiles: defineMethod({
    name: "library.files", owner: "D", roles: ["app", "remote"], userOnly: true, capability: "conversation.*", chat: NOT_A_SETTING.session,
    params: z.object({ ids: z.array(KeptFileId).min(1).max(40) }),
    result: z.object({ files: z.array(KeptFileState).max(40) }),
    doc: "Whether files of a conversation can be opened now, by the id their entries carry: asked when their cards are shown. The bytes are read with `session.replyFile`.",
  }),
  librarySpace: defineMethod({
    name: "library.space", owner: "D", roles: ["app", "remote"], userOnly: true, capability: "conversation.*", chat: NOT_A_SETTING.session,
    params: z.object({}),
    result: z.object({
      /** The main environment, where they lie, and the space they take there. */
      on: ComputerName, bytes: z.number().nonnegative(), files: z.number().int().nonnegative(),
      /** That environment can't be reached now: only what lies here is counted. */
      away: z.literal(true).optional(),
      /** What lies only on another environment and is still being copied to the main one, by environment. `noRoom`: that one has no
       *  room for all of them. `damaged`: so many can't be opened or copied any more, whichever environment they lie on. */
      waiting: z.array(z.object({ computer: ComputerName, files: z.number().int().nonnegative(), bytes: z.number().nonnegative(), noRoom: z.literal(true).optional(), damaged: z.number().int().positive().optional() })).max(64),
    }),
    doc: "How much space the library's kept files take, and what is still being copied to the main environment.",
  }),
  libraryRemove: defineMethod({
    name: "library.remove", owner: "D", roles: ["app", "remote"], userOnly: true, capability: "conversation.*", chat: NOT_A_SETTING.session,
    params: z.object({ files: z.array(KeptFileId).min(1).max(200) }),
    result: Ok,
    doc: "Deletes files the library keeps, on every environment: a message that carried one says it was deleted. The original, where it still lies, isn't touched. A paired phone's too.",
  }),
} as const;
