import { createContext } from "react";

// A language change repaints the cached controls and date labels without
// replacing a message, reloading its connector page or closing its details.
export const TranscriptLanguage = createContext("en");
