// Every string the browser view shows, for the move to `moss.` keys (plan, F-M3).
export const S = {
  tabs: "Browser tabs",
  newTab: "New tab",
  close: (title: string) => `Close ${title}`,
  back: "Back",
  forward: "Forward",
  reload: "Reload",
  address: "Address",
  annotate: "Mark up the page",
  tools: { pointer: "Point at something", pen: "Draw", box: "Draw a box", text: "Write a note" } as const,
  device: {
    label: "Device",
    fit: "Fit",
    phone: "Phone",
    tablet: "Tablet",
    rotate: "Rotate",
    size: (width: number, height: number) => `${width} × ${height}`,
    sizeHint: "The page's size in CSS pixels",
  },
  /** Pointing at a part of the page: what is chosen goes into the message box. */
  point: {
    label: "Point at a part of the page",
    stop: "Stop pointing",
    /** While the person chooses: the line under the bar, and the picture's own name. */
    choose: "Choose a part of the page, or drag over an area. It goes into your message.",
    area: "Marked area",
    kinds: {
      link: "Link", button: "Button", field: "Field", menu: "Menu", picture: "Picture", video: "Video", heading: "Heading", text: "Text", label: "Label", item: "Item", list: "List", table: "Table", row: "Row", cell: "Cell",
      navigation: "Navigation", form: "Form", header: "Header", footer: "Footer", section: "Section", tab: "Tab", dialog: "Dialog", checkbox: "Checkbox", switch: "Switch", part: "Part",
    },
    /** The file with the page's words, beside the picture. */
    file: "What the page says.txt",
  },
  stopAnnotating: "Stop marking up",
  view: (title: string) => `Page: ${title}`,
  placeholderTitle: "The live page shows here",
  placeholderText: "The page opens here as soon as the browser has it.",
  /** A tab with no page yet (not loading): where to type, and the words under the frame say so (no page is coming until one is asked for). */
  addressHint: "Type an address",
  emptyTabTitle: (who: "agent" | "bot" | "none") => (who === "agent" ? "Browse with your agent" : who === "bot" ? "Browse with your bot" : "Open a page"),
  emptyTabText: (who: "agent" | "bot" | "none") => (who === "none" ? "Type an address to open a site." : `Type an address, or ask the ${who} to open a site.`),
  /** The way to the app a session works on, under the words of an empty page. */
  servers: {
    question: "Preview your app instead?",
    detect: "Detect dev server",
    again: "Look again",
    looking: "Looking for servers…",
    none: "No dev server is running for this session.",
    failed: "The servers couldn't be looked for.",
    list: "Dev servers",
    elsewhere: (title: string, environment: string) => `${title}, runs on ${environment}`,
    inside: "Only this session's own commands can reach it",
  },
  /** A page that runs in another environment's browser and is shown here as its live picture. */
  runsOn: (environment: string) => `This page runs on ${environment}. Press in it to take over.`,
  runsOnHeld: (environment: string) => `This page runs on ${environment}. You have it now; your agent waits until you give it back.`,
  /** The page's own menu, after the address. */
  more: "More",
  copyAddress: "Copy address",
  /** Off, on a page of another environment: what is marked there goes to that environment's clipboard, not the person's. */
  noCopy: (environment: string) => `Copy: not possible from a page on ${environment}`,
  openOutside: "Open in your browser",
  reloadAll: "Reload without the cache",
  notCopied: "The address wasn't copied. Choose it in the menu again.",
  notOpened: "The page wasn't opened in your browser. Choose it in the menu again.",
  /** A page that didn't load: this line, the reason (`whyFailed`), and the button that asks for it again. */
  failedTitle: "This page didn't load",
  tryAgain: "Try again",
  tryingAgain: "Trying again…",
  why: {
    name: "There is no site with this name.",
    offline: "This environment isn't connected to the internet.",
    refused: "Nothing answers at this address.",
    slow: "The site took too long to answer.",
    unreachable: "This address can't be reached from here.",
    ended: "The site ended the connection.",
    changed: "The network changed while the page was loading.",
    blocked: "Pages at this address aren't allowed in this tab.",
    proxy: "The proxy in Settings couldn't be reached, or it refused.",
    certificate: "The site couldn't prove who it is, so the page was not opened.",
    secure: "A secure connection to the site couldn't be made.",
    redirects: "The site keeps sending the page in a circle.",
    other: "The browser couldn't open it.",
  },
  /** A tab the user holds in the view: the bot's commands on it wait. */
  held: "You are using this tab. The bot can see this page, and is paused from clicking and typing in it until you let go.",
  /** The explicit release of a held tab: the bot is told in its conversation and goes on. */
  giveBack: "Give back",
  giveBackHint: "Give the tab back to the bot; it is told and goes on",
  noTab: "No tab open",
  /** The live view went to another panel the person used since (R8). */
  paused: "Paused: the live page is in another panel. Click the picture to bring it here.",
  resume: "Show the live page here",
  /** What went wrong, in a sentence a person can use; the browser's own reason follows when it gave one. */
  failed: {
    tabs: "Couldn't load the tabs.",
    open: "Couldn't open a new tab.",
    close: "Couldn't close that tab.",
    navigate: "Couldn't open that address.",
    history: "Couldn't change the page.",
    reload: "Couldn't reload the page.",
    show: "Couldn't show the page here.",
    giveBack: "Couldn't give the tab back.",
    device: "Couldn't set the device preview.",
    point: "This page can't be pointed at now.",
    pointed: "It didn't get into your message. Open the session's conversation and choose it again.",
  },
  /** The browser view's plugin has no browser to drive (the plugin API has no `browser`). */
  unavailable: "The browser isn't available here.",
};
