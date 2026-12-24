# Archive

Finished plans, research and notes, kept for how something came to be. Nothing here is an instruction, and much of it no longer matches the code. The names are those of their day: MOSS had several before this one. For what holds now, start at [CLAUDE.md](../../CLAUDE.md) and [the spec](../moss-spec.md).

Nothing in the code or its tests names a file here. A document that code still points at stays where it was.

## Plans and tables

- [moss-plan](moss-plan.md): the plan the first version was built by, November 2026. Finished. Code comments that say "plan §" mean this file.
- [moss-status](moss-status.md): the board kept beside that plan. Finished.
- [plugins-capability-matrix](plugins-capability-matrix.md): what a plugin could contribute on 11 November 2026. Replaced by the manifest's schema and [plugins.md](../claude/plugins.md).
- [tree-calls-classing](tree-calls-classing.md): which capability each call of a bundled part would need. Built: the result is in `packages/plugin-sdk/src/catalogs/capabilities.ts`.
- [windows-open-questions](windows-open-questions.md): two choices for Windows, starting before sign-in and lending a sign-in to a command. Neither is built.

## The Mac app before MOSS

What these describe is still in the tree (`apple/ComputerUse`, `packages/core/src/computer-use`), but MOSS's apps don't ship it. MOSS's own computer use is OpenSky: [computer-use.md](../claude/computer-use.md).

- [computer-use](old-app/computer-use.md): its script tool, its helper and its rules for each app
- [computer-use-browsers](old-app/computer-use-browsers.md): the same for browsers, and its extension
- [headless](old-app/headless.md): its windowless Chromium
- [live-computer-use-suite](old-app/live-computer-use-suite.md): its suite on a real screen
- [usage](old-app/usage.md): how the retired app read, priced and showed usage: the sources' rules in detail, and its window
- [images](old-app/images.md): pictures and files in its composer, its pill and its transcript
- [dispatch-and-messaging](old-app/dispatch-and-messaging.md): Dispatch, its cards, and the pill's command mode and terminal
- [protocol-and-remote](old-app/protocol-and-remote.md): its protocol steps and the phone's mirror of a Mac session
- [runtime-and-sessions](old-app/runtime-and-sessions.md): how it found and started the runtime's program
- [plugin-cli](release-notes/plugin-cli.md) and [sp3-os-floor](release-notes/sp3-os-floor.md): notes for releases of the older apps

## Cowork

Cowork is paused. What holds is in [cowork.md](../claude/cowork.md) and [cowork-status.md](../cowork-status.md).

- [cowork-cli](cowork/cowork-cli.md): Cowork workspace metadata CLI
- [cowork-current-context-resolver](cowork/cowork-current-context-resolver.md): Parent current-context resolver source adapter
- [cowork-host-output](cowork/cowork-host-output.md): Protected host output factory
- [cowork-outbox-durability-correction](cowork/cowork-outbox-durability-correction.md): Cowork outbox durability correction plan
- [cowork-structured-instruction-mapper](cowork/cowork-structured-instruction-mapper.md): Pure structured guidance projection
- [cowork-workspace-api](cowork/cowork-workspace-api.md): Cowork workspace metadata API slice

## Research

### How the plugin model was chosen

- [2026-11-02-claude-mods-vs-deepseek-harness](research/2026-11-02-claude-mods-vs-deepseek-harness.md): Claude mods vs DeepSeek Harness plugins: stacks and extension capabilities
- [2026-11-03-wyrmhole-plugin-model-proposals](research/2026-11-03-wyrmhole-plugin-model-proposals.md): Wyrmhole plugin model: proposals and recommendation
- [2026-11-03-wyrmhole-spec-final-review](research/2026-11-03-wyrmhole-spec-final-review.md): Wyrmhole spec: final review of revision 11
- [2026-11-04-wyrmhole-plugin-ecosystem-review](research/2026-11-04-wyrmhole-plugin-ecosystem-review.md): Wyrmhole spec: plugin-ecosystem review of revision 13
- [2026-11-04-wyrmhole-spec-rev14-check](research/2026-11-04-wyrmhole-spec-rev14-check.md): Wyrmhole spec: check of revision 14
- [2026-11-04-wyrmhole-spec-rev15-check](research/2026-11-04-wyrmhole-spec-rev15-check.md): Wyrmhole spec: the last check, of revision 15
- [2026-11-04-wyrmhole-spec-second-review](research/2026-11-04-wyrmhole-spec-second-review.md): Wyrmhole spec: second review of revision 12

