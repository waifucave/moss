// The renderers of MOSS's OpenUI Lang library (`catalog.ts` has their names and props). Everything the bot wrote is
// drawn as text (React escapes it): no HTML, no script, no image, no style of the bot's. A press goes through the
// block's `press` (`BlockContext`), which acts only on the person's own input.
import "./no-devtools";
import { FormNameContext, useFormName, useStateField, useTriggerAction } from "@openuidev/react-lang";
import { useContext, useEffect, useId, useMemo, useRef, type ChangeEvent, type ReactNode } from "react";
import { safeLink, targetOf, wordsShowTarget } from "../links";
import { AccentContext, BlockContext, FieldLabel, FormContext, type FormApi } from "./block-context";
import { Chart, type ChartSeries } from "./charts";
import { InlineText } from "./inline";
import { colourName } from "./palette";
import { UI } from "./strings";

/** What OpenUI hands each renderer: the evaluated props and its child renderer. */
export interface RenderProps {
  props: Record<string, any>;
  renderNode: (value: unknown) => ReactNode;
  statementId?: string;
}

type Renderer = (p: RenderProps) => ReactNode;

interface Element {
  type: "element";
  typeName: string;
  props: Record<string, unknown>;
}

const isElement = (v: unknown): v is Element => typeof v === "object" && v !== null && (v as { type?: unknown }).type === "element";
const elements = (v: unknown): Element[] => (Array.isArray(v) ? v.filter(isElement) : []);

/** A value as the words it shows. */
export function words(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isFinite(v) ? String(Number(v.toPrecision(12))) : "";
  if (typeof v === "boolean") return v ? "true" : "false";
  return "";
}

/** An action's plan as OpenUI evaluated it: its step types (a missing action sends the label). */
function stepTypes(action: unknown): string[] | undefined {
  if (action === undefined || action === null) return undefined;
  const steps = (action as { steps?: unknown }).steps;
  return Array.isArray(steps) ? steps.map((s) => String((s as { type?: unknown } | null)?.type ?? "")) : undefined;
}

/** Whether a press with this action may send the person's message (no action, a legacy action or @ToAssistant). */
export function sends(action: unknown): boolean {
  const steps = stepTypes(action);
  return steps === undefined || steps.includes("continue_conversation") || steps.includes("custom_action");
}

function opens(action: unknown): boolean {
  return stepTypes(action)?.includes("open_url") === true;
}

/** Where a press would go, shown as a Markdown link shows it (`Link.tsx`, by the same rule in `links.ts`): the URL of
 *  the first `@OpenUrl` step that may open (the one a press opens), as the control's title, and its host after the words unless they already say
 *  it. One press opens at most that one link. */
function destination(action: unknown, shown: string): { url: string; host?: string } | undefined {
  const steps = (action as { steps?: unknown } | null | undefined)?.steps;
  if (!Array.isArray(steps)) return undefined;
  const url = steps
    .filter((s) => (s as { type?: unknown } | null)?.type === "open_url")
    .map((s) => safeLink(typeof (s as { url?: unknown }).url === "string" ? ((s as { url: string }).url) : undefined))
    .find((u): u is string => u !== undefined);
  if (url === undefined) return undefined;
  const host = targetOf(url);
  return host !== undefined && !wordsShowTarget(shown, url) ? { url, host } : { url };
}

/** The host after a control's words: isolated, left to right, so the real host reads as itself. */
function Host({ host }: { host: string | undefined }) {
  return host === undefined ? null : <bdi className="cl-conv-ui__host" dir="ltr" data-link-host="">{` (${host})`}</bdi>;
}

/** The message a press sends: the button's label, or a form's "Label: value" lines (led by the label when the form has
 *  more than one button). */
export function messageFor(label: string, form: FormApi | undefined): string {
  const lines = form?.lines() ?? [];
  if (lines.length === 0) return label;
  return (form!.buttons > 1 ? [label, ...lines] : lines).join("\n");
}

/** Registers a field with its form (if any), under the label its FormControl gives it. */
export function useField(name: string, read: () => string) {
  const form = useContext(FormContext);
  const label = useContext(FieldLabel);
  const reader = useRef(read);
  reader.current = read;
  const shown = label?.label ?? name;
  useEffect(() => form?.register(name, shown, () => reader.current()), [form, name, shown]);
}

/** The id and accessible name an input gets: its FormControl's label, else its placeholder or name. */
export function useNaming(name: string, placeholder?: string): { id: string; "aria-label"?: string } {
  const label = useContext(FieldLabel);
  const own = useId();
  return label ? { id: label.id } : { id: own, "aria-label": placeholder || name };
}

