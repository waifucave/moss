# Pictures and files in a message

*Read this before you touch how a picture or a file gets into a message, or how a reply gives one back.*

A JPEG that says in its tag that it lies turned (a phone's photo held upright) is turned as it is staged and as a delegated task takes it (`agent/upright.ts`): a model reads no tag, and the runtime's resize keeps the pixels as they lie. A file a model opens by its path is the runtime's to turn, and it does not yet.

A message keeps a placeholder such as `[Image #1]` or `[File #1]` and a list of the corresponding files. MOSS’s own coding agent and its in-process agent also take pictures directly. The phone uses the same checked message after staging. An agent without image support can ask Read to open the file.

In a delegated task, an accepted Sessions proposal or a coding routine, put `[Image #1: /full/path/to/photo.png]` on a line of its own to include a picture in the working folder. MOSS uses the agent’s read rules and the existing message limits. The path remains in the task if the image cannot be included.

## What a person sends (MOSS's own protocol)

| From | How | Where it lies until it is read |
|---|---|---|
| A desktop app, a picture | `session.stageImage`, then `session.send` names the path | A folder of the session's own, on the environment that holds it |
| A desktop app, a file for a coding session on another environment | `session.putFile`, in pieces | A folder of the session's own beside MOSS's home |
| A phone | `session.stagePicture` and `session.stageFile`, in chunks | For a bot, `scratch/<bot>/attachments/`; for a coding session, `~/.moss-received/<session>/` |

- A client may name only what it staged itself, for that same session (`bots/staged-images.ts`, `bots/staged-files.ts`).
- The bytes decide what a picture is, never its name. A program, or anything that starts by being opened, is refused.
- `session.composerOffers` tells a phone the limits; it must keep to those, not to numbers of its own. How many pictures a message carries it doesn't say: an iPhone keeps to the Mac's number (`StagingLimits.maxPicturesPerMessage`, `USER_SEND_PICTURES_MAX`).
- Unnamed uploads are removed after a while. The times and limits are in [phone-doors.md](../phone-doors.md).
- What was sent is kept in the person's library on the main environment, so it opens anywhere later (`sessions/kept-files`).

## What a reply gives back

An agent shows a file with its `send_file` tool (`sessions/send-file-tool.ts`). A bot has no such tool: it names the file in its message (`bots/basic-replies.ts`, `sessions/reply-files.ts`). Every open or preview goes through the engine, which checks that the reply really listed that file and that the person's read rules allow it (`sessions/reply-file-door.ts`). Previews are shrunk copies (`sessions/picture-previews.ts`).

## The older protocol

The CLI's terminal interface uses `session.stageImage` and `session.send` of `packages/protocol/src/methods.ts`, checked by `agent/stage-image.ts`:

- A **file** the person names is given by its original absolute path and never copied. **Data** from the clipboard is written unchanged into the session's temporary folder.
- `modelTextOf` (`sessions/model-text.ts`) is the only place that puts paths into the text a model reads. Everything else shows the placeholders.
- Before anything is resumed or stored, `checkedImageRefs` and `checkedFileRefs` (`ipc/server.ts`) check each entry: only a local client; the model takes pictures; each number once and in the text; at most 20 in all; an absolute path to a regular file outside what Read is denied; the first bytes are a picture. A refusal never repeats the path.
- Only a session's own real folder is written: made without following a link, checked again before the bytes go in.
- Copies in a Dispatch session go after 14 days unless a recent message still names them. A coding session's are kept.
- A remote client gets a file's name, never its path (`phoneViewOf` in `sessions/history.ts`).

A model that takes no pictures is refused before the message is stored (`assertModelAcceptsImages`), with a sentence that says so.
