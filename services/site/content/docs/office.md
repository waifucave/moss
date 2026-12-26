---
title: Documents, Sheets and Slides
description: The Office panels open and edit Word, Excel and PowerPoint files beside a session. This page says how saving works, what Save as is for, and what each editor does not keep.
---

> **Not released yet.** This page describes MOSS Code as it is being built for the first release.

MOSS Code has three Office panels beside a session: **Documents** for `.docx`, **Sheets** for `.xlsx` and **Slides** for `.pptx`. Each runs a real editor in the panel. The editors are MOSS's own builds of WordCraft, GridCraft and DeckCraft, made by the ArtCraft team (MIT or Apache-2.0), with MOSS's changes and look. MOSS's source tree carries their licence and notice texts.

All three come with MOSS, so nothing is downloaded when you first open one. The editor starts with the panel.

Open two files in the same editor to switch between them in separate tabs. Each tab takes its file’s name.

For diagrams or a table with figures and a chart, choose [Whiteboard or Data page](/docs/panels/#whiteboard-and-data-page) under **Make something new** in the Library.

## Opening and saving

Open a file from the Files panel's preview (**Open in Sheets**, for example), with **Open…** in the panel, or by asking a bot, which can open and edit the same document through the panel. A file opened with **Open…** is read-only: its Save goes to Save as.

**Save** writes the document's own file, in its own format. A new document, a file opened with Open…, and a file in a format the editor only reads (`.doc`, `.xls`, `.ppt`) have no file of their own to write: Save sends you to **Save as…**, which asks where and writes a new file.

## When Save refuses

The editors read a document into their own model and write it back out. What their model has no place for is missing from the file they write. Right after a file opens, MOSS asks the editor for a copy of the document with nothing changed, without writing it, and compares what the file held with what the editor kept. If the editor lacks something the file had, the document is marked, and the panel and a bot's `OfficeOpen` say so, naming what it is. From then on Save does not write over that file. The original stays exactly as it was, and the panel says:

> This document has content the editor can't keep: use Save as

with a **Save as…** button and, under it, what is missing, for example *pictures (2), comments*.

What is compared is the content of the file: pictures, audio and video, embedded objects, charts, diagrams, 3D models, ink, comments of every kind, custom XML, slicers and timelines, pivot tables, query tables, connections, external links, the data model, rich data, form controls, macros, notes, footnotes and endnotes. Pictures and other binary parts are compared by their bytes, so a picture the editor renames is still kept. The comparison also covers two things the parts cannot show, which are said when the file opens:

- **A Strict Open XML `.xlsx`.** GridCraft keeps nothing of a Strict file, so Sheets refuses to save one in place. A Strict `.docx` or `.pptx` only gets a note: the editor saves it back as ordinary Open XML.
- **Equations in a `.pptx`.** DeckCraft does not keep them, so Slides refuses to save such a deck in place.

A bot that asks for a save gets the same line and the missing kinds, and the word that the file is unchanged. It can save a copy to a path of its own, or tell you.

Only what the editor failed to take in is refused. If you delete a picture or a comment yourself, Save writes the file as you made it.

When MOSS can't check what the editor kept, it says so when the file opens:

> MOSS couldn't check what the editor kept, so a save that removes anything is refused here: use Save as.

That happens when the editor can't give a copy of the document before you change it, when you change the document before the check finishes, or when the check doesn't finish in time. Each Save is then compared with the original file, so a deletion of your own is refused too, and the refusal names what the save would remove:

> This save would remove content the original has (pictures): if you removed it on purpose, use Save as

Save as writes it, and leaves the original as it was. A Save that can't be compared with the original at all, because the file can't be read well enough (a file that isn't an Open XML package, a package too large to check, or a Save whose package can't be read) is not written, and says *MOSS couldn't check this save against the original, so it wasn't written: use Save as*. A file with some parts MOSS can't read (too large, or locked) opens with a note naming how many; a save is not checked for what those parts hold, and nothing is refused for that alone.

A Save that comes while the check is still running waits for it, with the line *Checking what the editor kept…*. After MOSS restarts, or when more than 64 documents have been opened, a save is compared with the file as it is on disk.

## Save as

**Save as…** writes the document to a file you pick, in a format the editor writes, and leaves the original untouched. The document's Save then writes to the new file. Use it whenever Save refuses, or when you want to keep the original beside your edit.

A file the editor makes on its own, such as an export or its own Save As, is held until you press Save as… and never replaces the open file.

## What each editor does not keep

These lists come from the editors' own documentation, for the versions MOSS pins (WordCraft 0.21.0, GridCraft 0.20.0, DeckCraft 0.20.0). They are what to expect, not a promise that nothing else is lost: the comparison above is what stands between a lossy save and your file.

**Documents (WordCraft, `.docx`)**

- 3D models are dropped on read.
- The 3-D effects of WordArt are dropped.
- Sub-documents are not kept.
- Text fitted to a width (`w:fitText`) is not kept.
- Legacy form fields may not be kept in full: the editor's own notes disagree on how much.
- A linked file inserted as an `altChunk` becomes ordinary paragraphs.
- A Strict Open XML file is written back as ordinary (Transitional) Open XML.
- Charts made in Word are shown read-only and saved back as they were read.
- Older VML drawings (`w:pict`) are kept on a best-effort basis.

Pictures, inline and anchored, are read and written.

**Sheets (GridCraft, `.xlsx`)**

- Slicers and slicer caches, timelines, and query tables attached to tables are not kept.
- Some entries in sheet and workbook extension lists that the editor does not model are not kept.
- Chart details of charts edited in the editor and of newer chart types are not kept.
- A Strict Open XML file keeps nothing.
- Rich-value data types are dropped.
- Python cells are not kept.
- Icon sets, colour scales and some data bars are skipped, with a warning.
- A password to open a file is not written back.

**Slides (DeckCraft, `.pptx`)**

- Equations are not kept.
- The SVG of an SVG picture is not written, only its PNG fallback.
- SmartArt kept as XML loses its drawing and data parts.
- A rebuilt chart drops its workbook and its secondary axis.
- A macro-enabled file with VBA (`.pptm`, `.potm`, `.ppsm`) can't be opened, and neither can an encrypted file.
