/** The room and its controls live in separate documents. */
export const fades = `
:is(.ac__state, .ac__credit, .ac__chip, .rm__say em):dir(rtl) { --cl-fade-to: to left; }

/* A scroll timeline is inactive for text that fits. Only the letters fade. */
@keyframes cl-fade-end {
  from, to { mask-image: linear-gradient(var(--cl-fade-to, to right), black calc(100% - min(50%, 24px)), transparent); }
}

@keyframes cl-fade-below {
  from, to { mask-image: linear-gradient(to bottom, black calc(100% - 1lh), transparent); }
}
`;
