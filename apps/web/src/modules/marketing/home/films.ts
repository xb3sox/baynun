import abaya from "../../../assets/home/abaya.webp";
import coffee from "../../../assets/home/coffee.webp";
import flowers from "../../../assets/home/flowers.webp";
import salon from "../../../assets/home/salon.webp";

import type { StaticImageData } from "next/image";
import type { CSSProperties } from "react";

export type FilmId = "abaya" | "coffee" | "flowers" | "salon";

export interface FilmFile {
  readonly src: string;
  readonly type: string;
}

export interface Film {
  readonly id: FilmId;
  readonly poster: StaticImageData;
  /** In order of choice: the WebM is smaller, the MP4 is for older Safari. */
  readonly files: readonly FilmFile[];
  /** Where the picture's subject is: closed, open, and on a phone. */
  readonly focus: CSSProperties;
}

const focus = (closed: number, open: string, phone: string) =>
  ({ "--cx": closed, "--y": open, "--px": phone }) as CSSProperties;

const files = (mp4: URL, webm: URL): FilmFile[] => [
  { src: webm.toString(), type: "video/webm; codecs=vp9" },
  { src: mp4.toString(), type: "video/mp4" },
];

/** The four example shops in the opening. */
export const FILMS: readonly Film[] = [
  {
    id: "abaya",
    poster: abaya,
    focus: focus(0.78, "50%", "81%"),
    files: files(
      new URL("../../../assets/home/abaya.mp4", import.meta.url),
      new URL("../../../assets/home/abaya.webm", import.meta.url),
    ),
  },
  {
    id: "coffee",
    poster: coffee,
    focus: focus(0.64, "32%", "55%"),
    files: files(
      new URL("../../../assets/home/coffee.mp4", import.meta.url),
      new URL("../../../assets/home/coffee.webm", import.meta.url),
    ),
  },
  {
    id: "flowers",
    poster: flowers,
    focus: focus(0.52, "46%", "66%"),
    files: files(
      new URL("../../../assets/home/flowers.mp4", import.meta.url),
      new URL("../../../assets/home/flowers.webm", import.meta.url),
    ),
  },
  {
    id: "salon",
    poster: salon,
    focus: focus(0.46, "30%", "46%"),
    files: files(
      new URL("../../../assets/home/salon.mp4", import.meta.url),
      new URL("../../../assets/home/salon.webm", import.meta.url),
    ),
  },
];
