// The plugin API's version and the file formats this SDK reads (spec §5.1 "Formats", §5.6).
//
// A plugin whose `engines.moss` range leaves out `PLUGIN_API_VERSION` is invalid, with the version it needs. A new
// core point is a minor version of the plugin API (§5.3); a breaking change is a major one, with one major version of
// deprecation notice (§14.2 item 22). Each format below is read in every version the app has shipped, and a newer one
// is refused with "needs a newer MOSS".

// What goes with the next major version, and why it is kept until then:
//   * the message kind `routine-result` (`MESSAGE_KINDS`, catalogs/spots.ts) and the notifier update of that kind with its `failed` (api/plugin-api.ts): since
//     2026-12-27 a routine's report is its bot's alone, so none is drawn or sent. A plugin that names either still loads.

/** The plugin API this SDK describes. */
// 1.1.0: a setting's `about`, `dependsOn`, `userOnly` and scope `bot-device`; an entry's `when.anySetting`; the spot `bot.head`; a point entry's
// `version`; `place`, a stdio server's `process` and `outside`, `host.outside.write`, the point `session.contacts` and the capability `sessions.names`. An older MOSS refuses a
// manifest with these fields.
export const PLUGIN_API_VERSION = "1.1.0";

/** The newest version of each file format this SDK reads. */
export const FORMATS = {
  manifest: 1,
  theme: 1,
  layout: 1,
  locale: 1,
  index: 1,
  revocations: 1,
} as const;
export type FormatName = keyof typeof FORMATS;

/** The catalogs' own version: it rises with the plugin API's minor version when a spot, point, token, hook event or
 *  capability is added. */
export const CATALOG_VERSION = 2;

/** The manifest's file name in a plugin folder (§5.1). */
export const MANIFEST_FILE = "moss.json";
