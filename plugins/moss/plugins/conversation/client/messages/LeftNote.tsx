// A note whose request is over and which didn't go to the agent: where its card stood, in the cards' own look, the person's words and whether to send
// them now. It is the window's own (nothing is allowed here), so none of it is a sealed frame.
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { S } from "../strings";

export function LeftNote({ text, onSend, onLeave }: { text: string; onSend(): void; onLeave(): void }) {
  return (
    <section className="cl-conv-left-note" data-left-note="" aria-label={S.approvalNote}>
      <p className="cl-conv-left-note__ask" role="status">{S.approvalNoteLeft}</p>
      <p className="cl-conv-left-note__words" tabIndex={0}><bdi>{text}</bdi></p>
      <Answers className="cl-conv-left-note__answers">
        <Answer onPress={onLeave}>{S.approvalNoteLeave}</Answer>
        <Answer main onPress={onSend}>{S.approvalNoteSend}</Answer>
      </Answers>
    </section>
  );
}