### The first experiments for MOSS

- [2026-11-05-s2-s8-fence-and-secrets](research/2026-11-05-s2-s8-fence-and-secrets.md): C-M0: S2 Windows fence and S8 hiding secrets
- [2026-11-05-s5-acp](research/2026-11-05-s5-acp.md): Spike S5: ACP support
- [2026-11-05-s6-mounts](research/2026-11-05-s6-mounts.md): Spike S6: folder-tree mounts
- [2026-11-05-s7-browser](research/2026-11-05-s7-browser.md): spike S7, the built-in browser
- [2026-11-05-s9-layers](research/2026-11-05-s9-layers.md): spike S9, layers for plugins

### Other reports

- [2026-08-07-editable-documents](research/2026-08-07-editable-documents.md): Editable Word, PowerPoint and code — for both the user and the agent
- [2026-08-07-embedded-surfaces](research/2026-08-07-embedded-surfaces.md): Embedding a browser, terminal, interpreter and document renderers in Winter.app
- [2026-08-12-composer-gaps](research/2026-08-12-composer-gaps.md): Composer gaps on the Mac shell — research
- [2026-08-12-ios-vs-mac-transcript](research/2026-08-12-ios-vs-mac-transcript.md): IOS vs Mac — chat transcript, element by element
- [2026-11-05-electron-webrtc-remote-candidate-upstream-report](research/2026-11-05-electron-webrtc-remote-candidate-upstream-report.md): Upstream report draft — Chromium: `Connection-Allowlist` does not stop remote-ICE-candidate connectivity checks on custom-scheme documents
- [2026-11-11-agent-sdk-per-call-sandbox-and-no-follow-writes](research/2026-11-11-agent-sdk-per-call-sandbox-and-no-follow-writes.md): Agent SDK requests: a per-call sandbox overlay, no-follow file writes, and the ACP path keys
- [2026-11-22-windows-credential-broker](research/2026-11-22-windows-credential-broker.md): The Windows credential broker: what it must hand gh, git, Docker and ssh-agent

### Cowork's reports

