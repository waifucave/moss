import type { CodeRow } from "../code-menu";

export function sessionButton(s: CodeRow, open: (id: string) => void) {
  const button = document.createElement("button");
  button.className = "session";
  button.dataset.state = s.state;
  const text = document.createElement("div");
  const title = document.createElement("span");
  title.textContent = s.title;
  const folder = document.createElement("small");
  folder.textContent = s.folder;
  const state = document.createElement("em");
  state.textContent = s.state;
  text.append(title, folder);
  button.append(text, state);
  button.onclick = () => void open(s.id);
  return button;
}

/** Leave native overlay bars alone during scrolling. On systems with a classic
 * gutter, give it room outside the rows so titles never move under a pointer. */
export function watchSessionList(list: HTMLElement) {
  const edge = () => list.toggleAttribute("data-more", list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  const scroll = () => {
    if (!list.hasAttribute("data-scrolling")) {
      list.setAttribute("data-scrolling", "");
      list.style.setProperty("--scroller-inset", (list.offsetWidth - list.clientWidth) + "px");
    }
    edge();
  };
  const rest = () => list.removeAttribute("data-scrolling");
  const size = new ResizeObserver(edge);
  const rows = new MutationObserver(edge);
  size.observe(list);
  rows.observe(list, { childList: true });
  list.addEventListener("scroll", scroll, { passive: true });
  list.addEventListener("scrollend", rest);
  edge();
  return () => {
    size.disconnect();
    rows.disconnect();
    list.removeEventListener("scroll", scroll);
    list.removeEventListener("scrollend", rest);
  };
}
