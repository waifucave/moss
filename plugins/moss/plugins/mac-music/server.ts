import { serve, type Part } from "../mac-connect/src/serve";

const id = { type: "string", description: "The playlist's id from find_playlists." };
const songs = { type: "array", items: { type: "string" }, description: "The songs' ids from find_music." };

export const PART: Part = {
  name: "music",
  instructions: "Apple's Music on this Mac: the songs and playlists in the person's own library. It can't look through or buy from Apple's catalogue.",
  tools: [
    { name: "find_music", call: "music.find", reads: true, others: true, description: "Finds songs in the library by title, artist or album.", input: { words: { type: "string" }, most: { type: "number" } }, required: ["words"] },
    { name: "find_playlists", call: "music.playlists", reads: true, others: true, description: "Lists the playlists, or finds them by name.", input: { words: { type: "string" }, most: { type: "number" } } },
    { name: "read_playlist", call: "music.playlist", reads: true, others: true, description: "The songs of one playlist.", input: { id, most: { type: "number" } }, required: ["id"] },
    { name: "now_playing", call: "music.now", reads: true, others: true, description: "What plays now, and how loud.", input: {} },
    { name: "play_music", call: "music.play", description: "Plays a song or a playlist; with neither, goes on with what was paused.", input: { id: { type: "string", description: "The song's id from find_music." }, playlist: id, shuffle: { type: "boolean" } } },
    { name: "control_music", call: "music.control", description: "Pauses, goes to the next or the previous song, or sets how loud Music plays.", input: { do: { type: "string", enum: ["pause", "next", "previous"] }, volume: { type: "number", description: "0 to 100" } } },
    { name: "make_playlist", call: "music.make", description: "Makes a new playlist, with songs of the library in it if you like.", input: { name: { type: "string" }, songs }, required: ["name"] },
    { name: "add_to_playlist", call: "music.fill", description: "Adds songs of the library to a playlist.", input: { id, songs }, required: ["id", "songs"] },
  ],
};
if (import.meta.main) serve(PART);
