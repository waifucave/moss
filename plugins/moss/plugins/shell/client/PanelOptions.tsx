// The options page: what the panel shows when no tab is in front (a panel opened with the panel button, a new tab, the last tab
// closed). It lists every panel the session can open, the stock ones and each plugin's, with the picture the bar used to draw;
// one press opens it as a tab. The session column (beside the conversation, not a tab) is listed here too.
import type { ReactNode } from "react";
import { IconSession } from "./icons";
import { S } from "./strings";

export interface PanelOption {
  /** The view id a press opens (`terminal`, … or `<plugin id>#<key>`). */
  id: string;
  title: string;
  icon: ReactNode;
  /** What is in it now, after its name: lines changed, tasks running. */
  note?: ReactNode;
  /** The keys that open it. */
  keys?: string;
}

export interface PanelOptionsProps {
  options: readonly PanelOption[];
  onOpen: (id: string) => void;
  /** The session column, when this kind of session has one: whether it shows, and its toggle. */
  column?: { open: boolean; onToggle: () => void };
}

export function PanelOptions({ options, onOpen, column }: PanelOptionsProps) {
  return (
    <div className="cl-panel-options" data-panel-options="" role="group" aria-label={S.panelOptions}>
      {options.length === 0 && column === undefined ? <p className="cl-panel-options__none">{S.noPanels}</p> : null}
      <ul className="cl-panel-options__list">
        {options.map((o) => (
          <li key={o.id}>
            <button type="button" className="cl-panel-options__item" data-panel-option={o.id} onClick={() => onOpen(o.id)}>
              <span className="cl-panel-options__icon">{o.icon}</span>
              <span className="cl-panel-options__title">{o.title}</span>
              {o.note !== undefined && <span className="cl-panel-options__note">{o.note}</span>}
              {o.keys !== undefined && <span className="cl-panel-options__keys" aria-hidden="true">{o.keys}</span>}
            </button>
          </li>
        ))}
        {column !== undefined && (
          <li>
            <button type="button" className="cl-panel-options__item" data-panel-option="session" aria-pressed={column.open} onClick={column.onToggle}>
              <span className="cl-panel-options__icon"><IconSession /></span>
              <span className="cl-panel-options__title">{S.views.session}</span>
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}
