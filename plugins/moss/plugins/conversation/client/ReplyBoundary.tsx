import { Component, createContext, type ReactNode } from "react";

type Part = "reply" | "Markdown" | "formula" | "table" | "pictures" | "card" | "code";
interface Props {
  part: Part;
  text: string;
  children: ReactNode;
  fallback?: ReactNode;
  /** One message may also be drawn in a thread or beside a file. */
  owner?: object;
}
interface State { text: string; failed: boolean }
const Owner = createContext<object | undefined>(undefined);

/** Never send the failed source back through a renderer. Selection also works in a file preview or a card. */
export function PlainReply({ text }: { text: string }) {
  return <span data-reply-plain="" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}>{text}</span>;
}

/** Retry on the next words without remounting working controls on every streaming update.
 * The windows' onCaughtError reads only the part and the error kind (app-release/src/reply-log.ts). */
export class ReplyBoundary extends Component<Props, State> {
  static override contextType = Owner;
  declare context: object | undefined;
  override state: State = { text: this.props.text, failed: false };
  get replyPart(): Part { return this.props.part; }
  get replyOwner() { return this.props.owner ?? this.context; }
  static getDerivedStateFromProps({ text }: Props, state: State) {
    return text === state.text ? null : { text, failed: false };
  }
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (this.state.failed) return this.props.fallback ?? <PlainReply text={this.props.text} />;
    const { owner, children } = this.props;
    return owner === undefined ? children : <Owner.Provider value={owner}>{children}</Owner.Provider>;
  }
}
