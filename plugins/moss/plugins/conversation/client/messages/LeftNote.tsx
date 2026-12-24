// A note whose request is over and which didn't go to the agent: the person's own words, whole, and what to do with them.
import { S } from "../strings";

export function LeftNote({ text, onSend, onLeave }: { text: string; onSend(): void; onLeave(): void }) {
  return (
    <div className="cl-conv__notice" data-left-note="">
      <p role="alert">
        {S.approvalNoteLeft}
        <span className="cl-conv__notice-words">{text}</span>
        <button type="button" className="cl-conv-link-button" onClick={onSend}>{S.approvalNoteSend}</button>
        <button type="button" className="cl-conv-link-button" onClick={onLeave}>{S.approvalNoteLeave}</button>
      </p>
    </div>
  );
}
