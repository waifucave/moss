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