const options = (v: unknown): { value: string; label: string }[] =>
  elements(v).map((o) => ({ value: words(o.props.value), label: words(o.props.label) || words(o.props.value) }));

// ─── Content ────────────────────────────────────────────────────────────────

/** The card's own colour (its `color`, by name) replaces the host's default for everything in it; with none, the default stands. */
const Card: Renderer = ({ props, renderNode }) => {
  const own = colourName(props.color);
  const host = useContext(AccentContext);
  return (
    <AccentContext.Provider value={own ?? host}>
      <div className="cl-conv-ui__card" data-accent={own}>
        {renderNode(props.children)}
      </div>
    </AccentContext.Provider>
  );
};

const CardHeader: Renderer = ({ props }) => (
  <div className="cl-conv-ui__header">
    <div className="cl-conv-ui__title">{words(props.title)}</div>
    {props.subtitle ? <div className="cl-conv-ui__subtitle">{words(props.subtitle)}</div> : null}
  </div>
);

const TextContent: Renderer = ({ props }) => (
  <p className="cl-conv-ui__text" data-size={props.size === "small" || props.size === "large" ? props.size : undefined}>
    <InlineText text={words(props.text)} />
  </p>
);

const Callout: Renderer = ({ props }) => (
  <div className="cl-conv-ui__callout" role="note" data-variant={typeof props.variant === "string" ? props.variant : "info"}>
    <div className="cl-conv-ui__callout-title"><InlineText text={words(props.title)} /></div>
    {props.description ? <div className="cl-conv-ui__callout-text"><InlineText text={words(props.description)} /></div> : null}
  </div>
);

const Stat: Renderer = ({ props }) => (
  <div className="cl-conv-ui__stat" data-accent={colourName(props.color)}>
    <div className="cl-conv-ui__stat-label">{words(props.label)}</div>
    <div className="cl-conv-ui__stat-value">{words(props.value)}</div>
  </div>
);

const Separator: Renderer = () => <hr className="cl-conv-ui__separator" />;

const Stack: Renderer = ({ props, renderNode }) => (
  <div className="cl-conv-ui__stack" data-direction={props.direction === "row" ? "row" : "column"}>
    {renderNode(props.children)}
  </div>
);

const List: Renderer = ({ props, renderNode }) => {
  const Tag = props.ordered === true ? "ol" : "ul";
  return <Tag className="cl-conv-ui__list">{renderNode(props.items)}</Tag>;
};

const ListItem: Renderer = ({ props }) => {
  const block = useContext(BlockContext);
  const trigger = useTriggerAction();
  const formName = useFormName();
  const title = words(props.title);
  const pressable = props.action !== undefined && props.action !== null;
  const body = (
    <>
      <span className="cl-conv-ui__row-title"><InlineText text={title} links={!pressable} /></span>
      {props.subtitle ? <span className="cl-conv-ui__row-subtitle"><InlineText text={words(props.subtitle)} links={!pressable} /></span> : null}
    </>
  );
  if (props.action === undefined || props.action === null) return <li className="cl-conv-ui__row">{body}</li>;
  const to = destination(props.action, title);
  const allowed = sends(props.action) ? block.canSend : opens(props.action) ? block.canOpen && to !== undefined : true;
  const disabled = block.live || title === "" || !allowed;
  return (
    <li className="cl-conv-ui__row">
      <button type="button" className="cl-conv-ui__row-button" disabled={disabled} {...(to ? { title: to.url } : {})} onClick={(e) => block.press(e, title, () => trigger(title, formName, props.action))}>
        {body}
        <Host host={to?.host} />
      </button>
    </li>
  );
};

