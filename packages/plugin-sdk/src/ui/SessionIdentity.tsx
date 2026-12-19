import type { CSSProperties, ReactNode } from "react";
import { agentMark, type AgentMarkProps } from "./marks";
import { badgeStyle, type ShardAttention, type ShardMood } from "./shards";

/** An agent backend's mark (spec revision 20, §9.5): the icon its plugin ships, drawn as an image only (never markup in the
 *  page), in its colour where it is a one-colour glyph; else ours, the name's first letter on its colour. */
export function AgentMark({ backend, size = 24 }: AgentMarkProps) {
  const look = agentMark(backend);
  const box: CSSProperties = { width: size, height: size, flex: "none", display: "inline-block" };
  if (look.kind === "icon") {
    const img = <img src={look.src} alt="" width={size} height={size} draggable={false} style={{ ...box, objectFit: "contain" }} data-agent-mark="icon" />;
    // A backend with a mark for each theme (the built-in one's): the dark one where the theme is dark.
    return look.srcDark === undefined ? img : <picture style={box}><source media="(prefers-color-scheme: dark)" srcSet={look.srcDark} />{img}</picture>;
  }
  if (look.kind === "mask") {
    const url = `url("${look.src}")`;
    return <span role="img" aria-label={typeof backend.name === "string" ? backend.name : backend.id} data-agent-mark="mask" style={{ ...box, background: look.fill === undefined ? "currentColor" : look.fill2 === undefined ? look.fill : `linear-gradient(135deg, ${look.fill}, ${look.fill2})`, WebkitMask: `${url} center / contain no-repeat`, mask: `${url} center / contain no-repeat` }} />;
  }
  return (
    <span role="img" aria-label={typeof backend.name === "string" ? backend.name : backend.id} data-agent-mark="letter"
      style={{ ...box, borderRadius: Math.round(size * 0.24), background: look.background2 === undefined ? look.background : `linear-gradient(135deg, ${look.background}, ${look.background2})`, color: look.foreground, fontSize: Math.round(size * 0.56), fontWeight: 600, lineHeight: `${size}px`, textAlign: "center", fontFamily: "inherit" }}>
      {look.letter}
    </span>
  );
}

/** Session lists identify the agent and show state without repeating the personal shard. */
function SessionAgentMark({ backend, size = 16, mood, attention, className, label }: AgentMarkProps & {
  mood: ShardMood; attention?: ShardAttention; className?: string; label?: string;
}) {
  const name = typeof backend.name === "string" ? backend.name : backend.id;
  const active = mood === "working" || mood === "thinking";
  const dot = { ...badgeStyle("needs-you"), background: active ? "currentColor" : "var(--moss-color-text-muted)" };
  return (
    <span className={className} title={name} role="img" aria-label={label ?? `${name}, ${attention ?? mood}`}
      data-mood={mood} data-still="" style={{ position: "relative", display: "inline-flex", width: size, height: size, flex: "none" }}>
      <AgentMark backend={backend} size={size} />
      {attention ? <span data-shard-badge="" data-status={attention} aria-hidden="true" style={badgeStyle(attention)} />
        : <span aria-hidden="true" data-status={mood} style={dot} />}
    </span>
  );
}

/** The shared contents of a session row and block. The host owns the actions and text overflow rules. */
export function SessionIdentity({ variant, title, detail, ...mark }: Omit<Parameters<typeof SessionAgentMark>[0], "size"> & {
  variant: "list" | "block" | "sub"; title: ReactNode; detail?: ReactNode;
}) {
  return (
    <span data-session-identity={variant} style={{ display: "flex", flex: "1 1 auto", minWidth: 0, alignItems: "center", gap: 8 }}>
      <SessionAgentMark {...mark} size={variant === "list" ? 16 : variant === "sub" ? 22 : 26} />
      <span style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        {title}
        {detail}
      </span>
    </span>
  );
}
