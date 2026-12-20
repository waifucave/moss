// The shared scenes with inert examples. The acceptance setup unit captures the live
// guides (including their real provider controls) in both Electron apps.
import { useEffect, useRef } from "react";
import { levels, paths, reactionFor, sunrise, type Product } from "@waifucave/moss-plugin-sdk/daybreak";
import type { Story } from "./story";

function GuidePicture({ product, step, title, action }: { product: Product; step: string; title: string; action: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => sunrise(box.current!, product, reactionFor(step), true), [product, step]);
  const options = step === "level" ? levels : step === "providers" ? paths : [];
  return <section className="setup day-guide day-example">
    <div className="day-illustration" ref={box} />
    <div className="setup__card">
      <span className="day-tag">{product} · {step}</span>
      <h1>{title}</h1>
      {step === "inherit" && <p>Both apps share sign-ins, a default model, an approval level and paired devices.</p>}
      {step === "join" && <p>Bots, eligible keys and supported sign-ins sync. Folders, agents and approval levels stay on each environment.</p>}
      {step === "model" && <button className="day-choice">Local model<small>This computer · Change</small></button>}
      {step === "project" && <><button className="day-choice">Choose a trusted folder</button><button className="day-choice">Built-in agent</button></>}
      {options.map(([id,label,hint]) => <button key={id} className="day-choice" aria-pressed={id === "ask-risky"}>{label}<small>{hint}</small></button>)}
      <button className="day-primary day-choice">{action}</button>
      <button className="day-choice">Skip</button>
    </div>
  </section>;
}

export const guideStories: Story[] = (["MOSS", "MOSS Code"] as const).flatMap(product => {
  const code = product === "MOSS Code";
  const examples: [string, string, string][] = [
    ["welcome", code ? "I’m your first shard." : "Hi, I’m MOSS.", "Get started"],
    ["providers", "What powers replies?", "Next"],
    ["model", "Your default model", "Use this model"],
    ["level", "When should I ask?", "Continue"],
    ["inherit", "Welcome to " + product, code ? "Meet your shard" : "Meet your bot"],
    ["join", "Join your environments", "Join"],
    code ? ["shard", "Make your shard", "Keep this one"] : ["done", "I’m MOSS.", "Talk to MOSS"],
  ];
  if (code) examples.push(["project", "Where shall we work?", "Start session"]);
  return examples.map(([step, title, action]) => ({
    id: `daybreak/${code ? "code" : "bot"}-${step}`, title: product + " · " + title,
    width: 900, height: 610, subject: [".day-art", ".day-choice"],
    render: () => <GuidePicture {...{ product, step, title, action }} />,
  }));
});
