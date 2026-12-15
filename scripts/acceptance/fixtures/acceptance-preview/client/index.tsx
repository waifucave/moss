import { useEffect, useState } from "react";
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
// The acceptance run's `file.preview` filler: it gets the spot's props (the file's path and media type) as `props` and draws the
// file's name and type, nothing else. TSX importing React and the UI SDK.
export function ImagePreview({ props }: { props: { path: string; mediaType: string } }) {
  const name = props.path.split("/").at(-1) ?? props.path;
  return (
    <div data-acceptance-preview="main" data-media-type={props.mediaType}>
      {name} ({props.mediaType})
    </div>
  );
}

// The `file.open` filler: the spot's props are the file's path and extension; it draws the way in the Files panel offers for a file
// type with no preview. A press opens the plugin's own panel (`shell.control`) and leaves the file's path where the panel reads it
// (the plugin's own page storage, and a channel for a panel already open). TSX importing React and the UI SDK.
const CHANNEL = "acceptance-open-with";

export function OpenInPanel({ props }: { props: { path: string; extension: string } }) {
  const api = usePluginApi();
  const press = () => {
    try {
      localStorage.setItem(CHANNEL, props.path);
      new BroadcastChannel(CHANNEL).postMessage(props.path);
    } catch {
      /* the panel then shows nothing for the file */
    }
    void api.shell?.openPanel?.("acceptance-panel");
  };
  return (
    <button type="button" data-acceptance-open={props.extension} data-path={props.path} onClick={press}>
      Open in Acceptance panel
    </button>
  );
}

/** The plugin's own panel: names the file it was opened with. */
export function AcceptancePanel() {
  const [path, setPath] = useState<string>(() => {
    try {
      return localStorage.getItem(CHANNEL) ?? "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (e) => setPath(String(e.data));
    return () => channel.close();
  }, []);
  return <div data-acceptance-panel="main">{path === "" ? "No file" : `Opened ${path}`}</div>;
}
