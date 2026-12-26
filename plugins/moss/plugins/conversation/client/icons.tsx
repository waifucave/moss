import { iconComponent, MossBrandMark, MossIcon } from "@waifucave/moss-plugin-sdk/ui";

export const IconCheck = iconComponent("check", 16, "cl-conv-icon");
export const IconCross = iconComponent("close", 16, "cl-conv-icon");
export const IconLarger = iconComponent("expand", 16, "cl-conv-icon");
export const IconDash = iconComponent("minus", 16, "cl-conv-icon");
export const IconDots = iconComponent("more", 16, "cl-conv-icon");
export const IconPause = iconComponent("pause", 16, "cl-conv-icon");
export const IconChevronLeft = iconComponent("chevron-left", 14, "cl-conv-icon");
export const IconArrowUp = iconComponent("arrow-up", 16, "cl-conv-icon");
export const IconChevron = iconComponent("chevron-right", 14, "cl-conv-icon");
export const IconChevronDown = iconComponent("chevron-down", 14, "cl-conv-icon");
export const IconCopy = iconComponent("copy", 16, "cl-conv-icon");
export const IconShield = iconComponent("shield", 16, "cl-conv-icon");
export const IconQuestion = iconComponent("help", 16, "cl-conv-icon");
export const IconClock = iconComponent("clock", 16, "cl-conv-icon");
export const IconAgent = iconComponent("agent", 16, "cl-conv-icon");
export const IconTerminal = iconComponent("terminal", 16, "cl-conv-icon");
export const IconPlay = iconComponent("play", 16, "cl-conv-icon");
export const IconInfo = iconComponent("info", 16, "cl-conv-icon");
export const IconWarning = iconComponent("warning", 16, "cl-conv-icon");
export const IconError = iconComponent("alert", 16, "cl-conv-icon");
export const IconPlug = iconComponent("plug", 16, "cl-conv-icon");
export const IconFile = iconComponent("file", 16, "cl-conv-icon");
export const IconSparkles = iconComponent("spark", 16, "cl-conv-icon");
export const IconDownload = iconComponent("download", 16, "cl-conv-icon");
export const IconImage = iconComponent("image", 16, "cl-conv-icon");
export const IconArrowDown = iconComponent("arrow-down", 16, "cl-conv-icon");
export const IconAgain = iconComponent("refresh", 16, "cl-conv-icon");
export const IconEdit = iconComponent("pencil", 16, "cl-conv-icon");
export const IconBranch = iconComponent("branch", 16, "cl-conv-icon");
export const IconPin = ({ selected }: { selected: boolean }) => <MossIcon name="pin" size={16} className="cl-conv-icon" selected={selected} />;
export const IconSideChat = iconComponent("chats", 16, "cl-conv-icon");
export const IconSendOn = iconComponent("reply", 16, "cl-conv-icon");
export const IconMessage = iconComponent("chat", 16, "cl-conv-icon");

export const IconMoss = ({ size = 16 }: { size?: number } = {}) => (
  <MossBrandMark className="cl-conv-icon cl-conv-mark" size={size} />
);
