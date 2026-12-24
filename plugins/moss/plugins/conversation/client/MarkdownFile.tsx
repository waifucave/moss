// A Markdown file where it is only looked at (`file.view`: beside the library's list, and small on its card): read as an answer is, by the same
// renderer in the same look.
import { CodeColours } from "@waifucave/moss-plugin-sdk/code-colours";
import { useOpenLink } from "@waifucave/moss-plugin-sdk/ui";
import { MarkdownText } from "./Markdown";

/** What stands before a file's first heading for programs, not for a reader (`---`, some settings, `---`). */
const FRONT = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

export function MarkdownFile({ props }: { props: { text?: string; small?: boolean } }) {
  const openLink = useOpenLink();
  return (
    <CodeColours.Provider value={true}>
      <div className="cl-conv__column cl-conv-file" data-small={props.small || undefined}>
        <div className="cl-conv-md"><MarkdownText text={(props.text ?? "").replace(FRONT, "")} onOpenLink={(url) => void openLink(url)} {...(props.small === true ? { bare: true } : {})} /></div>
      </div>
    </CodeColours.Provider>
  );
}
