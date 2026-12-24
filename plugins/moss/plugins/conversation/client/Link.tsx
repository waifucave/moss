// Every link the conversation draws goes through here (review item 3): one rule for what may open,
// footnotes that stay inside the view, and a middle-click that never navigates on its own.
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import { filePathOf, fragmentOf, safeLink, scrollToFragment } from "./links";

export interface LinkProps {
  href: string | undefined;
  onOpenLink?: (url: string) => void;
  /** Opens a file or folder a link names by its path. Without it such a link is plain text. */
  onOpenFile?: (path: string) => void;
  className?: string;
  title?: string;
  children: ReactNode;
}

/** What makes a piece of text open a path: a press or Enter. It stays text, so it wraps with its line. */
export function opensFile(path: string, open: (path: string) => void) {
  return {
    role: "link", tabIndex: 0, title: path, "data-file": "",
    onClick: () => open(path),
    onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); open(path); } },
  } as const;
}

export function Link({ href, onOpenLink, onOpenFile, className, title, children }: LinkProps) {
  const fragment = fragmentOf(href);
  if (fragment !== undefined) {
    return (
      <a
        className={className}
        href={`#${fragment}`}
        onClick={(e) => {
          e.preventDefault();
          scrollToFragment(e.currentTarget, fragment);
        }}
        onAuxClick={(e) => e.preventDefault()}
      >
        <bdi>{children}</bdi>
      </a>
    );
  }
  const url = safeLink(href);
  if (url === undefined) {
    const path = onOpenFile === undefined ? undefined : filePathOf(href);
    if (path !== undefined) return <span className={className} {...opensFile(path, onOpenFile!)}><bdi>{children}</bdi></span>;
    return (
      <span className={className} data-blocked="">
        <bdi>{children}</bdi>
      </span>
    );
  }
  const open = (e: MouseEvent) => {
    e.preventDefault();
    onOpenLink?.(url);
  };
  // The words are isolated (<bdi>): a bidi override or isolate a model left open in them ends with them. A link shows its words alone (the
  // owner's word, 2026-12-23); where it goes is its title, under the pointer.
  return (
    <a
      className={className}
      href={url}
      title={title ?? url}
      rel="noreferrer"
      onClick={open}
      onAuxClick={(e) => {
        e.preventDefault();
        if (e.button === 1) onOpenLink?.(url);
      }}
    >
      <bdi>{children}</bdi>
    </a>
  );
}
