// A dictation cut into phrases as it is spoken: each is written down at its pause, so the words appear while the person goes on, and no recording has to end
// after a minute. It looks at loudness alone (16 kHz 16-bit mono PCM in, in pieces of any size); what a phrase means is the recogniser's business.

const RATE = 16_000;
/** 20 ms. */
const FRAME = (RATE / 50) * 2;
/** Kept from before the first loud frame, so a soft first sound isn't cut off: 300 ms. */
const LEAD = 15;
/** This much quiet ends a phrase: 700 ms. */
const PAUSE = 35;
/** Loud for this long before a phrase begins (a click of the mouse isn't one): 60 ms. */
const SURE = 3;
/** A phrase nobody pauses in is cut here: 50 s, inside the minute a recording may last. */
const LONGEST = 50 * 50;
/** A voice dips to nearly nothing within this; what doesn't is a hum: 4 s. */
const HUM = 4 * 50;
/** The least a voice is, in a silent room (of 1). */
const LEAST = 0.008;

export interface PhraseSink {
  /** A phrase begins; what it holds comes with `piece`. */
  begin(): void;
  piece(pcm: Uint8Array): void;
  /** It ended, at a pause or because the dictation did. */
  end(): void;
}

function loudness(frame: Uint8Array): number {
  const v = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  let sum = 0;
  for (let i = 0; i + 1 < frame.byteLength; i += 2) sum += (v.getInt16(i, true) / 0x8000) ** 2;
  return Math.sqrt(sum / (frame.byteLength / 2));
}

export class Phrases {
  #rest = new Uint8Array(0);
  /** The room's own noise, followed slowly. */
  #room = 0.003;
  /** The quietest of the last seconds while someone speaks: a fan that starts mid-phrase becomes the room. */
  #least = 1;
  #lead: Uint8Array[] = [];
  #loud = 0;
  #quiet = 0;
  #long = 0;
  #speaking = false;
  /** How long nothing has been said, in milliseconds. */
  silence = 0;
  constructor(private readonly to: PhraseSink) {}

  push(pcm: Uint8Array): void {
    const all = new Uint8Array(this.#rest.length + pcm.length);
    all.set(this.#rest);
    all.set(pcm, this.#rest.length);
    let at = 0;
    for (; at + FRAME <= all.length; at += FRAME) this.#frame(all.slice(at, at + FRAME));
    this.#rest = all.slice(at);
  }

  /** The dictation ended: so does the phrase it is in. */
  finish(): void {
    if (!this.#speaking) return;
    if (this.#rest.length > 1) this.to.piece(this.#rest.slice(0, this.#rest.length & ~1));
    this.#rest = new Uint8Array(0);
    this.#end();
  }

  #frame(f: Uint8Array): void {
    const l = loudness(f);
    const voice = l > Math.max(LEAST, this.#room * 3);
    if (!this.#speaking) {
      if (!voice) this.#room += (l - this.#room) * 0.05;
      this.silence += 20;
      this.#lead.push(f);
      if (this.#lead.length > LEAD) this.#lead.shift();
      this.#loud = voice ? this.#loud + 1 : 0;
      if (this.#loud < SURE) return;
      this.#speaking = true;
      this.silence = this.#quiet = this.#long = 0;
      this.#least = 1;
      this.to.begin();
      for (const x of this.#lead) this.to.piece(x);
      this.#lead = [];
      return;
    }
    this.to.piece(f);
    this.#long++;
    this.#quiet = voice ? 0 : this.#quiet + 1;
    this.#least = Math.min(this.#least, l);
    if (this.#long % HUM === 0) {
      this.#room = Math.max(this.#room, this.#least);
      this.#least = 1;
    }
    if (this.#quiet >= PAUSE || this.#long >= LONGEST) this.#end();
  }

  #end(): void {
    this.#speaking = false;
    this.#loud = 0;
    this.#lead = [];
    this.to.end();
  }
}
