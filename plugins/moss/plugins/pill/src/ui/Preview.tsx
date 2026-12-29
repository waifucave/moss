// A pinned turn shown alone (the Swift reference's `ExpandedPillTurnPreview`): the prompt cut to one line, quiet, with
// where the turn sits ("3/7") on the right; under it the whole reply in plain words, scrolling once it
// passes the pill's ceiling. A click goes back to the message box.

import { FadingText } from "@waifucave/moss-plugin-sdk/ui";
import type { ReactElement } from "react";
import type { TurnPreview } from "../model/preview";
import { t } from "../strings";

export interface PreviewProps {
  preview: TurnPreview;
  onLeave?: () => void;
}

export function Preview({ preview, onLeave }: PreviewProps): ReactElement {
  return (
    <div className="clp-preview" role="article" aria-label={t("moss.pill.turn", { position: preview.position })} onClick={onLeave} title={t("moss.pill.leavePreview")}>
      <div className="clp-preview-head">
        <FadingText className="clp-preview-prompt" text={preview.prompt} full={preview.fullPrompt} cut={!!preview.fullPrompt} />
        <span className="clp-preview-position">{preview.position}</span>
      </div>
      <div className="clp-preview-reply">{preview.reply}</div>
    </div>
  );
}
