# Release notes

`scripts/release/publish.ts` reads `releases/moss-notes/<version>.md` (the version of `apps/desktop/package.json`) as the owner's part of a
release's notes: copy `TEMPLATE.md` to that name and fill it in. The release page is the name line, this file, then the "Source of bundled
programs" section, which the script writes itself. `--create-draft` stops when the file is missing or empty; `--dry-run` prints the notes it
would use, or a plain line when there is no file.
