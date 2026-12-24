// One column of 960 in the middle of the page, its title at the same height on every page, and what the page offers at the title's right.
// A second row (`Row`) holds the page's kinds at the left and its smaller controls and its main button at the right.
import { useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from "react";
import { ChoiceMenu, type MenuSection } from "@waifucave/moss-plugin-sdk/choice-menu";
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";

const IconSearch = iconComponent("search", 16, "cl-page__mark");
const IconChevronDown = iconComponent("chevron-down", 14, "cl-page__mark");

export interface PageHeadProps {
  title: string;
  /** At the title's right: the search, a sort, the main button. */
  actions?: ReactNode;
  /** Before the title: a way back, or a mark of what the page is about. */
  mark?: ReactNode;
}

export interface PageProps extends Omit<PageHeadProps, "title"> {
  /** Without one the page's content begins with its own `PageHead`. */
  title?: string;
  /** What is inside scrolls itself (a conversation), not the page. */
  fill?: boolean;
  /** The page's own class, for what is inside it. */
  className?: string;
  children?: ReactNode;
}

export function PageHead({ title, actions, mark }: PageHeadProps) {
  return (
    <header className="cl-page__head">
      {mark}
      <h1 className="cl-page__title" title={title}>{title}</h1>
      {actions !== undefined && <div className="cl-page__actions">{actions}</div>}
    </header>
  );
}

export function Page({ title, actions, mark, fill, className, children }: PageProps) {
  return (
    <div className={className === undefined ? "cl-page" : `cl-page ${className}`} data-fill={fill || undefined}>
      <div className="cl-page__column">
        {title !== undefined && <PageHead title={title} actions={actions} mark={mark} />}
        {children}
      </div>
    </div>
  );
}

/** The row under the title: `start` (the kinds), and its controls at the end. */
export function PageRow({ start, children }: { start?: ReactNode; children?: ReactNode }) {
  return (
    <div className="cl-page__row">
      <div className="cl-page__start">{start}</div>
      {children !== undefined && <div className="cl-page__actions">{children}</div>}
    </div>
  );
}

/** The page's kinds, as words with a line under the one shown. */
export function PageKinds<K extends string>({ label, kinds, on, onPick }: { label: string; kinds: readonly { id: K; title: string }[]; on: K; onPick(id: K): void }) {
  return (
    <div className="cl-page__kinds" role="group" aria-label={label}>
      {kinds.map((k) => <button key={k.id} type="button" className="cl-page__kind" aria-pressed={k.id === on} onClick={() => onPick(k.id)}>{k.title}</button>)}
    </div>
  );
}

type Plain = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "className" | "children">;

/** A button of the page. `main`: the page's one filled button, white on dark and black on light, never in a bot's colour. `menu`: it opens one. */
export function PageButton({ main, menu, children, buttonRef, ...rest }: Plain & { main?: boolean; menu?: boolean; children: ReactNode; buttonRef?: Ref<HTMLButtonElement> }) {
  return (
    <button {...rest} ref={buttonRef} type="button" className="cl-page__button" data-main={main || undefined} {...(menu === true ? { "aria-haspopup": "menu" as const } : {})}>
      {children}{menu === true && <IconChevronDown />}
    </button>
  );
}

/** A button that is only a picture; `label` names it. */
export function PageIconButton({ label, icon, buttonRef, ...rest }: Plain & { label: string; icon: ReactNode; buttonRef?: Ref<HTMLButtonElement> }) {
  return <button {...rest} ref={buttonRef} type="button" className="cl-page__icon-button" aria-label={label} title={label}>{icon}</button>;
}

/** The page's search. `keys`: the key that leads to it, shown at its end. `wide`: it fills its row. `onSubmit`: for a list that asks only on Enter. */
export function PageSearch({ label, value, onChange, onSubmit, keys, wide, inputRef }: { label: string; value: string; onChange(value: string): void; onSubmit?(): void; keys?: readonly string[]; wide?: boolean; inputRef?: Ref<HTMLInputElement> }) {
  return (
    <form className="cl-page__search" role="search" data-wide={wide || undefined} onSubmit={(e) => { e.preventDefault(); onSubmit?.(); }}>
      <IconSearch />
      <input ref={inputRef} className="cl-page__field" type="search" aria-label={label} placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} />
      {keys?.map((k) => <kbd key={k} className="cl-page__key" aria-hidden="true">{k}</kbd>)}
    </form>
  );
}

/** A button with a menu of choices under it; `icon`: the button is only that picture. `startOpen`: open from the start (a gallery). */
export function PageMenu({ label, icon, main, startOpen, sections, children }: { label: string; icon?: ReactNode; main?: boolean; startOpen?: boolean; sections: MenuSection[]; children?: ReactNode }) {
  const [open, setOpen] = useState(startOpen === true);
  const opener = useRef<HTMLButtonElement>(null);
  const same = { buttonRef: opener, "aria-expanded": open, onClick: () => setOpen((o) => !o) };
  return (
    <span className="cl-page__menu-place">
      {icon !== undefined ? <PageIconButton {...same} label={label} icon={icon} aria-haspopup="menu" /> : <PageButton {...same} menu {...(main === undefined ? {} : { main })}>{children ?? label}</PageButton>}
      {open && <div className="cl-page__menu"><ChoiceMenu label={label} side="end" place="below" opener={opener} onClose={() => setOpen(false)} sections={sections} /></div>}
    </span>
  );
}

/** Two or three ways to look at the page's list, one of them on. */
export function PageLooks<K extends string>({ label, looks, on, onPick }: { label: string; looks: readonly { id: K; label: string; icon: ReactNode }[]; on: K; onPick(id: K): void }) {
  return (
    <div className="cl-page__looks" role="group" aria-label={label}>
      {looks.map((l) => <PageIconButton key={l.id} label={l.label} icon={l.icon} aria-pressed={l.id === on} onClick={() => onPick(l.id)} />)}
    </div>
  );
}
