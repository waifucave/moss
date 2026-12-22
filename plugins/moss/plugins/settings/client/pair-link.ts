// The text of the pairing QR a phone's own Camera can open: an https link with the pairing code in its FRAGMENT, so the code
// reaches no web server (a browser never sends what follows the #). `https://moss.waifucave.com/pair/moss#<code>` opens the MOSS
// app on the phone, `.../pair/code#<code>` MOSS Code. Only the PICTURE drawn for a phone is wrapped: the engine's text
// (`PairingView.qr`, the raw `clover-pair:1:` code) is not changed and is what `device.pair.join` takes and what the page shows as
// text. The app's Settings page keeps a byte-identical copy (`apps/moss/src/window/settings/pair-link.ts`, a test holds them
// together), because a plugin's own build takes only its own files; neither is in the plugin SDK (a published contract).
// The phones read this link and also the bare code an older computer shows (apps/ios, apps/android: `PairingAddress`).

/** Which phone app a pairing is for: the code itself doesn't say (the phone says it in its hello). */
export type PairApp = "moss" | "code";

/** The two phone apps, as the pairing screens offer them. */
export const PAIR_APPS: readonly { app: PairApp; name: string }[] = [
  { app: "moss", name: "MOSS" },
  { app: "code", name: "MOSS Code" },
];

/** Where a pairing link points: the product's site, whose /.well-known/ files hand it to the right app. */
export const PAIR_LINK_BASE = "https://moss.waifucave.com/pair/";

/** What the engine's code starts with (its old spelling, on the wire). */
const CODE_PREFIX = "clover-pair:1:";

/** The text for the QR picture. Only a code the engine made as a QR (it starts with the prefix) becomes a link; anything else
 *  (a short link some other door gave) is drawn as it is. */
export function pairingQrText(app: PairApp, code: string): string {
  const text = code.trim();
  return text.startsWith(CODE_PREFIX) ? `${PAIR_LINK_BASE}${app}#${text}` : text;
}
