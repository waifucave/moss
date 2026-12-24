# The answers on permission cards
The next release's notes MUST say, in the user's words:
- A permission card now answers with "Allow" where it said "Approve". The cards for something one of your environments does on another still say "Approve": both environments build that card, so the new word waits until all of them can know it.

For whoever takes that last step: `BOUND_OPTIONS` in `packages/core/src/approvals/broker.ts`. It can become `DEFAULT_OPTIONS` once no environment still runs a MOSS from before this release.
