// Every link the conversation draws goes through here (review item 3): one rule for what may open,
// footnotes that stay inside the view, and a middle-click that never navigates on its own.
import type { MouseEvent, ReactNode } from "react";
import { fragmentOf, safeLink, scrollToFragment } from "./links";

export interface LinkProps {
  href: string | undefined;
  onOpenLink?: (url: string) => void;
  className?: string;
  title?: string;
  children: ReactNode;
}

export function Link({ href, onOpenLink, className, title, children }: LinkProps) {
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