- [2026-10-10-cowork-vm-options](research/2026-10-10-cowork-vm-options.md): Cowork VM architecture options
- [2026-10-10-cowork-vm-research](research/2026-10-10-cowork-vm-research.md): Cowork VM research and draft decisions
- [2026-10-11-cowork-gate1-results](research/2026-10-11-cowork-gate1-results.md): Cowork gate 1: initial offline measurements
- [2026-10-11-cowork-spec-review](research/2026-10-11-cowork-spec-review.md): Cowork specification review disposition
- [2026-10-12-cowork-core-host-policy-independent-review](research/2026-10-12-cowork-core-host-policy-independent-review.md): Independent Core host execution policy review
- [2026-10-12-cowork-daemon-path-fence-h3](research/2026-10-12-cowork-daemon-path-fence-h3.md): Daemon file consumers: H3 follow-up
- [2026-10-12-cowork-durable-folder-grants-replay-correction](research/2026-10-12-cowork-durable-folder-grants-replay-correction.md): Durable grant receipt compatibility correction
- [2026-10-12-cowork-durable-folder-grants](research/2026-10-12-cowork-durable-folder-grants.md): Durable Mac folder grant implementation
- [2026-10-12-cowork-embedded-context-acceptance](research/2026-10-12-cowork-embedded-context-acceptance.md): Reviewed embedded context path protection enabled
- [2026-10-12-cowork-embedded-floor-h2](research/2026-10-12-cowork-embedded-floor-h2.md): Core embedded floor refusal: H2 follow-up
- [2026-10-12-cowork-embedded-live-path-policy](research/2026-10-12-cowork-embedded-live-path-policy.md): Core integration of live embedded path protection
- [2026-10-12-cowork-filesystem-journal-only-replay](research/2026-10-12-cowork-filesystem-journal-only-replay.md): Known-volume journal-only recovery
- [2026-10-12-cowork-filesystem-receipt-debt-correction](research/2026-10-12-cowork-filesystem-receipt-debt-correction.md): Current receipt cannot suppress journal debt
- [2026-10-12-cowork-filesystem-recovery-independent-review](research/2026-10-12-cowork-filesystem-recovery-independent-review.md): Filesystem recovery observation: independent re-review
- [2026-10-12-cowork-filesystem-v2-linux-ci](research/2026-10-12-cowork-filesystem-v2-linux-ci.md): Filesystem v2 Linux verification
- [2026-10-12-cowork-git-lifecycle-independent-review](research/2026-10-12-cowork-git-lifecycle-independent-review.md): Independent Git helper lifecycle correction review
- [2026-10-12-cowork-git-parser-helper-independent-review](research/2026-10-12-cowork-git-parser-helper-independent-review.md): Independent Git read parser-helper review
- [2026-10-12-cowork-github-read-correction-independent-review](research/2026-10-12-cowork-github-read-correction-independent-review.md): Independent GitHub read correction review
- [2026-10-12-cowork-github-read-delivery-independent-review](research/2026-10-12-cowork-github-read-delivery-independent-review.md): Independent GitHub read delivery-cut review
- [2026-10-12-cowork-github-read-independent-review](research/2026-10-12-cowork-github-read-independent-review.md): Independent GitHub read-slice review
- [2026-10-12-cowork-guest-artifact-bounds-correction](research/2026-10-12-cowork-guest-artifact-bounds-correction.md): Guest packaging parser bounds correction
- [2026-10-12-cowork-guest-artifact-independent-review](research/2026-10-12-cowork-guest-artifact-independent-review.md): Independent immutable guest artifact / builder review
- [2026-10-12-cowork-guest-artifact-packaging](research/2026-10-12-cowork-guest-artifact-packaging.md): Reproducible immutable ARM64 guest payload
- [2026-10-12-cowork-guest-query-composition](research/2026-10-12-cowork-guest-query-composition.md): Cowork host query composition candidate
- [2026-10-12-cowork-guest-supervisor-authority-followup](research/2026-10-12-cowork-guest-supervisor-authority-followup.md): Guest supervisor authority continuity follow-up
- [2026-10-12-cowork-guest-supervisor-independent-review](research/2026-10-12-cowork-guest-supervisor-independent-review.md): Guest supervisor transport: independent source review
- [2026-10-12-cowork-guest-supervisor-transport](research/2026-10-12-cowork-guest-supervisor-transport.md): Cowork conversation supervisor transport slice
- [2026-10-12-cowork-host-floor-m7-independent-review](research/2026-10-12-cowork-host-floor-m7-independent-review.md): Independent review: host-floor enrollment, daemon consumers and child progress
- [2026-10-12-cowork-journal-replay-independent-review](research/2026-10-12-cowork-journal-replay-independent-review.md): Independent ordinary journal-only recovery review
- [2026-10-12-cowork-kernel-journal-replay-independent-review](research/2026-10-12-cowork-kernel-journal-replay-independent-review.md): Kernel journal replay independent review
- [2026-10-12-cowork-kernel-journal-replay-replacement](research/2026-10-12-cowork-kernel-journal-replay-replacement.md): Kernel replay replaces the failed journal-only command
- [2026-10-12-cowork-linux-supervisor-ci](research/2026-10-12-cowork-linux-supervisor-ci.md): Native Linux supervisor verification
- [2026-10-12-cowork-macos-folder-selections](research/2026-10-12-cowork-macos-folder-selections.md): Mac folder selections and capability projection
- [2026-10-12-cowork-macos-selection-independent-review](research/2026-10-12-cowork-macos-selection-independent-review.md): Independent Mac folder-selection review
- [2026-10-12-cowork-macos-workspace-independent-review](research/2026-10-12-cowork-macos-workspace-independent-review.md): Independent macOS workspace-management review
- [2026-10-12-cowork-macos-workspace-management](research/2026-10-12-cowork-macos-workspace-management.md): MacOS workspace management slice
- [2026-10-12-cowork-native-host-policy](research/2026-10-12-cowork-native-host-policy.md): Accepted native host execution policy: Core implementation
- [2026-10-12-cowork-native-owned-child-lifecycle-review](research/2026-10-12-cowork-native-owned-child-lifecycle-review.md): Independent native child lifecycle review
- [2026-10-12-cowork-output-ci-corrections](research/2026-10-12-cowork-output-ci-corrections.md): Cowork integration CI fixture corrections
- [2026-10-12-cowork-provider-final-correction-independent-review](research/2026-10-12-cowork-provider-final-correction-independent-review.md): Provider final correction independent review
- [2026-10-12-cowork-provider-turn-broker](research/2026-10-12-cowork-provider-turn-broker.md): Credential-free provider turn slice
- [2026-10-12-cowork-raw-volume-backup-lock-correction](research/2026-10-12-cowork-raw-volume-backup-lock-correction.md): RAW volume backup-check lock and plist correction
- [2026-10-12-cowork-raw-volume-backup-lock-independent-review](research/2026-10-12-cowork-raw-volume-backup-lock-independent-review.md): RAW volume backup-lock correction: independent review
- [2026-10-12-cowork-raw-volume-independent-review](research/2026-10-12-cowork-raw-volume-independent-review.md): Independent review: first-version Cowork RAW volumes
- [2026-10-12-cowork-raw-volume-open-completion-correction](research/2026-10-12-cowork-raw-volume-open-completion-correction.md): RAW volume open transaction-completion cleanup
- [2026-10-12-cowork-raw-volume-r1-correction](research/2026-10-12-cowork-raw-volume-r1-correction.md): RAW volume R1 transaction correction
- [2026-10-12-cowork-session-messaging-routes](research/2026-10-12-cowork-session-messaging-routes.md): Cowork session messaging route audit
- [2026-10-12-cowork-subprocess-floor-key-format-review](research/2026-10-12-cowork-subprocess-floor-key-format-review.md): Independent review: subprocess floors, Core refusal and key formats
- [2026-10-12-cowork-volume-filesystem-independent-review](research/2026-10-12-cowork-volume-filesystem-independent-review.md): Format-once preparation: independent safety review
- [2026-10-12-cowork-volume-filesystem-preparation](research/2026-10-12-cowork-volume-filesystem-preparation.md): Format-once volume readiness preparation
- [2026-10-12-cowork-volume-filesystem-transient-state-correction](research/2026-10-12-cowork-volume-filesystem-transient-state-correction.md): Filesystem transient journal-state correction
- [2026-10-12-cowork-volume-filesystem-v2-followup](research/2026-10-12-cowork-volume-filesystem-v2-followup.md): Volume filesystem v2 product corrections
- [2026-10-12-cowork-volume-filesystem-v2-independent-review](research/2026-10-12-cowork-volume-filesystem-v2-independent-review.md): Filesystem v2 correction: independent source review
- [2026-10-14-cowork-current-context-callback-adapter](research/2026-10-14-cowork-current-context-callback-adapter.md): Parent current-context callback adapter — source prerequisite
- [2026-10-14-cowork-host-schedules-source](research/2026-10-14-cowork-host-schedules-source.md): Cowork host schedule authority — source slice
- [2026-10-14-cowork-mac-shared-guidance-editor](research/2026-10-14-cowork-mac-shared-guidance-editor.md): Mac shared workspace guidance editor — source checkpoint
- [2026-10-14-cowork-schedule-budget-followup](research/2026-10-14-cowork-schedule-budget-followup.md): Cowork schedule review LOW follow-ups — source
- [2026-10-14-cowork-schedule-corrections](research/2026-10-14-cowork-schedule-corrections.md): Cowork schedule review corrections — source
- [2026-10-14-cowork-schedule-swift-consumer](research/2026-10-14-cowork-schedule-swift-consumer.md): Cowork schedule Swift consumer — source evidence
- [2026-10-14-cowork-workspace-instructions-source](research/2026-10-14-cowork-workspace-instructions-source.md): Canonical workspace guidance source slice
- [2026-10-14-cowork-workspace-product-composition](research/2026-10-14-cowork-workspace-product-composition.md): Cowork workspace product composition
- [2026-10-14-cowork-workspace-watch-composition](research/2026-10-14-cowork-workspace-watch-composition.md): Cowork workspace watch composition
- [2026-10-14-cowork-workspace-watch-local](research/2026-10-14-cowork-workspace-watch-local.md): Local workspace subscriptions — source and disposable RPC evidence
- [2026-10-14-guidance-cli-input](research/2026-10-14-guidance-cli-input.md): Shared-guidance CLI inputs
- [2026-10-16-cowork-guest-file-channel](research/2026-10-16-cowork-guest-file-channel.md): Guest file channel, read side: DTOs and a fenced Core client
- [2026-10-16-cowork-host-policy](research/2026-10-16-cowork-host-policy.md): Cowork host policy matrix, connector row and narrowing transitions (unwired)
- [2026-10-16-cowork-schedule-dispatch](research/2026-10-16-cowork-schedule-dispatch.md): Cowork schedule dispatch boundary behind an injected port
- [2026-10-18-content-out](research/2026-10-18-content-out.md): Cowork content-out: feature-branch publish and the `.winterworkspace` export
- [2026-10-18-cowork-approvals-projection](research/2026-10-18-cowork-approvals-projection.md): Cowork approvals projected into the approval bridge (behind the refusal)
- [2026-10-18-cowork-n2-launcher-receipt-mac](research/2026-10-18-cowork-n2-launcher-receipt-mac.md): Cowork N2: the launcher side of the retained-receipt MAC (text version 2)
- [2026-10-18-cowork-session-door-d1](research/2026-10-18-cowork-session-door-d1.md): Cowork session door, D1: the spine (unwired)
- [2026-10-18-cowork-session-door-d2](research/2026-10-18-cowork-session-door-d2.md): Cowork session door, D2: the guest tool surface (wired behind the refusal)
- [2026-10-18-cowork-session-door-d3](research/2026-10-18-cowork-session-door-d3.md): Cowork session door D3: the driver and the stand-in route seam
- [2026-10-18-cowork-session-door-d3b](research/2026-10-18-cowork-session-door-d3b.md): Cowork session door D3b: the outputs location (O1)
- [2026-10-18-cowork-session-door-n92](research/2026-10-18-cowork-session-door-n92.md): Cowork session door: the #92 host-side DOOR rows
- [2026-10-18-n2-guest-trusted-config-reader](research/2026-10-18-n2-guest-trusted-config-reader.md): N2 guest: the supervisor's trusted config for a guided conversation (agent-sdk #35, main 68e57c64)
- [2026-10-18-n2-s7b-part1](research/2026-10-18-n2-s7b-part1.md): N2 S7B part 1: the production native environment, inert
- [2026-10-18-n2-s7b-part2](research/2026-10-18-n2-s7b-part2.md): N2 S7B part 2: packaging, release gates, dev script, verify gate
- [2026-10-19-cowork-doctor-restore-and-purge](research/2026-10-19-cowork-doctor-restore-and-purge.md): Doctor restore keeps the raw evidence; large peer-message bodies are erased
- [2026-10-19-cowork-landing-fixes](research/2026-10-19-cowork-landing-fixes.md): Cowork landing fixes (review of the first inert landing)
- [2026-10-19-cowork-mac-ui](research/2026-10-19-cowork-mac-ui.md): Cowork Mac UI: composer, chips, session windows, error copy (hidden behind the gate)
- [2026-10-19-cowork-n2-launcher-hardening](research/2026-10-19-cowork-n2-launcher-hardening.md): Cowork N2 launcher: small hardening follow-up
- [2026-10-19-cowork-schedule-port](research/2026-10-19-cowork-schedule-port.md): Cowork schedule dispatch port over the session door
- [2026-10-19-n2-guest-file-channel](research/2026-10-19-n2-guest-file-channel.md): N2: the guest side of the file channel (FC3)
- [2026-10-19-n2-s7b-part3](research/2026-10-19-n2-s7b-part3.md): N2 S7B part 3: what the native host records and checks for the session door
- [guided-private-owning-context-contract](research/guided-private-owning-context-contract.md): Private owning Core context bridge — design, reviewed
