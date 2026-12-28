import { serve, type Part } from "../mac-connect/src/serve";

const id = { type: "string", description: "The note's id from find_notes." };

export const PART: Part = {
  name: "notes",
  instructions: "The notes in Apple's Notes on this Mac. Locked notes stay locked.",
  tools: [
    { name: "find_notes", call: "notes.find", reads: true, others: true, description: "Finds notes by words in them, or lists the notes.", input: { words: { type: "string" }, folder: { type: "string" }, most: { type: "number" } } },
    { name: "read_note", call: "notes.read", reads: true, others: true, description: "One note's text.", input: { id }, required: ["id"] },
    { name: "add_note", call: "notes.add", description: "Create a note. With no title, the first line of text becomes the title.", input: { title: { type: "string" }, text: { type: "string" }, folder: { type: "string" } } },
    { name: "add_to_note", call: "notes.append", description: "Adds text at the end of a note.", input: { id, text: { type: "string" } }, required: ["id", "text"] },
  ],
};
if (import.meta.main) serve(PART);
