// A window stands over the page (New project, a routine's, "Tell every session"). What is typed in it goes with the page under it, so while one is
// up the window's own keys leave that page as it is. One set aside for a card, or kept hidden, is not up.
export const windowUp = (): boolean => [...document.querySelectorAll(".cl-over")].some((w) => w.closest("[hidden]") === null);
