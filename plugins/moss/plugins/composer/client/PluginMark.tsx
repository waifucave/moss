// A plugin's own small picture, as the app has it (`/_icon/<id>`: a raster image or nothing); without one its first letter.
import { useState } from "react";

export function PluginMark({ id, name }: { id: string; name: string }) {
  const [none, setNone] = useState(false);
  return none ? <span className="cl-composer__plugin-mark" aria-hidden="true">{[...name.trim()][0]?.toUpperCase() ?? ""}</span>
    : <img className="cl-composer__plugin-mark" src={`/_icon/${encodeURIComponent(id)}`} alt="" onError={() => setNone(true)} />;
}
