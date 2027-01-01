// OpenSky's own rows in Settings (`opensky:<name>`), beside the rows of the apps it asked about. They are no app: each wears OpenSky's logo, and
// so does a card that offers the browser extension, on every device (`settings.icon` answers it from the plugin's own folder).
import { APP_ACCESS_ID_PREFIX } from "@waifucave/moss-protocol";

export const OPENSKY_ROWS = {
  /** The switch that connects the person's browser; the cards that offer it name this row. */
  connect: `${APP_ACCESS_ID_PREFIX}connect`,
  /** The extension itself, and whether it is connected. */
  extension: `${APP_ACCESS_ID_PREFIX}connect.state`,
  /** Seeing apps while the Mac is locked. */
  locked: `${APP_ACCESS_ID_PREFIX}locked`,
  /** Who may unlock the Mac without a card. */
  unlockWho: `${APP_ACCESS_ID_PREFIX}unlock.who`,
  /** Which bots may answer macOS's questions on the Mac without a card. */
  questionWho: `${APP_ACCESS_ID_PREFIX}question.who`,
  /** The password it unlocks the Mac with. */
  unlock: `${APP_ACCESS_ID_PREFIX}unlock`,
} as const;

export const isOpenskyRow = (row: string): boolean => (Object.values(OPENSKY_ROWS) as string[]).includes(row);