const Table: Renderer = ({ props }) => {
  const headers = Array.isArray(props.headers) ? props.headers.map(words) : [];
  const rows = Array.isArray(props.rows) ? props.rows.filter(Array.isArray) : [];
  // A column whose every body cell is a number has its header aligned like them; no rows, or any other cell, keeps it on the left.
  const numeric = (i: number) => rows.length > 0 && rows.every((row: unknown[]) => typeof row[i] === "number");
  return (
    <div className="cl-conv-ui__table">
      <table>
        {headers.length > 0 ? (
          <thead>
            <tr>
              {headers.map((h: string, i: number) => (
                <th key={i} scope="col" data-number={numeric(i) || undefined}>{h}</th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map((row: unknown[], r: number) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c} data-number={typeof cell === "number" || undefined}>{typeof cell === "string" ? <InlineText text={cell} /> : words(cell)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

// ─── Charts ─────────────────────────────────────────────────────────────────

function seriesOf(v: unknown): ChartSeries[] {
  return elements(v).map((s) => ({
    name: words(s.props.name),
    values: Array.isArray(s.props.values) ? s.props.values.map((n) => (typeof n === "number" ? n : Number.NaN)) : [],
    ...(colourName(s.props.color) !== undefined ? { color: colourName(s.props.color)! } : {}),
  }));
}

const chart = (kind: "bar" | "line"): Renderer =>
  ({ props }) => (
    <Chart kind={kind} labels={Array.isArray(props.labels) ? props.labels.map(words) : []} series={seriesOf(props.series)} {...(props.title ? { title: words(props.title) } : {})} />
  );

/** A Series only shows inside a chart, which reads it as data. */
const Series: Renderer = () => null;

// ─── Buttons and forms ──────────────────────────────────────────────────────

const Button: Renderer = ({ props }) => {
  const block = useContext(BlockContext);
  const form = useContext(FormContext);
  const trigger = useTriggerAction();
  const formName = useFormName();
  const label = words(props.label);
  const action = props.action;
  const to = destination(action, label);
  // A button whose only action is a link the app won't open does nothing: it is off.
  const allowed = sends(action) ? block.canSend : opens(action) ? block.canOpen && to !== undefined : true;
  const variant = props.variant === "primary" || props.variant === "secondary" ? props.variant : form?.buttons === 1 ? "primary" : "secondary";
  return (
    <button
      type="button"
      className="cl-conv-ui__button"
      data-variant={variant}
      data-accent={colourName(props.color)}
      disabled={block.live || label === "" || !allowed}
      {...(to ? { title: to.url } : {})}
      onClick={(e) => block.press(e, messageFor(label, form), () => trigger(label, formName, action))}
    >
      {label}
      <Host host={to?.host} />
    </button>
  );
};

const Buttons: Renderer = ({ props, renderNode }) => <div className="cl-conv-ui__buttons">{renderNode(props.buttons)}</div>;

/** Option is read by its group as data. */
const Option: Renderer = () => null;

const Form: Renderer = ({ props, renderNode }) => {
  const name = words(props.name) || "form";
  const fields = useRef(new Map<string, { label: string; read: () => string }>());
  const count = isElement(props.buttons) ? elements(props.buttons.props.buttons).length : 0;
  const api = useMemo<FormApi>(
    () => ({
      register(field, label, read) {
        const entry = { label, read };
        fields.current.set(field, entry);
        return () => {
          if (fields.current.get(field) === entry) fields.current.delete(field);
        };
      },
      lines: () =>
        [...fields.current.values()].flatMap(({ label, read }) => {
          const value = read();
          return value === "" ? [] : [`${label}: ${value}`];
        }),
      buttons: count,
    }),
    [count],
  );
  return (
    <FormNameContext.Provider value={name}>
      <FormContext.Provider value={api}>
        <div className="cl-conv-ui__form" role="form" aria-label={name}>
          <div className="cl-conv-ui__fields">{renderNode(props.fields)}</div>
          {renderNode(props.buttons)}
        </div>
      </FormContext.Provider>
    </FormNameContext.Provider>
  );
};

const FormControl: Renderer = ({ props, renderNode }) => {
  const id = useId();
  const label = words(props.label);
  const input = isElement(props.input) ? props.input : undefined;
  const grouped = input?.typeName === "Segments" || input?.typeName === "RadioGroup" || input?.typeName === "CheckBoxGroup";
  const naming = useMemo(() => ({ label, id }), [label, id]);
  return (
    <div className="cl-conv-ui__field">
      {grouped ? (
        <div className="cl-conv-ui__label" id={`${id}-label`}>{label}</div>
      ) : (
        <label className="cl-conv-ui__label" htmlFor={id}>{label}</label>
      )}
      <FieldLabel.Provider value={naming}>{renderNode(props.input)}</FieldLabel.Provider>
      {props.hint ? <div className="cl-conv-ui__hint">{words(props.hint)}</div> : null}
    </div>
  );
};

const Input: Renderer = ({ props }) => {
  const block = useContext(BlockContext);
  const name = words(props.name) || "field";
  const numeric = props.type === "number";
  const field = useStateField(name, props.value);
  const value = field.value as unknown;
  useField(name, () => words(value));
  const naming = useNaming(name, words(props.placeholder));
  return (
    <input
      {...naming}
      className="cl-conv-ui__input"
      type={props.type === "email" || numeric ? props.type : "text"}
      name={name}
      placeholder={words(props.placeholder)}
      value={typeof value === "string" || typeof value === "number" ? value : ""}
      disabled={block.live}
      onChange={(e: ChangeEvent<HTMLInputElement>) => {
        const raw = e.target.value;
        (field.setValue as (v: unknown) => void)(numeric ? (raw === "" || !Number.isFinite(Number(raw)) ? raw : Number(raw)) : raw);
      }}
    />
  );
};

const TextArea: Renderer = ({ props }) => {
  const block = useContext(BlockContext);
  const name = words(props.name) || "field";
  const field = useStateField(name, props.value);
  const value = field.value as unknown;
  useField(name, () => words(value));
  const naming = useNaming(name, words(props.placeholder));
  return (
    <textarea
      {...naming}
      className="cl-conv-ui__input"
      name={name}
      rows={3}
      placeholder={words(props.placeholder)}
      value={typeof value === "string" ? value : ""}
      disabled={block.live}
      onChange={(e) => (field.setValue as (v: unknown) => void)(e.target.value)}
    />
  );
};

const Select: Renderer = ({ props }) => {
  const block = useContext(BlockContext);
  const name = words(props.name) || "field";
  const list = options(props.options);
  const field = useStateField(name, props.value);
  const value = typeof field.value === "string" ? field.value : "";
  useField(name, () => list.find((o) => o.value === value)?.label ?? value);
  const naming = useNaming(name, words(props.placeholder));
  return (
    <select {...naming} className="cl-conv-ui__input" name={name} value={value} disabled={block.live} onChange={(e) => (field.setValue as (v: unknown) => void)(e.target.value)}>
      <option value="" disabled>{words(props.placeholder) || UI.selectPlaceholder}</option>
      {list.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
};

const RadioGroup: Renderer = ({ props }) => {
  const block = useContext(BlockContext);
  const label = useContext(FieldLabel);
  const group = useId();
  const name = words(props.name) || "field";
  const list = options(props.options);
  const field = useStateField(name, props.value);
  const value = typeof field.value === "string" ? field.value : "";
  useField(name, () => list.find((o) => o.value === value)?.label ?? value);
  return (
    <div className="cl-conv-ui__choices" role="radiogroup" {...(label ? { "aria-labelledby": `${label.id}-label` } : { "aria-label": name })}>
      {list.map((o) => (
        <label key={o.value} className="cl-conv-ui__choice">
          <input type="radio" name={group} value={o.value} checked={value === o.value} disabled={block.live} onChange={() => (field.setValue as (v: unknown) => void)(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
};

const CheckBoxGroup: Renderer = ({ props }) => {
  const block = useContext(BlockContext);
  const label = useContext(FieldLabel);
  const name = words(props.name) || "field";
  const list = options(props.options);
  const field = useStateField(name, props.value);
  const ticked: string[] = Array.isArray(field.value) ? (field.value as unknown[]).filter((v): v is string => typeof v === "string") : [];
  useField(name, () => list.filter((o) => ticked.includes(o.value)).map((o) => o.label).join(", "));
  return (
    <div className="cl-conv-ui__choices" role="group" {...(label ? { "aria-labelledby": `${label.id}-label` } : { "aria-label": name })}>
      {list.map((o) => (
        <label key={o.value} className="cl-conv-ui__choice">
          <input
            type="checkbox"
            value={o.value}
            checked={ticked.includes(o.value)}
            disabled={block.live}
            onChange={(e) => (field.setValue as (v: unknown) => void)(e.target.checked ? [...ticked.filter((t) => t !== o.value), o.value] : ticked.filter((t) => t !== o.value))}
          />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
};

const Slider: Renderer = ({ props }) => {
  const block = useContext(BlockContext);
  const name = words(props.name) || "field";
  const min = typeof props.min === "number" ? props.min : 0;
  const max = typeof props.max === "number" && props.max > min ? props.max : min + 100;
  const step = typeof props.step === "number" && props.step > 0 ? props.step : 1;
  const field = useStateField(name, props.value);
  const value = typeof field.value === "number" ? field.value : min;
  useField(name, () => words(value));
  const naming = useNaming(name);
  return (
    <div className="cl-conv-ui__slider">
      <input {...naming} type="range" className="cl-conv-ui__range" data-fill={max > min ? Math.max(0, Math.min(100, 100 * (value - min) / (max - min))) : 0} name={name} min={min} max={max} step={step} value={value} disabled={block.live} onChange={(e) => (field.setValue as (v: unknown) => void)(Number(e.target.value))} />
      <output className="cl-conv-ui__slider-value" htmlFor={naming.id}>{words(value)}</output>
    </div>
  );
};

/** Each component's renderer, by the catalogue's names. */
export const RENDERERS: Record<string, Renderer> = {
  Card,
  CardHeader,
  TextContent,
  Callout,
  Stat,
  Separator,
  Stack,
  List,
  ListItem,
  Table,
  BarChart: chart("bar"),
  LineChart: chart("line"),
  Series,
  Button,
  Buttons,
  Form,
  FormControl,
  Input,
  TextArea,
  Select,
  RadioGroup,
  CheckBoxGroup,
  Option,
  Slider,
};
