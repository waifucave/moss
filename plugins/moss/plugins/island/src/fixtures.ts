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

/** A made-up app's icon (a page with lines), 64 px. */
const APP_ICON = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAChklEQVR42u2bS27bMBCGcwMdRUfQtYouqiNo0zpteoqmtdOulPiV7nKIIIkjSqbfcrKZzgDKJqjBoUWLEsEBvqU5///BsJRAOjvz48ePH415fd2HSIykiETAMrLKQpnCUxaPqkXQcihjZLJ4gCQdKP4eyhzUKv/ysg+QOwQ6CmUPjixfYvkSDyih41CH4BgBiQPl30i0yu/3ZYSAY0Q6AlIHBaTM8rsQAUdR3yeU5S5GwFFijoDUYQEpR4B0WIBUCtjttuAyRgVMb//Ch4+frEIZrAmwXf4NowK22y1wOf/63Xp5yqCTmSFgA1yKIofp9BYGV3+sQLspg05mowK6iFLAZrMBl/EC1ALW4DJKAev1GrhM8EfI9lWAMuhkNiqgLfcB1gT0WnAfQBkMC1gBFyEyGE+m0B/8tgLtpgw6mZUCVqsVuIwX4AUoZrlcgssYFTAaTxr7taddrRPQ9CWvEQGLxRK49M4vmrve4y6dbIdgCFgAl9lsBqPRBH71r04K7aBdOtkOYVRAF1EKkHIBLuMFqAVIcBmlgPlcApfhcGz9r0HKoJPZqIC2/D/AmoAvDd4HHIIyGBVQFHPg8vj4BDf4Fbz8ObAC7aYMOpmNCugiXoBq8nwOLsMQUEgEHEVyBKTcA69vRrV/xemMBgWoH5ERoogR4GDqUsbdZ4CYIyDkHvi59612eTqjQQG8x+mFyFMEVNzfP0B6PYQfl/2joM/SGZxdBuA9KFkJiLIsB5egTlrPC+OHEocE6D0sXQkIkDsHylOH494ZyDKBEgQeIKCjUPZ6b408P4sASRDoGJS5Xvl3IiIk7UBxymjupan/iAiRuFokW1BYVlko0+lem/Pjx4+T8w92NWCPwmvNdwAAAABJRU5ErkJggg==";

/** Whether an app may be used: "Always allow" in view, the other answers behind "More options". */
export const APP_ACCESS: ApprovalCard = {
  id: "approval-4",
  kind: "approval",
  access: "app",
  source: { id: "alpha", name: "Alpha" },
  computer: "Studio",
  issuedAt: 6,
  options: [
    { id: "always", kind: "approve" },
    { id: "session", kind: "approve", more: true },
    { id: "once", kind: "approve", more: true },
    { id: "refuse", kind: "deny", more: true },
  ],
};

/** A bot asks to start a coding agent: the sentence, the task as ordinary text, and what "always" keeps. */
export const APPROVAL_START: ApprovalCard = {
  id: "approval-5",
  kind: "approval",
  source: { id: "alpha", name: "Alpha" },
  tool: true,
  computer: "Beta",
  issuedAt: 7,
  options: [
    { id: "once", kind: "approve" },
    { id: "always", kind: "approve", remember: "always" },
    { id: "deny", kind: "deny" },
  ],
};

/** A coding agent's request, which opens the agent's session too. */
export const APPROVAL_AGENT: ApprovalCard = { ...APPROVAL_START, id: "approval-6", session: "agent_1", options: [{ id: "approve", kind: "approve" }, { id: "deny", kind: "deny" }] };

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

/** The one card with no internet: its title asks, one sentence under it, Wait and Allow in words. */
export const NO_INTERNET: ApprovalCard = {
  id: "no-internet", kind: "approval", titled: true, source: ALPHA, issuedAt: 0,
  options: [{ id: "wait", kind: "deny" }, { id: "allow", kind: "approve" }],
};

export const SEALED: SealedFixtures = {
  "no-internet": {
    title: "No internet. Use the local model instead?",
    what: "LFM3-VL 2B answers until the connection is back.",
    options: { allow: "Allow", wait: "Wait" },
  },
  "approval-4": {
    summary: "Allow Alpha to use Notebook?",
    reach: "Always allow counts for all bots and agents.",
    icon: APP_ICON,
    options: { always: "Always allow", session: "Allow until MOSS restarts", once: "Allow once", refuse: "Refuse" },
  },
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
  "approval-5": {
    title: "Start an agent",
    summary: "Alpha wants to start OpenCode on Beta",
    preview: "Write a short, fun file called hello_kitchen.md in the current folder containing a 5-line poem about cooking pasta, then reply with one sentence confirming it's done and which model you are.",
    always: "Always: Alpha may start OpenCode on Beta",
    options: { once: "Approve", always: "Always allow", deny: "Not now" },
  },
  "approval-6": {
    title: "Run a command",
    summary: "Alpha's agent wants to run a command on Beta",
    preview: "npm install --save-dev prettier",
    options: { approve: "Allow once", deny: "Deny" },
  },
};
