import { iconComponent, MossBrandMark } from "@waifucave/moss-plugin-sdk/ui";

export const IconBots = iconComponent("chats", 16, "cl-sidebar-icon");
/** The chats' half of the switch. */
export const IconChat = iconComponent("chat", 20, "cl-sidebar-icon");
export const IconCode = iconComponent("code", 20, "cl-sidebar-icon");
export const IconPlus = iconComponent("plus", 17, "cl-sidebar-icon");
export const IconPlusSmall = iconComponent("plus", 16, "cl-sidebar-icon");
export const IconSearch = iconComponent("search", 18, "cl-sidebar-icon");
export const IconOutputs = iconComponent("library", 18, "cl-sidebar-icon");
export const IconPlugins = iconComponent("plugin", 18, "cl-sidebar-icon");
export const IconMore = iconComponent("more", 18, "cl-sidebar-icon");
export const IconMoreSmall = iconComponent("more", 16, "cl-sidebar-icon");
/** A folder on another environment. */
export const IconElsewhere = iconComponent("monitor", 16, "cl-sidebar-icon");
/** A session whose environment can't be reached. */
export const IconTalks = iconComponent("waveform", 16, "cl-sidebar-icon");
export const IconWaits = iconComponent("clock", 14, "cl-sidebar-icon");
export const IconOffline = iconComponent("cloud-off", 16, "cl-sidebar-icon");
export const IconChevronDown = iconComponent("chevron-down", 12, "cl-sidebar-icon");
export const IconAccountChevron = iconComponent("chevron-down", 10.5, "cl-sidebar-icon");
export const IconChevronRight = iconComponent("chevron-right", 12, "cl-sidebar-icon");
export const IconPullRequest = iconComponent("pull-request", 14, "cl-sidebar-icon");
export const IconBranch = iconComponent("branch", 14, "cl-sidebar-icon");
export const IconGear = iconComponent("gear", 18, "cl-sidebar-icon");
export const IconClose = iconComponent("close", 14, "cl-sidebar-icon");
/** A session in a window of its own (its row's mark). */
export const IconOwnWindow = iconComponent("window", 14, "cl-sidebar-icon");
export const IconShield = iconComponent("shield", 16, "cl-sidebar-icon");
export const IconPause = iconComponent("pause", 16, "cl-sidebar-icon");
export const IconLink = iconComponent("link", 16, "cl-sidebar-icon");
export const IconArrow = iconComponent("arrow-right", 16, "cl-sidebar-icon");
export const IconRelaunch = iconComponent("arrow-right", 15.5, "cl-sidebar-icon");
export const IconPlaceBack = iconComponent("chevron-left", 20, "cl-sidebar-icon");
export const IconPlaceForward = iconComponent("chevron-right", 20, "cl-sidebar-icon");
export const IconSidebar = iconComponent("sidebar", 19.5, "cl-sidebar-icon");
export const IconGlobe = iconComponent("browser", 18, "cl-sidebar-icon");
export const IconArchive = iconComponent("archive", 18, "cl-sidebar-icon");
export const IconChart = iconComponent("chart", 18, "cl-sidebar-icon");
export const IconLanguage = iconComponent("globe", 18, "cl-sidebar-icon");
export const IconDevices = iconComponent("devices", 18, "cl-sidebar-icon");
export const IconKey = iconComponent("key", 18, "cl-sidebar-icon");
export const IconPhone = iconComponent("phone", 18, "cl-sidebar-icon");
export const IconHelp = iconComponent("help", 18, "cl-sidebar-icon");
export const IconFeedback = iconComponent("chat", 18, "cl-sidebar-icon");
export const IconGrid = iconComponent("grid", 18, "cl-sidebar-icon");

export const MossMark = ({ size = 16 }: { size?: number }) => (
  <MossBrandMark className="cl-sidebar-icon cl-sidebar-mark" size={size} />
);
