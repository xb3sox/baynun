// From the repo root: node apps/web/scripts/edit-product-video.ts [15|30|loop|loop-dark]
// Requires the corresponding local take and FFmpeg. Social cuts need libass and Tahoma.
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const raw = "apps/web/.playwright/product-video";
const review = `${raw}/review`;
const media = "apps/web/public/media";
const wide = `${raw}/wide/1797903757602/page@3f665e05d876baf24a5f2e4a7943477b.webm`;
const darkWide = `${raw}/wide/1797917333167/page@835d7e368493ae7d97bb4861fac428f6.webm`;
const portrait = `${raw}/portrait/1797905310669/page@13b289a191704c4f0a2eebf206741ce8.webm`;
const fps = 20;

function ffmpeg(...args: string[]) {
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args], {
    cwd: root,
    stdio: "inherit",
  });
}

// Frame numbers refer to the normalized 20 fps timeline. Extend clean holds
// before the action so the last frames still show the actual button press.
interface Shot {
  first: number;
  last?: number;
  seconds: number;
  crop: string;
}

function timeline(shots: Shot[], vertical = false, padding = "0xf6f3eb") {
  const labels = shots.map((_, i) => `[s${i}]`);
  const clips = shots.map(({ first, last = first, seconds, crop }, i) => {
    const hold = Math.round(seconds * fps) - (last - first + 1);
    if (hold < 0) throw new Error(`Shot ${i} exceeds its slot`);
    const fit = vertical
      ? "pad=1080:1370:0:(oh-ih)/2:0xf6f3eb,pad=1080:1920:0:0:0x17164a"
      : `scale=960:540:force_original_aspect_ratio=decrease:flags=lanczos,pad=960:540:(ow-iw)/2:(oh-ih)/2:${padding}`;
    const source = `[0:v]fps=${fps},trim=start_frame=${first}:end_frame=${last + 1},setpts=PTS-STARTPTS,crop=${crop}`;
    return `${source},${fit},setsar=1,tpad=start_mode=clone:start=${hold}${labels[i]}`;
  });
  const frames = shots.reduce((sum, shot) => sum + shot.seconds * fps, 0);
  return [
    ...clips,
    `${labels.join("")}concat=n=${shots.length}:v=1:a=0,settb=1/${fps},setpts=N,fps=${fps},tpad=stop_mode=clone:stop=1,trim=end_frame=${frames}`,
  ].join(";");
}

function websiteLoop(dark: boolean) {
  const opening = { first: 24, crop: "1440:810:0:0" };
  const submit = dark ? 107 : 82;
  return timeline(
    [
      { ...opening, seconds: 0.7 },
      {
        first: submit - 22,
        last: submit,
        seconds: 3.3,
        crop: "800:450:192:348",
      },
      { first: dark ? 148 : 105, seconds: 2.8, crop: "800:450:192:276" },
      { first: dark ? 225 : 235, seconds: 1.2, crop: "800:450:370:294" },
      { first: dark ? 270 : 285, seconds: 2.5, crop: "800:478:372:332" },
      { first: dark ? 282 : 300, seconds: 0.5, crop: "1168:656:8:128" },
      { first: 340, seconds: 1.6, crop: "608:342:560:246" },
      { first: 340, seconds: 2.4, crop: "1168:656:8:128" },
      { first: dark ? 430 : 470, seconds: 1.9, crop: "784:442:8:64" },
      { first: dark ? 515 : 530, seconds: 0.9, crop: "784:420:8:64" },
      { first: 600, seconds: 2, crop: "784:422:8:334" },
      { ...opening, seconds: 0.2 },
    ],
    false,
    dark ? "0x141416" : undefined,
  );
}

function social(length: 15 | 30) {
  const short = length === 15;
  const stem = `docs/design/product-video-${length}`;
  const edit = timeline(
    [
      { first: 24, seconds: 0.7, crop: "1080:1200:0:0" },
      { first: 60, seconds: short ? 1.5 : 3.1, crop: "1080:1100:0:790" },
      {
        first: 100,
        last: 105,
        seconds: short ? 0.8 : 1.2,
        crop: "1080:1370:0:526",
      },
      { first: 128, seconds: short ? 2.2 : 3.6, crop: "1080:1120:0:534" },
      { first: 265, seconds: short ? 0.8 : 1.4, crop: "1080:1160:0:630" },
      { first: 300, seconds: short ? 1.5 : 4, crop: "1080:1270:0:650" },
      { first: 350, seconds: short ? 1.5 : 4, crop: "1080:1000:0:490" },
      { first: 450, seconds: short ? 2 : 4, crop: "1080:1370:0:0" },
      { first: 520, seconds: short ? 1.5 : 4, crop: "1080:1370:0:144" },
      // Staff status, then the composer after the takeover toast clears.
      { first: 580, seconds: short ? 0.6 : 1, crop: "1080:1310:0:144" },
      {
        first: 587,
        last: short ? 603 : 618,
        seconds: short ? 0.85 : 1.6,
        crop: "1080:1180:0:740",
      },
      { first: 650, seconds: short ? 1.05 : 1.4, crop: "1080:870:0:704" },
    ],
    true,
  );
  const style =
    "FontName=Tahoma,FontSize=10,Bold=1,Outline=0,Shadow=0,MarginV=48,MarginL=12,MarginR=12";
  ffmpeg(
    "-i",
    portrait,
    "-filter_complex",
    `${edit},subtitles=${stem}.ar.srt:force_style='${style}'`,
    ...h264,
    "-crf",
    "17",
    `${stem}.mp4`,
  );
  sheet(`${stem}.mp4`, length, "270:480", "5x3", length / 15);
}

function sheet(
  input: string,
  name: string | number,
  size: string,
  grid: string,
  interval: number,
) {
  ffmpeg(
    "-i",
    input,
    "-vf",
    `fps=1/${interval},scale=${size},tile=${grid}:padding=4`,
    "-frames:v",
    "1",
    `${review}/final-${name}.png`,
  );
}

const h264 = [
  "-an",
  "-c:v",
  "libx264",
  "-preset",
  "slow",
  "-pix_fmt",
  "yuv420p",
  "-movflags",
  "+faststart",
];
for (const dir of [review, media])
  mkdirSync(`${root}/${dir}`, { recursive: true });
function website(dark = false) {
  const demo = `${media}/product-demo${dark ? "-dark" : ""}`;
  const loop = websiteLoop(dark);
  for (const ext of ["mp4", "webm"]) {
    const codec =
      ext === "mp4" ? h264 : ["-an", "-c:v", "libvpx-vp9", "-cpu-used", "2"];
    const output = `${demo}.${ext}`;
    ffmpeg(
      "-i",
      dark ? darkWide : wide,
      "-filter_complex",
      loop,
      ...codec,
      "-crf",
      ext === "mp4" ? (dark ? "19" : "18") : "22",
      "-b:v",
      "0",
      output,
    );
  }
  ffmpeg(
    "-ss",
    "13",
    "-i",
    `${demo}.mp4`,
    "-frames:v",
    "1",
    "-quality",
    "94",
    `${demo}.webp`,
  );
  sheet(`${demo}.mp4`, dark ? "loop-dark" : "loop", "480:270", "4x5", 1);
  for (const ext of ["mp4", "webm", "webp"]) {
    if (statSync(`${root}/${demo}.${ext}`).size >= 400_000)
      throw new Error(`${ext} over budget`);
  }
}

const target = process.argv[2];
if (target === undefined || target === "loop") website();
if (target === "loop-dark") website(true);
if (target === undefined || target === "15") social(15);
if (target === undefined || target === "30") social(30);
