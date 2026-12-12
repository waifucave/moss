// The `settings.section` entry: it reads this computer's row through the plugin API (`computers.read`) and shows its `command`.
import { usePluginApi, useT } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState, type ReactElement } from "react";
import { DelegationView } from "../src/DelegationView";
import { setTranslator, type Translator } from "../src/strings";

export function DelegationSection(_: Record<string, unknown>): ReactElement {
  const api = usePluginApi();
  setTranslator(useT() as unknown as Translator);
  const [command, setCommand] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void api.computers?.list?.().then((all) => { if (live) setCommand(all.find((c) => c.link === "self")?.command); }, () => undefined);
    return () => { live = false; };
  }, [api]);
  return <DelegationView command={command} />;
}
