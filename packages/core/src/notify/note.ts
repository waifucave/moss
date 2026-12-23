// What an agent may tell the person itself (`NotifyPerson`; `CoreNotices.say`): its limits, and how the phones stand for it.

/** The most characters of it that are shown: what a phone's notification holds (`phone-push.ts`). */
export const NOTE_MAX = 240;
/** The most one session sends in an hour. */
export const NOTES_PER_HOUR = 3;

/** Whether an update would reach a phone now: `front`, the person has the app before them on some device; `off`, a switch of
 *  theirs is; `none`, no phone of that app takes notifications; `ready` otherwise. */
export type PhoneStanding = "ready" | "front" | "off" | "none";
