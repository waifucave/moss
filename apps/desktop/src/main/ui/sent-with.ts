// A person's message to a coding session with pictures and files: its first one (start-calls.ts) and any later one (`user.send`
// from a composer). Each goes to the engine a piece at a time and is placed where the session's agent runs (`session.stageImage`,
// `session.putFile`); then the words go, naming them.
import { randomUUID } from "node:crypto";
import { PUT_FILE_CHUNK_BYTES, PUT_FILE_MAX_BYTES, PUT_FILES_MAX } from "@waifucave/moss-protocol";
import { neutralised, obj } from "./tree-calls";

export type SentFile = { name: string; data: Uint8Array };
type Ask = (method: string, params: unknown) => Promise<unknown>;

/** The files a page sends along: at most `PUT_FILES_MAX`, each with its name and what it holds. */
export function sentFiles(v: unknown): SentFile[] | { error: string } {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > PUT_FILES_MAX) return { error: `Attach at most ${PUT_FILES_MAX} files.` };
  const out: SentFile[] = [];
  for (const x of v.map(obj)) {
    if (typeof x.name !== "string" || x.name === "" || x.name.length > 1024 || !(x.data instanceof Uint8Array)) return { error: "One of the files couldn't be read. Attach it again." };
    if (x.data.length === 0) return { error: `${neutralised(x.name, 80)} is empty.` };
    if (x.data.length > PUT_FILE_MAX_BYTES) return { error: `A file can be at most ${PUT_FILE_MAX_BYTES / 1024 / 1024} MB.` };
    out.push({ name: x.name, data: x.data });
  }
  return out;
}

/** Sends the words with what goes along. Nothing is said to the session unless all of it is there. */
export async function sendWith(ask: Ask, id: string, words: string, pictures: { mediaType: string; data: string }[], files: SentFile[], wait = false): Promise<{ seq?: number }> {
  const images: { n: number; path: unknown }[] = [];
  for (const [i, p] of pictures.entries()) images.push({ n: i + 1, path: obj(await ask("session.stageImage", { id, mediaType: p.mediaType, dataBase64: p.data })).path });
  const put: { n: number; path: unknown }[] = [];
  for (const [i, f] of files.entries()) {
    let upload: unknown;
    let path: unknown;
    for (let from = 0; from === 0 || from < f.data.length; from += PUT_FILE_CHUNK_BYTES) {
      const dataBase64 = Buffer.from(f.data.subarray(from, from + PUT_FILE_CHUNK_BYTES)).toString("base64");
      const got = obj(await ask("session.putFile", { id, ...(upload === undefined ? { name: f.name } : { upload }), dataBase64, last: from + PUT_FILE_CHUNK_BYTES >= f.data.length }));
      upload = got.upload;
      path = got.path;
    }
    put.push({ n: i + 1, path });
  }
  const marks = [...images.map((x) => `[Image #${x.n}]`), ...put.map((x) => `[File #${x.n}]`)].filter((m) => !words.includes(m)).join(" ");
  const sent = obj(await ask("session.send", { id, message: { text: [words, marks].filter((t) => t !== "").join(" "), clientMessageId: randomUUID(), ...(wait ? { wait: true } : {}), ...(images.length === 0 ? {} : { images }), ...(put.length === 0 ? {} : { files: put }) } }));
  return typeof sent.seq === "number" ? { seq: sent.seq } : {};
}
