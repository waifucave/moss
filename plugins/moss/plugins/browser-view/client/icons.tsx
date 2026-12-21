// Decorative. The control or text beside each icon carries the label.
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import { ArrowLeft, ArrowRight, CircleAlert, Hand, LoaderCircle, MousePointer2, Pause, Pencil, Plus, RotateCcwSquare, RotateCw, Smartphone, Square, Type, X } from "lucide-react";

const bar = { size: 18, strokeWidth: 1.75 } as const;
const row = { size: 16, strokeWidth: 2 } as const;
const common = { className: "cl-browser-icon", "aria-hidden": true, focusable: false } as const;

// Bars: the toolbar, the new-tab button and the annotate strip.
export const IconBack = () => <ArrowLeft {...bar} {...common} />;
export const IconForward = () => <ArrowRight {...bar} {...common} />;
export const IconReload = () => <RotateCw {...bar} {...common} />;
export const IconPlus = () => <Plus {...bar} {...common} />;
export const IconPointer = () => <MousePointer2 {...bar} {...common} />;
export const IconPen = () => <Pencil {...bar} {...common} />;
export const IconBox = () => <Square {...bar} {...common} />;
export const IconText = () => <Type {...bar} {...common} />;
export const IconDevice = () => <Smartphone {...bar} {...common} />;
export const IconRotate = () => <RotateCcwSquare {...bar} {...common} />;
export const IconStop = () => <X {...bar} {...common} />;

// Rows: a tab, and a line of text.
export const IconGlobe = iconComponent("browser", 16, common.className);
export const IconClose = () => <X size={14} strokeWidth={2} {...common} />;
export const IconAlert = () => <CircleAlert {...row} {...common} />;
export const IconPause = () => <Pause {...row} {...common} />;
export const IconHeld = () => <Hand size={14} strokeWidth={2} {...common} />;
/** A tab's globe while its page loads; the stylesheet turns it. */
export const IconLoading = () => <LoaderCircle {...row} {...common} data-spin="" />;
