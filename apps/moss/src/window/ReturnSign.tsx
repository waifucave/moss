import type { ReactNode } from "react";

/** The Return key's sign, on what Return does. */
export const ReturnSign = ({ size = 15 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 6v5a3 3 0 0 1-3 3H5M9 10l-4 4 4 4" /></svg>;

/** A key as it stands on a keyboard, in a filled button beside what it does: the sign or the word in a thin rounded rim. */
export const KeyCap = ({ children }: { children?: ReactNode }) => <kbd className="key-cap" aria-hidden="true">{children ?? <ReturnSign size={14} />}</kbd>;
