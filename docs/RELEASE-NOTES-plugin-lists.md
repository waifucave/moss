# A plugin's list that isn't complete
The next release's notes say, for people who write plugins:
- The handler of a setting's `choices` may add an entry `{ more: true }`. It says that the list isn't all there is: beside it people can type a value that isn't listed, in Settings, in MOSS's bot panel and on the phones, and `settings.set` takes it.
- Nothing changes for a plugin that doesn't add it: only what is on its list is taken.
- It can be sent to every MOSS. One from before this release leaves the entry out and shows the list alone. A field in `moss.json` would not have done: an older MOSS refuses a plugin whose manifest has a field it doesn't know.

`settings.choices` answers `more: true` beside `choices` then; a client that doesn't know it shows the list as before.

A handler can also return `{ reset: true }` alongside its choices. This offers the setting’s default, such as a voice provider’s own voice. The engine returns `reset: true` beside `choices`. Choosing it sends `null` to remove the override. All nonempty voice IDs, including `default`, keep their meaning. Older apps ignore the extra field and older engines ignore the marker. Without the marker the list works as before.
