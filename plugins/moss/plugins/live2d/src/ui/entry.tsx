// The avatar plugin's renderer spot entry (key `live2d`): the spot's props (the figure's name, its model file as a URL,
// the format) with whether it speaks and the speech feed, to the drawing.

import type { ReactElement } from "react";
import type { SpeechFeed } from "@waifucave/moss-plugin-sdk/ui";
import type { FigureControl } from "./figure-cues";
import { readFace } from "./framing";
import { Live2dAvatar } from "./Live2dAvatar";

export interface AvatarSpotProps {
  /** Who the figure is, for its label. */
  name?: string;
  file: string;
  format: string;
  speaking: boolean;
  speech?: SpeechFeed;
  /** The avatar plugin's link (the entry adds it): cues in, the model's names and the figure's box out. */
  control?: FigureControl;
  /** Asked for the figure's shape as well (`setShape`). */
  shape?: boolean;
  /** Fewer pictures a second than its own, for a small figure. */
  maxFps?: { quiet: number; speaking: number; calm?: number; typing?: number };
  /** The most its textures may take of the graphics memory, in MiB (16 to 256; 256 without it). */
  textureBudget?: number;
  /** The person asked for less motion: it stands still, with its expression and its blink. */
  reducedMotion?: boolean;
  /** Asked for a picture of itself, that many pixels a side (`setPicture`). */
  picture?: number;
  /** Where its pack says its face is (`FacePlace`). */
  face?: unknown;
}

export interface Live2dEntryProps {
  props: AvatarSpotProps;
  tokens?: Readonly<Record<string, unknown>>;
  entry?: { pluginId: string; id: string; spot: string; key?: string };
}

export function Live2dAvatarEntry({ props }: Live2dEntryProps): ReactElement {
  const name = props.name ?? "", face = readFace(props.face);
  return <Live2dAvatar src={props.file} name={name} speech={props.speech ?? null} {...(props.control ? { control: props.control } : {})} {...(props.shape === true ? { shape: true } : {})} {...(props.maxFps !== undefined ? { maxFps: props.maxFps } : {})}
    {...(props.reducedMotion === true ? { reducedMotion: true } : {})} {...(typeof props.textureBudget === "number" ? { textureBudget: props.textureBudget } : {})} {...(typeof props.picture === "number" ? { picture: props.picture } : {})} {...(face !== undefined ? { face } : {})} />;
}
