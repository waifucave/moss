import type { EditProps } from "../../../vendor/craft/edit";
import type { ViewProps } from "../../../vendor/craft/view";
import { board } from "../shared/board";
import { svg } from "../shared/drawing";
import type { PageProps } from "../shared/files";
import { L } from "../locales/words";
import { BoardEditor } from "./surface";
import { Open, Preview } from "./page";
export { DataPanel, DataOpen, DataEdit, DataView } from "./table";

export function WhiteboardPanel({ props }: { props?: PageProps }) { return <BoardEditor {...props} />; }
export function WhiteboardEdit({ props }: { props: EditProps }) { return <BoardEditor key={props.id} edit={props} />; }
export function WhiteboardOpen({ props }: { props: { path: string } }) { return <Open path={props.path} kind="whiteboard" title={L.whiteboard} />; }
export function WhiteboardView({ props }: { props: ViewProps }) {
  return <Preview key={props.id} props={props}>{v => <img alt={props.name} src={"data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg(board(v)))} />}</Preview>;
}
