// The requests that aren't a turn: MOSS's own small jobs on a light model, each known by the instruction the engine gives it. They offer no
// tools and carry no notes for a session, so a row that judges what a turn was offered passes them over, and only them.
import { DREAM_INSTRUCTION } from "../../packages/core/src/agent/dreamer";
import { EXTERNAL_REVIEW_INSTRUCTION, FS_REVIEW_INSTRUCTION, REVIEW_INSTRUCTION, UNSANDBOXED_REVIEW_INSTRUCTION } from "../../packages/core/src/agent/reviewer";
import { TITLE_INSTRUCTION } from "../../packages/core/src/agent/titles";
import { SUGGEST_INSTRUCTION } from "../../packages/core/src/projects/suggest";
import { CLEANER_INSTRUCTION } from "../../packages/core/src/sessions/cleaner";
import { NEXT_MESSAGES_INSTRUCTION } from "../../packages/core/src/sessions/next-messages";

const JOBS: readonly (readonly [string, string])[] = [
  ["title", TITLE_INSTRUCTION], ["next messages", NEXT_MESSAGES_INSTRUCTION], ["dreamer", DREAM_INSTRUCTION], ["cleaner", CLEANER_INSTRUCTION], ["project suggestions", SUGGEST_INSTRUCTION],
  ["safety review", REVIEW_INSTRUCTION], ["safety review", UNSANDBOXED_REVIEW_INSTRUCTION], ["safety review", FS_REVIEW_INSTRUCTION], ["safety review", EXTERNAL_REVIEW_INSTRUCTION],
];

/** Which of MOSS's own jobs a request is, by its system text; undefined: a turn, or something the row must look at. */
export const ownJob = (system: string): string | undefined => JOBS.find(([, says]) => system.includes(says.trim()))?.[0];

/** The first request from `from` on that is a turn, as the row judges it (`counts`: what else it must be). */
export const firstTurn = <R extends { path: string; keyMatched: boolean; job?: string }>(requests: readonly R[], from: number, counts: (r: R) => boolean = () => true): number =>
  requests.findIndex((r, i) => i >= from && r.path.endsWith("/messages") && r.keyMatched && r.job === undefined && counts(r));
