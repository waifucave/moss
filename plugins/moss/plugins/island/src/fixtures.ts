// Mock data for the tests and the gallery: cards and the words their sealed parts would show. Made up.

import type { ApprovalCard, LinkCard, QuestionCard } from "./model/cards";
import type { ScreenShape } from "./model/geometry";
import type { SealedFixtures } from "./mock-kit";

export const NOTCH: ScreenShape = { housing: { width: 185, height: 32 }, menuBarHeight: 32 };
export const NO_NOTCH: ScreenShape = { housing: null, menuBarHeight: 24 };

export const ALPHA = { id: "alpha", name: "Alpha" };

export const APPROVAL: ApprovalCard = { id: "approval-1", kind: "approval", source: ALPHA, computer: "Studio", issuedAt: 0 };
export const APPROVAL_2: ApprovalCard = { id: "approval-2", kind: "approval", source: { id: "luna", name: "Luna" }, issuedAt: 1 };
export const LINK: LinkCard = { id: "link-1", kind: "link", source: ALPHA, issuedAt: 2 };
/** An approval whose answers include "always allow": three sealed buttons, each its option. */
export const APPROVAL_ALWAYS: ApprovalCard = {
  id: "approval-3",
  kind: "approval",
  source: { id: "luna", name: "Luna" },
  computer: "Studio",
  issuedAt: 5,
  options: [
    { id: "once", kind: "approve" },
    { id: "always", kind: "approve", remember: "always" },
    { id: "deny", kind: "deny" },
  ],
};

/** A bot asks to start a coding agent: the sentence, the task as ordinary text, and what "always" keeps. */
export const APPROVAL_START: ApprovalCard = {
  id: "approval-4",
  kind: "approval",
  source: { id: "alpha", name: "Alpha" },
  tool: true,
  computer: "Beta",
  issuedAt: 6,
  options: [
    { id: "once", kind: "approve" },
    { id: "always", kind: "approve", remember: "always" },
    { id: "deny", kind: "deny" },
  ],
};

export const QUESTION: QuestionCard = {
  id: "question-1",
  kind: "question",
  source: ALPHA,
  issuedAt: 3,
  questions: [
    {
      question: "Which branch should I open the pull request against?",
      header: "Branch",
      multiSelect: false,
      options: [{ label: "main" }, { label: "release/1.111" }, { label: "Leave it as a draft" }],
    },
  ],
};

export const QUESTIONS_2: QuestionCard = {
  id: "question-2",
  kind: "question",
  source: ALPHA,
  issuedAt: 4,
  questions: [
    { question: "Which files should the summary cover?", multiSelect: true, options: [{ label: "README.md" }, { label: "CHANGELOG.md" }, { label: "docs/guide.md" }] },
    { question: "Anything I should leave out?", multiSelect: false, options: [] },
  ],
};

export const SEALED: SealedFixtures = {
  "approval-1": {
    source: "Alpha · Bash",
    what: "Run a command that deletes the build folder and rebuilds the site",
    command: "rm -rf dist && bun run build",
    computer: "Studio",
    risk: "Changes files",
  },
  "approval-2": { source: "Luna · Write", what: "Write notes/tarot.md", command: "notes/tarot.md (2.1 KB)" },
  "link-1": { source: "Alpha · Linear", what: "Linear asks you to sign in to finish connecting", host: "linear.app" },
  "approval-3": {
    source: "Luna · WebFetch",
    what: "Read pages on wikipedia.org",
    computer: "Studio",
    options: { once: "Allow once", always: "Always allow", deny: "Deny" },
  },
  "approval-4": {
    title: "Start an agent",
    summary: "Alpha wants to start OpenCode on Beta",
    preview: "Write a short, fun file called hello_kitchen.md in the current folder containing a 5-line poem about cooking pasta, then reply with one sentence confirming it's done and which model you are.",
    always: "Always: Alpha may start OpenCode on Beta",
    options: { once: "Approve", always: "Always allow", deny: "Not now" },
  },
};
