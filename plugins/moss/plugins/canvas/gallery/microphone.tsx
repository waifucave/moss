// The microphone's button for sample windows: the voice plugin's own shape, with nothing behind it.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";

export function SampleMicrophone() {
  return (
    <span className="cl-voice-talk" data-voice-talk="idle">
      <button type="button" className="cl-voice-talk__button" aria-label="Dictate" style={{ display: "inline-grid", placeItems: "center", width: 28, height: 28, border: 0, background: "none" }}>
        <MossIcon name="microphone" size={18} />
      </button>
    </span>
  );
}
