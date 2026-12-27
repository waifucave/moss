import { windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };

const t = windowWords(en.strings);

export const S = {
  get tabs() { return t("moss.browser-view.tabs"); },
  get newTab() { return t("moss.browser-view.newTab"); },
  close: (title: string) => t("moss.browser-view.close", { title }),
  get back() { return t("moss.browser-view.back"); },
  get forward() { return t("moss.browser-view.forward"); },
  get reload() { return t("moss.browser-view.reload"); },
  get address() { return t("moss.browser-view.address"); },
  get annotate() { return t("moss.browser-view.annotate"); },
  tools: { get pointer() { return t("moss.browser-view.tools.pointer"); }, get pen() { return t("moss.browser-view.tools.pen"); }, get box() { return t("moss.browser-view.tools.box"); }, get text() { return t("moss.browser-view.tools.text"); } } as const,
  device: {
    get label() { return t("moss.browser-view.device.label"); },
    get fit() { return t("moss.browser-view.device.fit"); },
    get phone() { return t("moss.browser-view.device.phone"); },
    get tablet() { return t("moss.browser-view.device.tablet"); },
    get rotate() { return t("moss.browser-view.device.rotate"); },
    size: (width: number, height: number) => t("moss.browser-view.device.size", { width, height }),
    get sizeHint() { return t("moss.browser-view.device.sizeHint"); },
  },
  /** Pointing at a part of the page: what is chosen goes into the message box. */
  point: {
    get label() { return t("moss.browser-view.point.label"); },
    get stop() { return t("moss.browser-view.point.stop"); },
    /** While the person chooses: the line under the bar, and the picture's own name. */
    get choose() { return t("moss.browser-view.point.choose"); },
    get area() { return t("moss.browser-view.point.area"); },
    kinds: {
      get link() { return t("moss.browser-view.point.kinds.link"); }, get button() { return t("moss.browser-view.point.kinds.button"); }, get field() { return t("moss.browser-view.point.kinds.field"); }, get menu() { return t("moss.browser-view.point.kinds.menu"); }, get picture() { return t("moss.browser-view.point.kinds.picture"); }, get video() { return t("moss.browser-view.point.kinds.video"); }, get heading() { return t("moss.browser-view.point.kinds.heading"); }, get text() { return t("moss.browser-view.point.kinds.text"); }, get label() { return t("moss.browser-view.point.kinds.label"); }, get item() { return t("moss.browser-view.point.kinds.item"); }, get list() { return t("moss.browser-view.point.kinds.list"); }, get table() { return t("moss.browser-view.point.kinds.table"); }, get row() { return t("moss.browser-view.point.kinds.row"); }, get cell() { return t("moss.browser-view.point.kinds.cell"); },
      get navigation() { return t("moss.browser-view.point.kinds.navigation"); }, get form() { return t("moss.browser-view.point.kinds.form"); }, get header() { return t("moss.browser-view.point.kinds.header"); }, get footer() { return t("moss.browser-view.point.kinds.footer"); }, get section() { return t("moss.browser-view.point.kinds.section"); }, get tab() { return t("moss.browser-view.point.kinds.tab"); }, get dialog() { return t("moss.browser-view.point.kinds.dialog"); }, get checkbox() { return t("moss.browser-view.point.kinds.checkbox"); }, get switch() { return t("moss.browser-view.point.kinds.switch"); }, get part() { return t("moss.browser-view.point.kinds.part"); },
    },
    /** The file with the page's words, beside the picture. */
    get file() { return t("moss.browser-view.point.file"); },
  },
  get stopAnnotating() { return t("moss.browser-view.stopAnnotating"); },
  view: (title: string) => t("moss.browser-view.view", { title }),
  get placeholderTitle() { return t("moss.browser-view.placeholderTitle"); },
  get placeholderText() { return t("moss.browser-view.placeholderText"); },
  /** A tab with no page yet (not loading): where to type, and the words under the frame say so (no page is coming until one is asked for). */
  get addressHint() { return t("moss.browser-view.addressHint"); },
  emptyTabTitle: (who: "agent" | "bot" | "none") => (who === "agent" ? t("moss.browser-view.emptyTabTitleYes") : (who === "bot" ? t("moss.browser-view.emptyTabTitleNoYes") : t("moss.browser-view.emptyTabTitleNoNo"))),
  emptyTabText: (who: "agent" | "bot" | "none") => (who === "none" ? t("moss.browser-view.emptyTabTextYes") : t("moss.browser-view.emptyTabTextNo", { who: t(who === "agent" ? "moss.browser-view.agent" : "moss.browser-view.bot") })),
  /** The way to the app a session works on, under the words of an empty page. */
  servers: {
    get question() { return t("moss.browser-view.servers.question"); },
    get detect() { return t("moss.browser-view.servers.detect"); },
    get again() { return t("moss.browser-view.servers.again"); },
    get looking() { return t("moss.browser-view.servers.looking"); },
    get none() { return t("moss.browser-view.servers.none"); },
    get failed() { return t("moss.browser-view.servers.failed"); },
    get list() { return t("moss.browser-view.servers.list"); },
    elsewhere: (title: string, environment: string) => t("moss.browser-view.servers.elsewhere", { title, environment }),
    get inside() { return t("moss.browser-view.servers.inside"); },
  },
  /** A page that runs in another environment's browser and is shown here as its live picture. */
  runsOn: (environment: string) => t("moss.browser-view.runsOn", { environment }),
  runsOnHeld: (environment: string) => t("moss.browser-view.runsOnHeld", { environment }),
  /** The page's own menu, after the address. */
  get more() { return t("moss.browser-view.more"); },
  get copyAddress() { return t("moss.browser-view.copyAddress"); },
  /** Off, on a page of another environment: what is marked there goes to that environment's clipboard, not the person's. */
  noCopy: (environment: string) => t("moss.browser-view.noCopy", { environment }),
  get openOutside() { return t("moss.browser-view.openOutside"); },
  get reloadAll() { return t("moss.browser-view.reloadAll"); },
  get notCopied() { return t("moss.browser-view.notCopied"); },
  get notOpened() { return t("moss.browser-view.notOpened"); },
  /** A page that didn't load: this line, the reason (`whyFailed`), and the button that asks for it again. */
  get failedTitle() { return t("moss.browser-view.failedTitle"); },
  get tryAgain() { return t("moss.browser-view.tryAgain"); },
  get tryingAgain() { return t("moss.browser-view.tryingAgain"); },
  why: {
    get name() { return t("moss.browser-view.why.name"); },
    get offline() { return t("moss.browser-view.why.offline"); },
    get refused() { return t("moss.browser-view.why.refused"); },
    get slow() { return t("moss.browser-view.why.slow"); },
    get unreachable() { return t("moss.browser-view.why.unreachable"); },
    get ended() { return t("moss.browser-view.why.ended"); },
    get changed() { return t("moss.browser-view.why.changed"); },
    get blocked() { return t("moss.browser-view.why.blocked"); },
    get proxy() { return t("moss.browser-view.why.proxy"); },
    get certificate() { return t("moss.browser-view.why.certificate"); },
    get secure() { return t("moss.browser-view.why.secure"); },
    get redirects() { return t("moss.browser-view.why.redirects"); },
    get other() { return t("moss.browser-view.why.other"); },
  },
  /** A tab the user holds in the view: the bot's commands on it wait. */
  get held() { return t("moss.browser-view.held"); },
  /** The explicit release of a held tab: the bot is told in its conversation and goes on. */
  get giveBack() { return t("moss.browser-view.giveBack"); },
  get giveBackHint() { return t("moss.browser-view.giveBackHint"); },
  get noTab() { return t("moss.browser-view.noTab"); },
  /** The live view went to another panel the person used since (R8). */
  get paused() { return t("moss.browser-view.paused"); },
  get resume() { return t("moss.browser-view.resume"); },
  /** What went wrong, in a sentence a person can use; the browser's own reason follows when it gave one. */
  failed: {
    get tabs() { return t("moss.browser-view.failed.tabs"); },
    get open() { return t("moss.browser-view.failed.open"); },
    get close() { return t("moss.browser-view.failed.close"); },
    get navigate() { return t("moss.browser-view.failed.navigate"); },
    get history() { return t("moss.browser-view.failed.history"); },
    get reload() { return t("moss.browser-view.failed.reload"); },
    get show() { return t("moss.browser-view.failed.show"); },
    get giveBack() { return t("moss.browser-view.failed.giveBack"); },
    get device() { return t("moss.browser-view.failed.device"); },
    get point() { return t("moss.browser-view.failed.point"); },
    get pointed() { return t("moss.browser-view.failed.pointed"); },
  },
  /** The browser view's plugin has no browser to drive (the plugin API has no `browser`). */
  get unavailable() { return t("moss.browser-view.unavailable"); },
};
