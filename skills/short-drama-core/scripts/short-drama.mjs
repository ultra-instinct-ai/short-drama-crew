#!/usr/bin/env node
// short-drama — deterministic tooling for the WJI short-drama pipeline.
// Zero dependencies; Node >= 20. Every rule that can be checked by code lives
// here as a gate so the agent loops until green instead of trusting itself.
//
//   init <dir> --title … --episodes N --minutes M --genre G [--ratio 9:16]
//            [--video h3|seedance|seedance2|seedance2fast|wan]   (decides the segment length — see VIDEO_MODELS)
//            [--resolution 480P|…] [--accent "台灣口音國語"] [--style photoreal|realistic|ghibli]
//            [--references sheets|storyboard|keyframes] [--storyboard-style sketch|photo] [--storyboard-faces block|show] [--keyframe-chain previous|none] [--extend off|on] [--duration auto|fixed] [--look "shallow depth of field"] [--lang zh] [--adapt 原創]
//            [--cinematography low-key|sweet-romance|period-nostalgia|costume-idol|costume-dark|scifi-hard|scifi-soft|horror|costume-horror|apocalypse|none]
//                                                                      (lighting & composition — see CINEMATOGRAPHY_PRESETS; picked from the genre when omitted)
//            [--action gun-fu|hk-kungfu|wuxia-fantasy|historical-realist|bullet-time|superhero|street-brawl|car-chase|horror-struggle|zombie-horde|none]
//            [--violence blood|implied]                              (how fights are cut — see ACTION_STYLES)
//            [--grammar drama|action|faceslap|comedy|horror] [--comedy slapstick|deadpan|romcom|none]
//                                                                      (the default segment grammar and the comedy style — see GRAMMARS)
//            [--composition standard|art-first]                      (艺术优先 framing in any genre — see COMPOSITION_STYLES)
//            [--top-view off|on]                                      (top-view plan: an overhead photo per scene with marks per segment — top-view-plan.md)
//            [--footage cinema|dv]                                   (dv: found footage — the camcorder kit and look phrase, see DV_KIT)
//            [--horror-style dread|jump]                              (slow-burn or jump-scare horror — see HORROR_STYLES; read from the genre)
//            [--story revenge,sweet,mystery,comedy,angst,family,palace,cultivation,scifi,horror]
//                                                                      (how the story is written — see STORY_GENRES; read from the genre when omitted)
//            [--market mainland|overseas]                            (mainland holds the supernatural to a rational explanation)
//            [--format short|medium|movie]                            (短剧 1–3 min, 中剧 4–15 min, 电影 in ~5-minute parts — see FORMATS)
//            [--register 台湾国语]                                      (语体 — decides how lines are written and the accent spoken)
//            [--foreground low|medium|high]                             (the most cuts that may shoot past a foreground — see FOREGROUND_LEVELS)
//            [--image-lang en|zh]                                       (language of the character / scene / prop image prompts)
//   validate <project> [--stage outline|characters|art|script|storyboard] [--ep 1-3]
//   checkup  <project> [--stage …] [--ep …]            every gate with ✓/✗, exit 0
//   seed     <project> script --ep N [--force]        episodes/E0N.json skeleton from the outline
//   seed     <project> dialogue --ep N [--force]      对白校对 record from the current lines (filled rows for unchanged lines are kept)
//   apply    <project> dialogue --ep N               write the reviewed lines (and deliveries) back into the script
//   seed     <project> storyboard --ep N [--force]    beat worksheet, visual-plan worksheet + empty segments from the script
//   render   <project> outline | guideline | character C01 | scene S01 | prop P01 | script --ep N | dialogue --ep N | segment E01-01
//   prompt   <project> segment E01-01                 derived video-prompt skeleton + keyframe / storyboard-grid reference plan
//   prompt   <project> edit E01-01 --change "…"     Seedance 2.5 edit prompt for a generated clip
//   topview  <project> segment E01-01 [--image <top-view sheet>] [--out <png>]
//                                                      the top-view overlay (params.topView on): marks + cameras over the sheet, via headless Chrome
//   prompt   <project> voice C01                       the acted sample text for the voice node
//   prompt   <project> image C01|S01|P01 [--asset headshot|sheet|lighting:<state>|view:reverse|view:high|topview|state:<state>|scale] [--json]
//                                                      the image node's prompt, in params.imagePromptLang (+ negative, ratio, reference)
//   prompt   <project> audio E01-01 [--full]          the segment's Seed Audio soundtrack prompt (timecoded ambience / sfx / music, + lines with --full)
//   prompt   <project> score E01 [--fps 24]           the episode's spotting sheet for the post soundtrack (audioTrack post): planned
//                                                      timecodes of scenes, lines, music cues and post sfx, and the ≤360 s Seed Audio sections
//   dashboard <project> [--output dashboard.html] [--force]
//                                                      copy the static dashboard next to the project; it loads project.json
//   manifest <project> [--stage …] [--ep N]           unbound WJI objects, in execution order
//   bind     <project> [--ep N] <path> <value>        write a WJI id back (path segments may be entity ids)
//   slug     <name>

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';

// ── constants ───────────────────────────────────────────────────────────────

export const VERSION = 1;

export const DEFAULT_PARAMS = Object.freeze({
  ratio: '9:16',
  video: 'h3',
  style: 'realistic',
  adaptMode: '原创',
  charsPerSecond: 4.5,
  speechCharsPerSecond: 2.4,
  voiceSampleSeconds: [3, 5],
  actionSeconds: 2.5,
  tolerance: 0.15,
  maxLineChars: 35,
  hookWindow: 3,
  minSegmentSeconds: 5,
  maxSegmentSeconds: 15,
  maxAudioRefs: 3,
  maxVideoRefs: 3,
  videoReferences: 'none',
  // The top-view plan (top-view-plan.md): off unless the project turns it on at setup.
  topView: 'off',
  // What the storyboard grid is drawn as (references: storyboard): a pencil `sketch` or finished `photo` frames.
  storyboardStyle: 'sketch',
  // Keyframes mode: each keyframe also references the one before it (continuity of people and blocking).
  keyframeChain: 'previous',
  // Seedance 2.5 extend: a segment that continues the previous one (same scene or same sequence) is
  // generated as an extension of the previous clip instead of from scratch.
  videoExtend: 'off',
  // Faces in the storyboard grid: covered by a flat grey box (identity comes only from the sheets) or shown.
  storyboardFaces: 'block',
  videoResolution: '720P',
  speechAccent: '',
  // The production's camera package. Every frame prompt names it, so two shots cut together.
  camera: { body: 'ARRI ALEXA Mini LF', lens: 'Zeiss Supreme Prime', aperture: 'T1.5' },
  references: 'sheets',
  humanReferences: true,
  voiceSamples: true,
  videoDuration: 'auto',
  lookPhrase: '',
  lookPhraseZh: '',
  // The lighting and composition rules every cut is held to (CINEMATOGRAPHY_PRESETS). `init` picks
  // one from the genre; a project without the key predates the presets and keeps `none`.
  cinematography: 'none',
  // How fight segments (`segment.action: true`) are cut (ACTION_STYLES), and whether blood may show.
  action: 'none',
  violence: 'blood',
  // The grammar a segment without its own `grammar` is cut in, and the comedy style (COMEDY_STYLES).
  grammar: 'drama',
  comedy: 'none',
  // What the frame is built for (COMPOSITION_STYLES): `standard`, or `art-first` in any genre.
  composition: 'standard',
  // How the story is written (STORY_GENRES): a list, genres combine.
  story: [],
  // What is being made (FORMATS): short 短剧, medium 中剧, movie 电影 in parts.
  format: 'short',
  // Where it is released (MARKETS): mainland holds the supernatural to a rational explanation.
  market: 'mainland',
  // The language of the character / scene / prop image prompts (sheets, headshots, lighting and
  // prop states): `en`, or `zh` when the image model takes Chinese and the crew wants to read them.
  imagePromptLang: 'en',
  minCutSeconds: 2,
  maxCutSeconds: 5,
  maxOnScreen: 3,
  // Screenplay craft: the rhythm a 短剧 episode is held to.
  register: '',
  hookSeconds: 15,
  turnSeconds: 30,
  maxConsecutiveLines: 3,
  minActionRatio: 0.35,
  maxNameCallsPerScene: 2,
  // The 对白校对 pass after the script (`seed dialogue` → fill → `apply dialogue`): `required` blocks the
  // storyboard until every line is reviewed against the 语体 guide; `off` skips it.
  dialogueReview: 'required',
  maxLineWords: 20,
  // Shot language.
  speechLeadSeconds: 0.5,
  subtitles: false,
  maxFrameChars: 900,
  // Where the score lives. `post` (default): the clips carry dialogue, ambience and in-picture sfx but
  // no music — music and sound design cannot carry across separately generated segments, so they are
  // made once over the edited episode, on its timecode. `bed` / `full`: a Seed Audio node per segment.
  audioTrack: 'post',
  // Frame rate the post spotting sheet writes SMPTE timecode at (conform it to the edit's real fps).
  scoreFps: 24,
  // Scene-boundary contrast: last K cuts of scene N vs first K of scene N+1 (gate boundary-contrast).
  boundaryContrastCuts: 2,
  thresholds: { maxLeads: 5, maxSupport: 10, maxFunctional: 10, maxBeatGap: 3, maxProps: 8 },
});

export const TIERS = ['lead', 'support', 'functional'];
export const ADAPT_MODES = ['原创', '忠实', '抽核', '借壳'];
export const VIDEO_MODES = ['h3', 'seedance', 'seedance2', 'seedance2fast', 'wan'];
/**
 * Per-mode video model + the provider's hard limits, read off the backend model forms.
 * `family` picks the prompt dialect (three of the five share Seedance's `@imageN` dialect), `min/maxSegmentSeconds`
 * is the duration range the provider accepts — **it is what decides how long a segment may be, so the
 * plot is cut to the model, not the other way round** — and every one of them takes whole seconds only.
 */
export const VIDEO_MODELS = {
  h3: {
    model: 'minimax-h3-ref', family: 'h3', promptLang: 'en',
    minSegmentSeconds: 5, maxSegmentSeconds: 15, maxRefs: 9, maxAudioRefs: 3, maxVideoRefs: 3, maxRefVideoSeconds: 15, autoDuration: false,
    resolutions: ['480P', '768P', '2K', '4K'],
  },
  seedance: {
    model: 'seedance-2.5-ref', family: 'seedance', promptLang: 'en',
    minSegmentSeconds: 4, maxSegmentSeconds: 30, maxRefs: 30, maxAudioRefs: 10, maxVideoRefs: 10, maxRefVideoSeconds: 30, autoDuration: true,
    resolutions: ['480p', '720p', '1080p'],
    maxPromptChars: 10000,
    // Seedance 2.5 Ref task modes (`taskMode`): extend continues a reference video, edit changes one.
    taskModes: ['auto', 'edit', 'extend'],
  },
  seedance2: {
    model: 'seedance-2.0-ref', family: 'seedance', promptLang: 'en',
    minSegmentSeconds: 4, maxSegmentSeconds: 15, maxRefs: 9, maxAudioRefs: 3, maxVideoRefs: 3, maxRefVideoSeconds: 15, autoDuration: true,
    resolutions: ['480p', '720p', '1080p', '4k'],
  },
  seedance2fast: {
    model: 'seedance-2.0-fast-ref', family: 'seedance', promptLang: 'en',
    minSegmentSeconds: 4, maxSegmentSeconds: 15, maxRefs: 9, maxAudioRefs: 3, maxVideoRefs: 3, maxRefVideoSeconds: 15, autoDuration: true,
    resolutions: ['480p', '720p'],
  },
  wan: {
    model: 'wan-3.0-ref', family: 'wan', promptLang: 'zh',
    minSegmentSeconds: 2, maxSegmentSeconds: 30, maxRefs: 10, maxAudioRefs: 5, maxVideoRefs: 5, maxRefVideoSeconds: 15, autoDuration: true,
    resolutions: ['480P', '720P', '1080P'],
  },
};
/** The mode's own table, defaulting to h3's — every lookup goes through this. */
export function videoModel(params) {
  return VIDEO_MODELS[params?.video] || VIDEO_MODELS.h3;
}
/** The provider's spelling of a resolution (480P vs 480p vs 4K), or null when the model has no such tier. */
export function videoResolutionFor(mode, wanted) {
  const want = String(wanted || '').toLowerCase();
  return (mode.resolutions || []).find((r) => r.toLowerCase() === want) || null;
}

/**
 * The tier to start a project on: the wanted one when the model has it, else the closest by height
 * (h3 has no 720P, and its 768P is far nearer than dropping to 480P). Named tiers like 2K/4K only
 * win when nothing numeric is on offer.
 */
export function nearestResolution(mode, wanted) {
  const exact = videoResolutionFor(mode, wanted);
  if (exact) return exact;
  const height = (r) => Number(String(r).match(/^(\d+)/)?.[1] ?? NaN);
  const want = height(wanted);
  const numeric = (mode.resolutions || []).filter((r) => Number.isFinite(height(r)));
  if (!numeric.length || !Number.isFinite(want)) return (mode.resolutions || [])[0];
  return numeric.reduce((best, r) => (Math.abs(height(r) - want) < Math.abs(height(best) - want) ? r : best));
}
/**
 * What the video node references: one generated keyframe per cut, the sheets themselves (no keyframe
 * images), or the sheets plus ONE storyboard image per segment — a grid of rough pencil panels, one per
 * cut, that pins the composition while the sheets keep carrying faces, clothes, the room and the props.
 */
export const REFERENCE_MODES = ['keyframes', 'sheets', 'storyboard'];
/** Sheets and storyboard both reference the sheets directly; every sheets-mode rule holds in both. */
export function sheetsLike(params) {
  return params?.references === 'sheets' || params?.references === 'storyboard';
}
/**
 * What the storyboard grid is drawn as. `sketch` (the default): flat pencil thumbnails that pin
 * composition only. `photo`: finished film frames in the project's style (photographic for
 * photoreal) that pin composition AND light, colour and look — a keyframe per cut, in one image.
 */
export const STORYBOARD_STYLES = ['sketch', 'photo'];
/**
 * Keyframes mode: what each keyframe references besides the sheets. `previous` (the default): the
 * keyframe before it — the cut before in the segment, or for a segment's first keyframe the last
 * keyframe of the segment before when it plays in the same scene — so faces, clothes, props and
 * where everyone stands carry over instead of being redrawn from the sheets each time; the
 * keyframes are then generated in order. `none`: sheets only, every keyframe independent.
 */
export const KEYFRAME_CHAIN_MODES = ['previous', 'none'];
/**
 * Seedance 2.5 extend (`params.videoExtend`). `on`: a segment whose previous segment plays in the
 * same scene — or carries the same `sequence` tag — is generated as a forward extension of that
 * clip (`taskMode: extend`, the previous clip as `@video1`): its first frame continues the previous
 * clip's last frame, so the room, the people and where they stand carry over. `seg.extend: false`
 * breaks the chain (a time jump inside a scene); `seg.extend: true` forces it. Needs a model with
 * the extend task mode, the sheets or storyboard references, and the clips generated in order.
 */
export const VIDEO_EXTEND_MODES = ['off', 'on'];
/** The segment this one extends, or null. */
export function extendSource(project, episode, seg) {
  const params = paramsOf(project);
  if (params.videoExtend !== 'on' || seg?.extend === false) return null;
  const all = episode?.storyboard?.segments || [];
  const prev = all[all.findIndex((x) => x.id === seg.id) - 1];
  if (!prev) return null;
  if (seg.extend === true) return prev;
  const sameScene = Number(prev.sceneIndex) === Number(seg.sceneIndex);
  const sameSequence = !!seg.sequence && String(prev.sequence || '') === String(seg.sequence);
  return sameScene || sameSequence ? prev : null;
}
/** The fixed sentences an extension prompt carries (gated verbatim). */
export function extendLines(label) {
  return {
    open: `Extend ${label} forward: the first frame continues its final frame — same positions and facing, props, room, camera, light, ambience and motion in progress.`,
    close: `Everyone and every prop stays one continuous instance, never duplicated or split; the pictures set identity but never replace the boundary frame of ${label}.`,
  };
}
/**
 * Seedance 2.5 edit: a prompt that changes only `change` in a generated clip and keeps the rest.
 * The clip is `@video1`, the sole editing master; `refs` (optional pictures) supply the new content.
 */
export function editPrompt(change, refs = []) {
  const pics = refs.map((r, i) => `@image${i + 1} is ${r}.`);
  return [
    `Edit @video1, changing only ${String(change || '<what to change>').trim().replace(/\.$/, '')}.`,
    ...pics,
    '@video1 is the sole editing master and governs the original scene, the people, the camera position, the camera movement, the action, the occlusion and the event order.',
    'Everything not named above stays exactly as it is in @video1: the other people, their faces, clothes and positions, the props, the room, the light, the camera and the sound.',
    'Keep every other object in @video1 unchanged; do not add, remove or replace anything else.',
  ].join('\n');
}
/**
 * Faces in the storyboard grid. `block` (the default): every face is covered by a flat grey box, so
 * the clip can only take identity from the character sheets and never a panel's redrawn face; the
 * head's turn and the hair outline still read. `show`: faces drawn as the style draws them.
 */
export const STORYBOARD_FACES = ['block', 'show'];
/** The grid instruction for `storyboardFaces: block`. */
export const STORYBOARD_FACE_BOX = "every person's face is covered by a solid flat mid-grey box, head-sized, hiding the eyes, nose and mouth completely — the hair outline, the head's turn and the body still read; a head seen from behind gets no box; no face is visible in any panel";
/** The most panels one storyboard grid holds and stays readable (4 × 3). */
export const STORYBOARD_MAX_PANELS = 12;
/**
 * Ratios to snap the grid's overall shape to, as [w, h]: only the ones every image model takes
 * (gpt-image has no 3:2 / 2:3, so a grid at 3:2 is refused at gen time).
 */
const IMAGE_RATIOS = [[1, 1], [4, 3], [3, 4], [16, 9], [9, 16]];
/**
 * The grid a segment's storyboard is drawn in: columns × rows for `n` panels of `ratio`, and the
 * image ratio closest to the whole sheet. Landscape panels stack in fewer columns, portrait in more.
 */
export function storyboardGrid(n, ratio = '9:16') {
  const [w, h] = String(ratio).split(':').map(Number);
  const panel = w > 0 && h > 0 ? w / h : 9 / 16;
  const count = Math.max(1, Number(n) || 1);
  let best = null;
  for (let cols = 1; cols <= Math.min(count, 4); cols++) {
    const rows = Math.ceil(count / cols);
    if (rows > 4) continue;
    const empty = cols * rows - count;
    const shape = (cols * panel) / rows;
    // Prefer the grid whose shape an image ratio fits best (panels stay undistorted), with no empty
    // cells, leaning slightly toward square so the panels stay large.
    const fit = Math.min(...IMAGE_RATIOS.map((r) => Math.abs(Math.log(r[0] / r[1] / shape))));
    const score = fit + empty * 0.35 + Math.abs(Math.log(shape)) * 0.1;
    if (!best || score < best.score) best = { cols, rows, shape, score };
  }
  const near = IMAGE_RATIOS.reduce((a, r) => (Math.abs(Math.log(r[0] / r[1] / best.shape)) < Math.abs(Math.log(a[0] / a[1] / best.shape)) ? r : a));
  return { cols: best.cols, rows: best.rows, panels: count, ratio: `${near[0]}:${near[1]}` };
}
/** The phrase each shot carries so the model knows which panel it is drawn from: gated verbatim. */
export function storyboardPanelPhrase(n, label, lang = 'en') {
  return lang === 'zh' ? `构图照 ${label} 第 ${n} 格` : `composed as panel ${n} of ${label}`;
}
/** The sketch look every storyboard grid is drawn in — never a finished picture the clip could copy. */
export const STORYBOARD_SKETCH = 'very simple rough storyboard thumbnails: quick loose black pencil outlines on plain white paper, each figure a few strokes with a blank oval face and no features, the room reduced to a few outline shapes, flat line art only — no shading, no hatching, no grey tones, no texture, no detail, no colour, no text, no speech bubbles, no arrows';
/** TTS model for the character voice sample; it takes the headshot as its one reference image. */
export const VOICE_MODEL = 'seed-audio-1.5';
/**
 * The same model is a full audio-scene generator, not a TTS: one prompt gives speech, sound effects,
 * ambience and music in one track, up to 6 min, and a `[start s:end s]` timecode in front of an
 * element pins it to that interval. Every spoken line must be written out in full, in quotes —
 * Seed Audio 1.5 rejects a speech prompt without it. Up to 6 reference audios (`@Audio 1..6`, each
 * 2–30 s, 180 s in all), or one reference image alone, or one video with or without the audios.
 * Prompt ≤ 10000 characters.
 */
export const AUDIO_MODEL = VOICE_MODEL;
export const AUDIO_MAX_SECONDS = 360;
export const AUDIO_MAX_CHARS = 10000;
export const AUDIO_MAX_REFS = 6;
/**
 * Where the soundtrack is made. `post`: no music in the clips and no per-segment audio node — the
 * score and sound design are made once over the edited episode (`prompt score`). `none`: nothing.
 * `bed` (ambience + sfx + music) / `full` (the bed plus the lines): a Seed Audio node per segment.
 */
export const AUDIO_TRACK_MODES = ['post', 'none', 'bed', 'full'];
// Rough share of an episode's cuts that may carry a foreground — a ceiling and a guide, not a quota.
// A cut gets one only when the scene already has something on the camera's side that means something
// for that shot; falling short of `min` is fine (never invent an object to reach it), going past `max`
// is only an advisory. Measured per episode, so a siege can be full of them and a confession can have none.
export const FOREGROUND_LEVELS = Object.freeze({
  low: { min: 0, max: 0.2 },
  medium: { min: 0.2, max: 0.4 },
  high: { min: 0.4, max: 0.6 },
});
/**
 * The level a project gets when it does not name one: `high` for 唯美 or 美感优先 — the art-first
 * composition, the two 唯美 cinematography presets, or a genre that says so — `medium` otherwise.
 */
export function foregroundForLook(params) {
  const aesthetic = params?.composition === 'art-first'
    || ['sweet-romance', 'costume-idol'].includes(params?.cinematography)
    || /唯美|美感/.test(String(params?.genre || ''));
  return aesthetic ? 'high' : 'medium';
}
/** The foreground cut count a level allows in an episode of `cuts` cuts. */
export function foregroundBand(level, cuts) {
  const band = FOREGROUND_LEVELS[level];
  return band ? { min: Math.floor(band.min * cuts), max: Math.ceil(band.max * cuts) } : null;
}
/** No per-segment audio node in these modes. */
export const NO_SEGMENT_TRACK = ['post', 'none'];
/** What the music does at a cue point. */
export const MUSIC_CUES = ['enter', 'swell', 'duck', 'drop', 'silence', 'out'];
/** `fixed` passes `-d` = Σ cut seconds; `auto` leaves it off and lets the model match the prompt. */
export const DURATION_MODES = ['fixed', 'auto'];
/**
 * What a segment references as `@videoN`. `previous` hands the model the clip before it, which is
 * how a series of separate generations keeps one look: wardrobe, grade, lens feel and the way people
 * move carry over instead of being re-invented per clip. `none` leaves the sheets to do that alone.
 */
export const VIDEO_REFERENCE_MODES = ['none', 'previous'];
export const IMAGE_PROMPT_LANGS = ['en', 'zh'];

/**
 * The top-view plan (reference/top-view-plan.md). With `params.topView: on` every scene gets a
 * top-view sheet — an overhead photo of the set, generated from its scene sheet — and every segment
 * marks on it where each person sits and faces and where each cut's camera stands. `topview` draws
 * those marks over the photo and the overlay goes into the clip as one more `@image`. Measured on
 * Seedance 2.5 Ref (Nov 2026, 4-person dinner): the photo with marks held seats, screen sides, the
 * over-the-shoulder side and the wide's seating across two segments with no position words in the
 * prompt; an abstract diagram did not. Positions are fractions of the photo (0–1, origin top left;
 * cameras may stand outside it, up to TOP_VIEW_MARGIN beyond an edge).
 */
export const TOP_VIEW_MODES = ['off', 'on'];
export const TOP_VIEW_MARGIN = 0.5;
/** Marker colours, in reference order of the people in a segment; the prompt legend ties each to a sheet. */
export const TOP_VIEW_COLORS = [
  { hex: '#2F5DA8', en: 'blue', zh: '蓝' }, { hex: '#C0392B', en: 'red', zh: '红' }, { hex: '#E3A400', en: 'yellow', zh: '黄' },
  { hex: '#2E8B57', en: 'green', zh: '绿' }, { hex: '#8E44AD', en: 'purple', zh: '紫' }, { hex: '#E67E22', en: 'orange', zh: '橙' },
  { hex: '#16A085', en: 'teal', zh: '青' }, { hex: '#F5F5F5', en: 'white', zh: '白' },
];
const TOP_VIEW_SENSOR_MM = 36.7;   // full-frame-ish width: the lens field of view the wedge is drawn with
/** Horizontal field of view (radians) of a focal like "50mm"; 35 mm when it cannot be read. */
export function topViewFov(focal) {
  const mm = Number(String(focal || '').match(/(\d+(?:\.\d+)?)/)?.[1]) || 35;
  return 2 * Math.atan(TOP_VIEW_SENSOR_MM / (2 * mm));
}
const isPoint = (p, margin = 0) => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= -margin && v <= 1 + margin);
/** Where a camera looks: a point, or the position of the person it names. */
function topViewAim(tv, cam) {
  if (typeof cam?.aim === 'string') return tv?.positions?.[cam.aim]?.at || null;
  return cam?.aim || null;
}
/**
 * What one camera sees. Coordinates are on a 16:9 photo, so x is stretched to keep angles true.
 * Returns each person's horizontal angle off the lens axis (negative = screen left) and whether
 * they fall inside the lens's field of view.
 */
export function topViewSees(tv, cam, focal) {
  const aim = topViewAim(tv, cam);
  if (!isPoint(cam?.at, TOP_VIEW_MARGIN) || !isPoint(aim, TOP_VIEW_MARGIN)) return null;
  const sx = 16 / 9;
  const d = [(aim[0] - cam.at[0]) * sx, aim[1] - cam.at[1]];
  const half = topViewFov(focal) / 2;
  const out = {};
  for (const [id, p] of Object.entries(tv.positions || {})) {
    if (!isPoint(p?.at)) continue;
    const v = [(p.at[0] - cam.at[0]) * sx, p.at[1] - cam.at[1]];
    const angle = Math.atan2(d[0] * v[1] - d[1] * v[0], d[0] * v[0] + d[1] * v[1]);
    const t = angle / half;
    out[id] = { angle, inFrame: Math.abs(angle) <= half, side: t < -0.12 ? 'left' : t > 0.12 ? 'right' : 'center' };
  }
  return out;
}
/** Which side of the line between two people a camera stands on: 1, -1, or 0 when it cannot tell. */
export function topViewAxisSide(tv, between, at) {
  const a = tv?.positions?.[between?.[0]]?.at, b = tv?.positions?.[between?.[1]]?.at;
  if (!isPoint(a) || !isPoint(b) || !isPoint(at, TOP_VIEW_MARGIN)) return 0;
  return Math.sign((b[0] - a[0]) * (at[1] - a[1]) - (b[1] - a[1]) * (at[0] - a[0]));
}
/** The people a segment marks, in the order the legend colours them (first appearance in the cuts). */
export function topViewPeople(seg) {
  const ids = [];
  for (const c of seg?.cuts || []) for (const id of c.characters || []) if (!ids.includes(id)) ids.push(id);
  for (const id of Object.keys(seg?.topView?.positions || {})) if (!ids.includes(id)) ids.push(id);
  return ids;
}
/** The phrase each shot carries so the model knows which camera mark it is: gated verbatim. */
export function topViewCameraPhrase(n, label, lang = 'en') {
  return lang === 'zh' ? `机位：${label} 上的 ${n} 号机` : `from camera ${n} on ${label}`;
}

// ── screenplay craft (from the w-short-drama-editor / character-creator / dialogue-editor method) ──

/** 語體 — the spoken register of the drama. Simplified spellings are canonical; the traditional ones are accepted. */
export const REGISTERS = ['粤语', '大陆普通话', '台湾国语', '港式普通话', '古装', '年代', '英文美式', '英文英式'];
const REGISTER_ALIASES = { '粵語': '粤语', '大陸普通話': '大陆普通话', '台灣國語': '台湾国语', '港式普通話': '港式普通话', '古裝': '古装' };
/** The accent a video model is told to speak in, when `params.speechAccent` is left empty. */
export const REGISTER_ACCENT = {
  '粤语': { zh: '粤语', en: 'Cantonese' },
  '大陆普通话': { zh: '标准普通话', en: 'standard Mandarin' },
  '台湾国语': { zh: '台湾口音国语', en: 'Taiwanese-accented Mandarin' },
  '港式普通话': { zh: '港式普通话', en: 'Hong Kong-accented Mandarin' },
  '古装': { zh: '标准普通话', en: 'standard Mandarin' },
  '年代': { zh: '标准普通话', en: 'standard Mandarin' },
  '英文美式': { zh: '美式英语', en: 'American English' },
  '英文英式': { zh: '英式英语', en: 'British English' },
};
export function normalizeRegister(value) {
  const v = String(value || '').trim();
  return REGISTER_ALIASES[v] || v;
}
/**
 * 语体 → the user's `w-film-dialogue-editor` skill: which language guide to read and which corpus
 * `scripts/ref.mjs` can query. A register without a corpus still has its guide.
 */
export const DIALOGUE_GUIDES = {
  '粤语': { lang: 'zh-hk', guide: 'lang-zh-hk.md', corpus: true },
  '大陆普通话': { lang: 'zh-cn', guide: 'lang-zh-cn.md', corpus: true },
  '台湾国语': { lang: 'zh-tw', guide: 'lang-zh-tw.md', corpus: true },
  '港式普通话': { lang: 'zh-hk-mandarin', guide: 'lang-zh-hk-mandarin.md', corpus: false },
  '古装': { lang: 'zh-period', guide: 'lang-zh-period.md', corpus: false },
  '年代': { lang: 'zh-period', guide: 'lang-zh-period.md', corpus: false },
  '英文美式': { lang: 'en', guide: 'lang-en.md', corpus: true },
  '英文英式': { lang: 'en', guide: 'lang-en.md', corpus: true },
};
export const DIALOGUE_SKILL = 'w-film-dialogue-editor';
export const DIALOGUE_LEVELS = ['轻修', '中修', '重修'];
/** The scene-level diagnosis the review must answer before any line is touched. */
export const DIALOGUE_DIAGNOSIS = { goal: '场面目标', conflict: '主要冲突', subtext: '潜台词核心', voice: '角色声音问题', rhythm: '节奏问题' };
/** Director notes that are not notes. */
export const VAGUE_NOTES = ['自然一点', '自然一點', '自然些', '激动一点', '激動一點', '伤心一点', '傷心一點', '大声一点', '大聲一點', 'more natural', 'be natural'];
/** The corpus's age bands (ref.mjs ENUMS.age). */
export function corpusAge(age) {
  if (age == null) return null;
  if (age <= 12) return 'kid';
  if (age <= 19) return 'teen';
  if (age <= 29) return 'young';
  if (age <= 44) return 'mid';
  if (age <= 59) return 'senior';
  return 'elder';
}
/** Where the dialogue skill is: beside this skill (npm package, crew install), else the user's Claude skills. */
export function dialogueSkillDir() {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, '..', '..', DIALOGUE_SKILL), join(homedir(), '.claude', 'skills', DIALOGUE_SKILL)];
  return candidates.find((d) => existsSync(join(d, 'SKILL.md'))) || null;
}
/** 本集功能 — what an episode is for in the run of the drama. */
export const EPISODE_FUNCTIONS = ['开局钩子', '冲突升级', '身份揭露', '情感推进', '大反转', '清算收束'];
/** 爽点类型库 — a 爽点 is done by a visible action of one of these kinds. */
export const SATISFACTION_TYPES = ['打脸', '复仇', '强宠', '身份揭露', '智商碾压', '情感释放'];
/** 钩子类型库 — what the last beat pushes into the next episode. */
export const HOOK_TYPES = ['身份', '危机', '结果', '情感', '反转', '道具'];
/** 三段结构 — 黄金窗口 / 发展升级 / 高潮收束, in this order. */
export const PHASES = ['golden', 'escalation', 'climax'];
export const PHASE_LABELS = { golden: '黄金窗口期', escalation: '发展升级期', climax: '高潮收束期' };
/** 剧情功能 of a character in the story (not their tier). */
export const CHARACTER_FUNCTIONS = ['主角', '共同主角', '反派', '爱情线', '导师', '盟友', '镜像', '压力测试者', '喜剧调节'];
/** The six stages of a character arc. */
export const ARC_STAGES = ['开场', '第一转折', '中段', '低谷', '高潮选择', '结局'];
/** Prose that cannot be filmed: thoughts, memories, feelings without a body. */
export const NOVELISTIC_WORDS = ['心想', '心里想', '心裏想', '内心', '內心', '她知道自己', '他知道自己', '回忆起', '回憶起', '脑海', '腦海', '感到无比', '感到無比', '多年的委屈', '说不出的', '說不出的', '难以言喻', '難以言喻', '无法言喻', '無法言喻'];
/** An emotion word on its own is not a direction an actor can play. */
export const EMOTION_ONLY = ['生气', '生氣', '伤心', '傷心', '激动', '激動', '开心', '開心', '难过', '難過', '害怕', '愤怒', '憤怒', '悲伤', '悲傷'];
/** Characters that only occur in written Cantonese — a line with one of these is Cantonese, whatever the register says. */
export const CANTONESE_MARKERS = ['咗', '嘅', '唔', '冇', '哋', '喺', '嚟', '嗰', '啲', '咁', '乜', '佢', '睇', '諗', '咩', '梗', '畀'];
/** Words that break a 古装 / 年代 world in one line. */
export const MODERN_WORDS = ['OK', '没问题', '沒問題', '搞定', '紧张', '緊張', '压力', '壓力', '约会', '約會', '上班', '项目', '項目', '团队', '團隊', '套路', '打卡', '拉黑'];
/** 网络用语 — fine on a twenty-year-old, wrong on a sixty-year-old or in 古装. */
export const NETSLANG = ['卧槽', '臥槽', '绝了', '絕了', '破防', 'emo', '整活', '麻了', '家人们', '家人們', '芭比Q', '笑死', '栓Q', '躺平', '内卷', '內卷', 'yyds', '绝绝子', '絕絕子'];
/** Inferred inner state — a camera cannot film "seems to". */
export const INFERENCE_WORDS = ['像是', '似乎', '仿佛', '彷彿', '忽然明白', '意识到', '意識到', 'seems to', 'seem to', 'as if', 'appears to', 'appear to', 'realizes', 'realises', 'realising', 'realizing'];
/** Hand verbs — more than three in one beat is choreography a video model will not perform. */
export const HAND_VERBS_ZH = ['拿', '放', '递', '遞', '接', '握', '翻', '扣', '推', '拉', '撕', '摸', '抓', '掏', '塞', '举', '舉', '捏', '拧', '擰'];
export const HAND_VERBS_EN = ['grab', 'grabs', 'take', 'takes', 'hand', 'hands', 'pass', 'passes', 'hold', 'holds', 'flip', 'flips', 'press', 'presses', 'push', 'pushes', 'pull', 'pulls', 'tear', 'tears', 'pick', 'picks', 'clutch', 'clutches', 'twist', 'twists'];

// ── shot language (from the short-drama-storyboard / short-drama-video-prompts method) ──

/** 镜头职责 — why this cut exists; a cut that changes nothing for the audience is not a cut. */
export const PURPOSE_KINDS = ['establish', 'reveal', 'evidence', 'reaction', 'pressure', 'decision', 'consequence', 'performance', 'transition'];
/** The kinds that can carry a turn, a 爽点 or the cliff on their own. */
export const TURN_KINDS = ['reveal', 'evidence', 'decision', 'consequence'];
export const CLIFF_KINDS = ['reveal', 'consequence', 'reaction', 'pressure'];
/** Horizontal angle — how much of the face the audience is allowed to read, and whose side they stand on. */
export const ANGLES = ['front', 'three-quarter', 'profile', 'rear-three-quarter', 'back'];
export const ANGLES_ZH = { front: '正面', 'three-quarter': '斜侧', profile: '正侧', 'rear-three-quarter': '后斜侧', back: '背面' };
/** Camera height — who is bigger than whom in this instant; `eye` is a choice, not an unset field. */
export const HEIGHTS = ['ground', 'low', 'eye', 'high', 'top'];
export const HEIGHTS_ZH = { ground: '地平', low: '低（仰）', eye: '平视', high: '高（俯）', top: '顶视' };
/** Which side of the 轴线 the camera is on. */
export const AXIS_SIDES = ['working', 'cross', 'neutral'];
/** Where a person faces, in screen terms — bare left / right always means the screen's. */
export const FACINGS = ['screen-left', 'screen-right', 'camera', 'away'];
/** Why the camera moves — or deliberately does not. */
export const CAMERA_MOTIVATIONS = ['reveal', 'pressure', 'alignment', 'relationship', 'transition', 'stillness'];
/** The size ladder, for "how many steps did this cut jump". */
export const SIZE_ORDER = ['extreme-wide', 'wide', 'medium-wide', 'medium', 'close', 'extreme-close'];
/** Rung on the ladder; `medium-wide` sits half a step between wide and medium so jump counts stay as they were. */
const SIZE_RANK = { 'extreme-wide': 0, wide: 1, 'medium-wide': 1.5, medium: 2, close: 3, 'extreme-close': 4 };
/** Words that describe a sequence, which a frozen frame cannot hold. */
export const SEQUENCE_WORDS_EN = ['then', 'before', 'after that', 'afterwards', 'begins to', 'starts to', 'next,', 'finally', 'first,'];
export const SEQUENCE_WORDS_ZH = ['先', '再', '随后', '隨後', '然后', '然後', '最终', '最終', '接着', '接著', '之后', '之後'];
/** Boundary fields a cut's start / end must carry per on-screen character. */
export const BOUNDARY_FIELDS = ['positions', 'facing', 'hands', 'heldProps'];
/** The subtitles-off sentence per prompt language — same-pass models render captions unless told not to. */
export const NO_SUBTITLES = { en: 'no subtitles, no captions, no on-screen dialogue text', zh: '全程无字幕' };
/** The H3 idiom for the person on screen who is not the one speaking. */
export const LIPS_CLOSED = 'lips remain completely closed';
export const WARNINGS = ['雨戏', '肢体接触', '人群', '手部特写'];
export const PROP_SCALES = { handheld: 'handheld scale', tabletop: 'tabletop scale', furniture: 'furniture scale' };
export const PROP_SCALES_ZH = { handheld: '手持尺寸', tabletop: '桌面尺寸', furniture: '大件尺寸' };
/**
 * A prop alone on white has no size: the model paints a ring like a dinner plate. The scale picture
 * (`--asset scale`, made from the sheet) shows the same prop at its real `size` in one plain hand
 * (`hand`) or beside a familiar object (`object` + `scaleObject`). The sheet itself stays hand-free.
 * Default by `scale`: handheld → hand, tabletop → object, furniture → none (a room already scales it).
 */
export const PROP_SCALE_REFS = ['hand', 'object', 'none'];
const DEFAULT_SCALE_REF = { handheld: 'hand', tabletop: 'object', furniture: 'none' };
export const scaleRefOf = (p) => (PROP_SCALE_REFS.includes(p?.scaleRef) ? p.scaleRef : DEFAULT_SCALE_REF[p?.scale] || 'none');
/**
 * Extra views of a scene, generated from its sheet when the storyboard needs them:
 * `reverse` — the opposite side of the room (what is behind the master view's camera), for shots that
 * face that way, e.g. the reverse half of a shot / reverse shot; `high` — a high-angle overview from a
 * top corner, for high or top shots, crowds and blocking that spans the room. A cut picks one with
 * `view`; a high / top cut takes `high` on its own when the scene has it.
 */
export const SCENE_VIEWS = ['reverse', 'high'];
export const cutView = (c, sceneEntity) => {
  if (SCENE_VIEWS.includes(c?.view)) return c.view;
  if ((c?.height === 'high' || c?.height === 'top') && asList(sceneEntity?.views).includes('high')) return 'high';
  return null;
};
export const SIZES = {
  'extreme-wide': 'extreme wide shot',
  wide: 'wide shot',
  'medium-wide': 'medium wide shot',
  medium: 'medium shot',
  close: 'close-up',
  'extreme-close': 'extreme close-up',
};
/** Chinese shot-size words for `wan` prompts (Wan 3.0 is prompted in Chinese). */
export const SIZES_ZH = {
  'extreme-wide': '大远景',
  wide: '远景',
  'medium-wide': '中全景',
  medium: '中景',
  close: '特写',
  'extreme-close': '大特写',
};
/** Focal length a shot size is normally covered with, used when a cut does not name one. */
export const FOCAL_BY_SIZE = {
  'extreme-wide': '18mm',
  wide: '25mm',
  'medium-wide': '32mm',
  medium: '40mm',
  close: '75mm',
  'extreme-close': '100mm macro',
};
/**
 * Where the key light sits **relative to the camera**, not to the room — the same lamp is a rim
 * light from one side of the axis and a key from the other, so it has to be named per shot.
 */
export const LIGHT_DIRECTIONS = {
  frontal: 'keyed frontally from the camera axis',
  'front-left': 'keyed three-quarter from camera left',
  'front-right': 'keyed three-quarter from camera right',
  'side-left': 'keyed from hard camera left, across the face',
  'side-right': 'keyed from hard camera right, across the face',
  'back-left': 'rim-lit from behind camera left',
  'back-right': 'rim-lit from behind camera right',
  backlight: 'backlit from directly behind the subject',
  top: 'keyed from directly above',
  underlight: 'lit from below the eyeline',
  ambient: 'lit by soft ambient bounce with no single key',
};
export const LIGHT_DIRECTIONS_ZH = {
  frontal: '\u987a\u5149\uff0c\u5149\u6e90\u5728\u955c\u5934\u8f74\u4e0a',
  'front-left': '\u524d\u4fa7\u5149\uff0c\u6765\u81ea\u955c\u5934\u5de6\u524d\u65b9\u56db\u5341\u4e94\u5ea6',
  'front-right': '\u524d\u4fa7\u5149\uff0c\u6765\u81ea\u955c\u5934\u53f3\u524d\u65b9\u56db\u5341\u4e94\u5ea6',
  'side-left': '\u4fa7\u5149\uff0c\u6765\u81ea\u955c\u5934\u6b63\u5de6\u65b9',
  'side-right': '\u4fa7\u5149\uff0c\u6765\u81ea\u955c\u5934\u6b63\u53f3\u65b9',
  'back-left': '\u9006\u4fa7\u5149\uff0c\u6765\u81ea\u955c\u5934\u5de6\u540e\u65b9\u52fe\u8fb9',
  'back-right': '\u9006\u4fa7\u5149\uff0c\u6765\u81ea\u955c\u5934\u53f3\u540e\u65b9\u52fe\u8fb9',
  backlight: '\u6b63\u9006\u5149\uff0c\u5149\u6e90\u5728\u4e3b\u4f53\u6b63\u540e\u65b9',
  top: '\u9876\u5149\uff0c\u6765\u81ea\u6b63\u4e0a\u65b9',
  underlight: '\u5e95\u5149\uff0c\u4f4e\u4e8e\u89c6\u7ebf',
  ambient: '\u73af\u5883\u6f2b\u5c04\u5149\uff0c\u6ca1\u6709\u5355\u4e00\u4e3b\u5149',
};

/** The focal this cut is shot on — its own, or the one its shot size implies. */
export function focalOf(cut) {
  return String(cut?.focal || FOCAL_BY_SIZE[cut?.size] || '').trim();
}

/**
 * `shot on an ARRI ALEXA Mini LF with a Zeiss Supreme Prime 75mm at T1.5` — body, lens and stop in
 * one phrase, gated verbatim in the cut's frame prompt. The stop is what buys the shallow focus the
 * foreground blur depends on, so it travels with the lens rather than living in `lookPhrase`.
 */
export function cameraPhrase(cut, params, lang = 'en') {
  const kit = (params && params.camera) || DEFAULT_PARAMS.camera;
  const focal = focalOf(cut);
  const stop = String(cut?.aperture || kit.aperture || '').trim();
  if (lang === 'zh') return `${kit.body} \u914d ${kit.lens} ${focal}\uff0c${stop} \u5149\u5708`;
  return `shot on ${article(kit.body)} ${kit.body} with ${article(kit.lens)} ${kit.lens} ${focal} at ${stop}`;
}

/**
 * A cut's `frame` as a video-prompt shot (sheets / storyboard modes). The frame is written as a still
 * for an image model: it names the whole camera package and ends on the style's "… film still" and
 * the ratio. A video prompt says the package once (the Look line) and is not a still, so each shot
 * keeps only its focal length and stop and drops the still tag — about 150 characters a shot,
 * which is what keeps a six-cut segment (and an extension's extra lines) under the model's cap.
 */
export function videoShotFrame(cut, params) {
  let f = String(cut?.frame || '').trim();
  if (!f) return '…';
  const kit = (params && params.camera) || DEFAULT_PARAMS.camera;
  const focal = focalOf(cut);
  const stop = String(cut?.aperture || kit.aperture || '').trim();
  const full = cameraPhrase(cut, params);
  if (f.includes(full)) f = f.replace(full, `${focal}, ${stop}`);
  // "… out of focus. photorealistic cinematic film still, 21:9 anamorphic widescreen frame" /
  // "… 9:16 vertical, cinematic film still" — the trailing still + ratio tag, in either order.
  f = f.replace(/[.,]?\s*(?:\d+:\d+[^.,]*,\s*)?[a-z0-9 -]*film still(?:,\s*\d+:\d+[^.]*)?\.?\s*$/i, '').trim();
  return f.endsWith('.') ? f : `${f}.`;
}
/** The camera package, said once in a video prompt's Look line. */
export function cameraPackageLine(params) {
  const kit = (params && params.camera) || DEFAULT_PARAMS.camera;
  return `Shot on ${article(kit.body)} ${kit.body} with ${kit.lens} lenses.`;
}

function article(word) {
  return /^[aeiou]/i.test(String(word).trim()) ? 'an' : 'a';
}

/** `keyed three-quarter from camera left` + what the light does over the cut. */
export function lightPhrase(cut, lang = 'en') {
  const dir = cut?.light?.direction;
  const table = lang === 'zh' ? LIGHT_DIRECTIONS_ZH : LIGHT_DIRECTIONS;
  const head = table[dir] || '';
  const note = String(cut?.light?.note || '').trim();
  return [head, note].filter(Boolean).join(lang === 'zh' ? '\uff0c' : ', ');
}

/**
 * How this character speaks, for a video prompt's dialogue line: the compact English
 * `voice.videoDirection` (or the drama-language voice fields for a Chinese prompt), plus the beat's
 * own `delivery`. The video model gets the same performance note the voice sample was built from,
 * so a clip's reading matches the character rather than the model's default newsreader.
 */
/** A beat's acting note, but only when it is written in the language the prompt is written in. */
function beatDelivery(delivery, promptLang) {
  const text = String(delivery || '').trim();
  if (!text) return '';
  return promptLang === 'zh' || promptLang === 'zh-note' || isEnglish(text) ? text : '';
}

/**
 * `lang` null means: the character has already been described in this segment, so only the beat's
 * own note is added and the timbre is carried by the `@audioN` label.
 */
export function speechDirection(character, delivery, lang = 'en') {
  const v = character?.voice || {};
  const bits = [];
  // `lang === null`: this character was already described in this segment, so only the beat's own
  // note is added — the @audioN label carries the timbre.
  if (lang === null || lang === 'zh-note') return beatDelivery(delivery, lang === 'zh-note' ? 'zh' : 'en');
  if (lang === 'zh') {
    for (const key of ['timbre', 'pace', 'accent', 'emotion']) if (v[key]) bits.push(String(v[key]).trim());
  } else if (v.videoDirection) {
    bits.push(String(v.videoDirection).trim());
  }
  const extra = beatDelivery(delivery, lang);
  if (extra) bits.push(extra);
  return bits.join(lang === 'zh' ? '\uff0c' : ', ');
}

// Two people on screen. A model puts into the shot everyone the shot names, and "looking at him" gives
// it no direction, so sheets-mode prompts say who is in frame, which way each person looks and which
// side each stands on (gate two-person-framing).
export const EYELINE_DIRECTIONS = ['screen-left', 'screen-right'];
export const EYELINE_HEIGHTS = ['level', 'up', 'down'];
/** "screen-right down" · "away screen-left" · "task" (eyes on what the hands are doing). */
export function parseEyeline(value) {
  const words = String(value || '').trim().split(/\s+/).filter(Boolean);
  if (words[0] === 'task') return { task: true };
  const away = words[0] === 'away';
  const [to, height = 'level'] = away ? words.slice(1) : words;
  return { to, height, away };
}
export function eyelineValid(value) {
  const e = parseEyeline(value);
  return Boolean(e.task) || (EYELINE_DIRECTIONS.includes(e.to) && EYELINE_HEIGHTS.includes(e.height));
}
export function eyelinePhrase(value, who, lang = 'en') {
  const e = parseEyeline(value);
  const zh = lang === 'zh';
  if (e.task) return zh ? `${who}的视线落在手上的活上。` : `${who} keeps their eyes on what their hands are doing.`;
  const side = zh ? (e.to === 'screen-left' ? '左' : '右') : e.to;
  if (zh) return `${who}的视线${e.away ? '移开，' : ''}朝画面${side}侧${e.height === 'up' ? '上方' : e.height === 'down' ? '下方' : '平视'}。`;
  return `${who} ${e.away ? 'looks away toward' : 'looks toward'} ${side}${e.height === 'up' ? ' and up' : e.height === 'down' ? ' and down' : ' at eye level'}.`;
}
export function sidesLine(axis, whoOf, lang = 'en') {
  const left = whoOf(axis.screenLeft), right = whoOf(axis.screenRight);
  return lang === 'zh' ? `站位：${left}始终在画面左侧，${right}始终在画面右侧。` : `Sides: ${left} stays on screen left and ${right} on screen right in every shot.`;
}
export function onlyInFramePhrase(who, lang = 'en') {
  return lang === 'zh' ? `画面中只有${who}。` : `Only ${who} in frame.`;
}
export function overShoulderPhrase(who, side, lang = 'en') {
  return lang === 'zh'
    ? `越过${who}的肩拍摄：其肩与后脑虚化在画面${side === 'left' ? '左' : '右'}下方前景，看不到其脸。`
    : `Over-the-shoulder from behind ${who}: their shoulder and the back of their head soft in the lower-${side} foreground, their face not visible.`;
}
// Who is in a shot of two or more people. A model drops the figure it was told least about — the
// smallest, the farthest, the one with their back turned, most often in a wide — so a shot with two or
// more people counts them and puts each one on a place in the frame (cut.placement, gate headcount).
export const PLACEMENT_SIDES = ['left', 'center', 'right'];
export const PLACEMENT_DEPTHS = ['near', 'mid', 'far'];
/** "left" · "right far" · "center near" — screen side, then depth (mid when left out). */
export function parsePlacement(value) {
  const words = String(value || '').trim().split(/\s+/).filter(Boolean);
  return { side: words[0], depth: words[1] || 'mid', extra: words.length > 2 };
}
export function placementValid(value) {
  const p = parsePlacement(value);
  return PLACEMENT_SIDES.includes(p.side) && PLACEMENT_DEPTHS.includes(p.depth) && !p.extra;
}
export function placementWords(value, lang = 'en') {
  const p = parsePlacement(value);
  if (lang === 'zh') return `${{ left: '画面左侧', center: '画面中央', right: '画面右侧' }[p.side] || ''}${{ near: '前景', mid: '', far: '后景' }[p.depth] || ''}`;
  return `${{ left: 'on screen left', center: 'in the centre of the frame', right: 'on screen right' }[p.side] || ''}${{ near: ' in the foreground', mid: '', far: ' in the background' }[p.depth] || ''}`;
}
const COUNT_EN = ['No one', 'One person', 'Two people', 'Three people', 'Four people', 'Five people', 'Six people'];
const COUNT_ZH = ['无人', '一人', '两人', '三人', '四人', '五人', '六人'];
/** The boundary a cut opens on: its own start on a segment's first cut, the previous cut's end after. */
export function cutInstant(cuts, k) {
  const b = k === 0 ? cuts?.[0]?.start : cuts?.[k - 1]?.end;
  return isObject(b) ? b : {};
}
/**
 * "Two people in frame: <who> on screen left, behind the counter; <who> on screen right in the
 * background, seen from behind — both clearly visible, no one else." Empty for a single or an
 * over-the-shoulder (they have their own lines). `instant` is the boundary the cut opens on.
 */
export function rosterPhrase(cut, whoOf, lang = 'en', instant = {}) {
  const chars = (cut?.characters || []).filter(Boolean);
  if (chars.length < 2 || cut.ots) return '';
  const zh = lang === 'zh';
  // Read left to right, the way the frame is looked at.
  const order = (id) => PLACEMENT_SIDES.indexOf(parsePlacement(cut.placement?.[id]).side);
  const bits = [...chars].sort((x, y) => order(x) - order(y)).map((id) => {
    const place = cut.placement?.[id] ? placementWords(cut.placement[id], lang) : '';
    const back = instant.facing?.[id] === 'away';
    if (zh) return `${whoOf(id)}${place ? `在${place}` : ''}${back ? '，背对镜头' : ''}`;
    const where = String(instant.positions?.[id] || '').trim();
    return `${whoOf(id)}${place ? ` ${place}` : ''}${where ? `, ${where}` : ''}${back ? ', seen from behind' : ''}`;
  });
  const n = chars.length;
  if (zh) return `画面中共有${COUNT_ZH[n] || `${n}人`}：${bits.join('；')}——${n === 2 ? '两人' : `${n}人`}都完整清晰可见，没有其他人。`;
  return `${COUNT_EN[n] || `${n} people`} in frame: ${bits.join('; ')} — ${n === 2 ? 'both' : `all ${n}`} clearly visible, no one else.`;
}

/** What a shot opens with in a two-person segment: who is in frame, then where each person looks. */
export function shotFraming(cut, seg, whoOf, lang = 'en') {
  if (segmentCharacters(seg).length < 2) return '';
  const chars = cut.characters || [];
  const parts = [];
  const roster = rosterPhrase(cut, whoOf, lang, cutInstant(seg.cuts || [], (seg.cuts || []).indexOf(cut)));
  if (roster) parts.push(roster);
  if (cut.ots) parts.push(overShoulderPhrase(whoOf(cut.ots), seg.axis?.screenLeft === cut.ots ? 'left' : 'right', lang));
  else if (chars.length === 1) parts.push(onlyInFramePhrase(whoOf(chars[0]), lang));
  for (const id of chars) if (id !== cut.ots && cut.eyeline?.[id]) parts.push(eyelinePhrase(cut.eyeline[id], whoOf(id), lang));
  return parts.length ? `${parts.join(' ')} ` : '';
}

/**
 * The blurred thing between the lens and the subject. Depth needs something to be shallow against,
 * so a cut that needs one names it and the prompt says it is out of focus; an empty `foreground` is a
 * deliberate clean frame. params.foregroundLevel sets how many of each an episode has.
 */
export function foregroundPhrase(cut, lang = 'en') {
  const fg = String(cut?.foreground || '').trim();
  if (!fg) return '';
  return lang === 'zh' ? ` \u524d\u666f\u6709${fg}\uff0c\u865a\u5316\u6210\u6a21\u7cca\u7684\u524d\u666f\u906e\u6321\u3002` : ` ${fg} sits in the immediate foreground, thrown well out of focus.`;
}

/**
 * `On <trigger>, <action>; <result>.` — the cut's 起点 → 唯一动作 → 终点 as one sentence, the part of
 * the prompt that says what happens over the seconds (the frame only says how it starts).
 */
export function motionSentence(cut, lang = 'en') {
  const m = isObject(cut?.motion) ? cut.motion : {};
  const t = String(m.trigger || '…').trim(), a = String(m.action || '…').trim(), r = String(m.result || '…').trim();
  if (lang === 'zh') return `触发：${t}；动作：${a}；终点：${r}。`;
  return `Cue: ${t}. Action: ${a}. End: ${r}.`;
}

// Everyone on screen is alive. A model freezes whoever the prompt gives no motion, so each person other
// than the one carrying the cut's action gets a small motion of their own (gate idle-motion).
export const IDLE_STILL = 'still';
// A line, a mouth that moves or a change of place is a cut's action, not an idle.
export const IDLE_TOO_BIG = /\b(says?|speaks?|talks?|whispers?|shouts?|mouths?|chews?|walks?|crosses|leaves|enters|runs?|sits? down|stands? up)\b|[说說讲講喊嚼]|走向|离开|離開|坐下|站起/i;
export const IDLE_MAX_CHARS = 90;
export function idlePhrase(idle, who, lang = 'en') {
  const text = String(idle || '').trim().replace(/[.。]+$/, '');
  if (text === IDLE_STILL) return lang === 'zh' ? `${who}保持不动，只有呼吸与眨眼。` : `${who} holds still, only breathing and blinking.`;
  return lang === 'zh' ? `${who}${text}。` : `${who} ${text}.`;
}
/** The idle motions of a cut, in on-screen order. */
export function idleSentence(cut, whoOf, lang = 'en') {
  const parts = (cut.characters || []).filter((id) => cut.idle?.[id]).map((id) => idlePhrase(cut.idle[id], whoOf(id), lang));
  return parts.length ? `${parts.join(' ')} ` : '';
}

/**
 * A lock-off is written (what still moves, held), a move is written (why, when, along what, ending
 * where) — an empty camera line is read by the model as permission to drift.
 */
export function cameraClause(cut, lang = 'en') {
  const cn = isObject(cut?.cameraNote) ? cut.cameraNote : {};
  const move = cut?.camera && cut.camera !== 'Static Shot';
  if (lang === 'zh') {
    if (!move) return `固定机位：${cn.hold || '…'}。`;
    return `${CAMERAS_ZH[cut.camera] || cut.camera}：${cn.trigger || '…'}时${cn.path || '…'}，止于${cn.endFraming || '…'}。`;
  }
  if (!move) return `The camera holds; ${cn.hold || '…'}.`;
  return `${cut.camera} (${cn.motivation || '\u2026'}), ${cn.trigger || '\u2026'}: ${cn.path || '\u2026'}, ending on ${cn.endFraming || '\u2026'}.`;
}

/** The name-free way a prompt refers to a person: their own short English identity. */
export function identityOf(character) {
  return String(character?.identityEn || '').trim() || 'the person in this shot';
}

/** The drama-language identity, for a Chinese legend: two people must never read the same line. */
export function identityZh(character) {
  const p = character?.profile || {};
  const clean = (v) => (v && !/^(不詳|不详|未知|n\/a|unknown)$/i.test(String(v).trim()) ? String(v).trim() : '');
  const bits = [clean(p.ageRange), clean(p.gender), clean(p.appearance || p.identity)].filter(Boolean);
  return String(bits.join('，') || '').trim();
}

/**
 * What a picture IS, said in the legend, so the model never has to guess whether @image3 is the
 * room, a person or a prop — and, for a reference that is not a person, what NOT to copy from it.
 * One legend line per picture; nothing else in the prompt repeats it.
 */
/** A short English handle from an English art prompt, so an English legend can name a room or a prop
 *  without breaking the "prompt must be English apart from dialogue" rule (and without using an id). */
function plainPhrase(text, maxWords = 10) {
  const s = String(text || '').trim();
  if (!s || /[\u4e00-\u9fff]/.test(s)) return '';
  const head = s.replace(/^(product photograph of|a|an|the)\s+/i, '').split(/[,;(]|\.(?!\d)/)[0].trim();
  return head.split(/\s+/).filter(Boolean).slice(0, maxWords).join(' ');
}

export function sheetUse(ref, project) {
  const id = String(ref.entity || '');
  const ch = characterById(project, id);
  const pr = propById(project, id);
  const sc = sceneById(project, id);
  if (ref.asset && /^lighting:/.test(ref.asset)) return 'the same environment in the lighting state to use \u2014 take only its light ratios, contrast and colour temperature, never its composition or its people';
  if (ref.asset === 'view:reverse') return 'the same environment seen from the opposite side \u2014 the walls, doors and furniture behind the main view, the background of every shot that faces that way; match its layout, materials and condition exactly; take no person from it';
  if (ref.asset === 'view:high') return 'the same environment from a high angle \u2014 where the walls, doors and every piece of furniture stand on the floor; keep the space and where things stand exactly as it shows; take no person from it';
  if (ref.asset === 'scale' && pr) return `the same prop at its real size${pr.size ? ` (${pr.size})` : ''}, ${scaleRefOf(pr) === 'hand' ? 'held in a hand' : `beside ${pr.scaleObject || 'a familiar object'}`} \u2014 take only its size, never its ${scaleRefOf(pr) === 'hand' ? 'hand' : 'second object'} or its white background`;
  if (/^C\d/.test(id) && ch) return `the character sheet of ${identityOf(ch)} \u2014 match face, hair and clothes exactly, and nothing else in the frame`;
  if (/^P\d/.test(id) && pr) return `the prop to reproduce exactly${plainPhrase(pr.image?.prompt || pr.states?.[0]?.prompt) ? `: ${plainPhrase(pr.image?.prompt || pr.states?.[0]?.prompt)}` : ''}${pr.size ? `, real size ${pr.size}` : ''} \u2014 only this object, not the surface it sits on`;
  if (sc) return `the environment${plainPhrase(sc.lighting?.[0]?.prompt) ? `: ${plainPhrase(sc.lighting[0].prompt)}` : ''} \u2014 match its layout, materials and wear exactly; take no person from it, not ever`;
  if (ref.asset === 'headshot') return 'the headshot that supplies one person\u2019s face \u2014 match face and hair only';
  return 'a reference image for this segment';
}
export function sheetZh(ref, project) {
  const id = String(ref.entity || '');
  const ch = characterById(project, id);
  const pr = propById(project, id);
  const sc = sceneById(project, id);
  if (ref.asset && /^lighting:/.test(ref.asset)) return '同一场景的光线状态：只照它的光比、反差与色温，不要照它的构图与人物';
  if (ref.asset === 'view:reverse') return '同一场景的反向视角：主视角背后的墙、门与家具，朝那一面拍的镜头背景照它；严格还原布局、材质与状态，不要照它的人物';
  if (ref.asset === 'view:high') return '同一场景的高角度俯视：墙、门与每件家具在地面上的位置；空间与摆位严格照它，不要照它的人物';
  if (ref.asset === 'scale' && pr) return `同一件道具的实际大小${CJK_RE.test(String(pr.size || '')) ? `（${pr.size}）` : ''}，${scaleRefOf(pr) === 'hand' ? '拿在手里' : `放在${pr.scaleObject || '常见物件'}旁边`}：只照它有多大，不要照${scaleRefOf(pr) === 'hand' ? '那只手' : '那件参照物'}或白色背景`;
  if (/^C\d/.test(id) && ch) return `人物三视图（${identityZh(ch)}）：严格还原面容、发型与服装`;
  if (/^P\d/.test(id) && pr) return `需要严格还原的道具：${pr.name || id}${CJK_RE.test(String(pr.size || '')) ? `，实际大小${pr.size}` : ''}`;
  if (sc) return `环境（${sc.name || id}），严格还原布局、材质与旧痕；这张图里没有人，不要照它的人物`;
  if (ref.asset === 'headshot') return '一张人头特写，只照面容与发型';
  return '本段参考图';
}

export const CAMERAS = [
  'Static Shot', 'Push In', 'Pull Out', 'Zoom In', 'Zoom Out', 'Pan Left', 'Pan Right',
  'Truck Left', 'Truck Right', 'Tilt Up', 'Tilt Down', 'Pedestal Up', 'Pedestal Down',
  'Arc Shot', 'Tracking Shot', 'Shake Slightly', 'Shake Strongly', 'POV',
  'Roll Clockwise', 'Roll Counterclockwise',
];
/** Chinese camera words for `wan` prompts — same 20 moves, one canonical translation each. */
export const CAMERAS_ZH = {
  'Static Shot': '固定镜头', 'Push In': '推近', 'Pull Out': '拉远', 'Zoom In': '变焦推近',
  'Zoom Out': '变焦拉远', 'Pan Left': '向左摇镜', 'Pan Right': '向右摇镜', 'Truck Left': '向左平移',
  'Truck Right': '向右平移', 'Tilt Up': '上摇', 'Tilt Down': '下摇', 'Pedestal Up': '升镜',
  'Pedestal Down': '降镜', 'Arc Shot': '环绕', 'Tracking Shot': '跟拍', 'Shake Slightly': '轻微手持晃动',
  'Shake Strongly': '强烈晃动', 'POV': '主观视角', 'Roll Clockwise': '顺时针旋转',
  'Roll Counterclockwise': '逆时针旋转',
};

/** One style for the whole drama. `framePhrase` must be in every keyframe prompt; `render` in every sheet. */
export const STYLE_PRESETS = {
  realistic: {
    label: 'semi-realistic painterly',
    render: 'semi-realistic character illustration, painterly rendering with soft blended edges and visible brush texture, anatomically grounded',
    framePhrase: 'cinematic film still',
    videoPhrase: 'semi-realistic painterly cinematic footage',
    negativeMustNot: ['photorealistic', '3d render'],
    negativeMust: [],
    tags: ['semi-realistic', 'painterly', 'cinematic'],
    renderZh: '半写实角色插画，绘画质感，笔触柔和融合并带可见的笔刷肌理，解剖结构扎实',
    framePhraseZh: '电影剧照',
    negativeMustNotZh: ['照片级', '真人', '3d渲染'],
    negativeMustZh: [],
  },
  photoreal: {
    label: 'photographic live-action',
    render: 'photorealistic live-action reference photography, natural skin texture with visible pores and fine hair, fabric with real weave and wear, neutral film colour grade',
    framePhrase: 'photorealistic cinematic film still',
    videoPhrase: 'photorealistic live-action cinematography',
    negativeMustNot: ['photorealistic', 'film grain', 'skin texture'],
    negativeMust: ['illustration', 'anime', 'cartoon'],
    tags: ['photoreal', 'live action', 'cinematic'],
    renderZh: '真人实拍参考摄影，皮肤可见毛孔与细绒毛，布料有真实织纹与磨损，中性电影调色',
    framePhraseZh: '照片级写实电影剧照',
    negativeMustNotZh: ['照片级', '胶片颗粒', '皮肤纹理'],
    negativeMustZh: ['插画', '动漫', '卡通'],
  },
  soft3d: {
    label: 'soft clay-toy 3D animation',
    render: 'soft matte clay-toy 3D render, smooth poreless surfaces with a gentle waxy subsurface glow, hair sculpted as one solid rounded mass with simple carved shapes rather than individual strands, very simplified facial features with small dark oval or closed curved-line eyes, a tiny nose with no nostrils and a small simple mouth line, round soft blush patches on the cheeks, chunky rounded simplified limbs and mitten-like hands, toy-like proportions with a large head, soft global illumination with gentle ambient occlusion and almost no hard shadows, muted warm palette on a plain cream background',
    framePhrase: 'soft clay-toy 3d animated film still',
    videoPhrase: 'soft matte clay-toy 3D animated footage',
    negativeMustNot: ['3d render', 'cgi', 'stylized', 'clay', 'matte', 'toy', 'simplified'],
    negativeMust: ['photorealistic'],
    tags: ['3d animation', 'clay render', 'soft toy style', 'kids tv'],
    renderZh: '柔和哑光的黏土玩具风格三维渲染，表面光滑无毛孔，发型是一整块圆润的造型，五官极简，四肢圆胖，大头身比，柔和全局光',
    framePhraseZh: '黏土动画电影剧照',
    negativeMustNotZh: ['3d渲染', 'cg', '风格化', '黏土', '哑光', '玩具', '简化'],
    negativeMustZh: ['照片级'],
  },
  disney3d: {
    label: 'Disney/Pixar-style 3D animation',
    render: 'stylized 3D CG animation rendered in the look of a modern Disney and Pixar feature film, appealing rounded shape language, large expressive eyes, subsurface-scattering skin, soft cloth and hair simulation, clean physically-based shading with warm cinematic key light and rim light',
    framePhrase: 'stylized 3d animated film still',
    videoPhrase: 'stylized Disney and Pixar style 3D animated footage',
    negativeMustNot: ['3d render', 'cgi', 'stylized', 'cartoon'],
    negativeMust: ['photorealistic'],
    tags: ['3d animation', 'disney pixar style', 'family', 'cinematic'],
    renderZh: '迪士尼与皮克斯长片风格的三维动画，圆润讨喜的造型语言，大而传神的眼睛，次表面散射皮肤，温暖的电影主光与轮廓光',
    framePhraseZh: '三维动画电影剧照',
    negativeMustNotZh: ['3d渲染', 'cg', '风格化', '卡通'],
    negativeMustZh: ['照片级'],
  },
  ghibli: {
    label: 'hand-painted anime',
    render: 'hand-painted cel animation in the style of a classic Japanese animation film, clean line art, flat colour with soft watercolour backgrounds',
    framePhrase: 'hand-painted anime film still',
    videoPhrase: 'hand-painted anime footage',
    negativeMustNot: [],
    negativeMust: ['photorealistic'],
    tags: ['anime', 'cel shading', 'hand-painted'],
    renderZh: '日本经典动画电影风格的手绘赛璐璐动画，干净线稿，平涂色彩配柔和水彩背景',
    framePhraseZh: '手绘动画电影剧照',
    negativeMustNotZh: [],
    negativeMustZh: ['照片级'],
  },
};

// Traditional → simplified for the characters the Chinese image-prompt rules look for, so a crew
// writing 繁體 (真人實拍參考攝影, 純白背景, 東亞) passes the same checks as one writing 简体.
const ZH_T = '實參攝寫繪畫質膚絨織紋損調級動風簡賽顆東亞漢華國韓歐維紀時當現戰無場沒純圖臉須髮還間構變燈樣與體條機啞寬細電影剛劇個們來這為後從歲種頭於將兩裡進遠擊衛萬處滿點眾邊師張長門開關問員陽陰雲書幾話鐵號專業輕壓環題顏鏡區鬥創標誌劃會戲網際聲氣態網雜淺濃暗餘濕黃綠藍紅寫臨團鄉樓廳櫃燈廢廠館護殘獨帶膠鮮爾歷羅陸屬樂傳麗貴壯結線淨';
const ZH_S = '实参摄写绘画质肤绒织纹损调级动风简赛颗东亚汉华国韩欧维纪时当现战无场没纯图脸须发还间构变灯样与体条机哑宽细电影刚剧个们来这为后从岁种头于将两里进远击卫万处满点众边师张长门开关问员阳阴云书几话铁号专业轻压环题颜镜区斗创标志划会戏网际声气态网杂浅浓暗余湿黄绿蓝红写临团乡楼厅柜灯废厂馆护残独带胶鲜尔历罗陆属乐传丽贵壮结线净';
const ZH_FOLD = new Map([...ZH_T].map((ch, i) => [ch, ZH_S[i]]));
const ZH_HANT = new Map([...ZH_S].map((ch, i) => [ch, [...ZH_T][i]]));
/** True when the text is written in 繁體 (it changes under folding). */
export function isHant(text) {
  const t = String(text ?? '');
  return [...t].some((ch) => ZH_FOLD.has(ch));
}
/** Simplified → traditional for the engine's own fixed phrases (not a general converter). */
export function hantPhrase(text) {
  return [...String(text ?? '').replace(/干净/g, '乾淨')].map((ch) => ZH_HANT.get(ch) || ch).join('');
}
export function foldZh(text) {
  return [...String(text ?? '')].map((ch) => ZH_FOLD.get(ch) || ch).join('').toLowerCase();
}

const ZH_ETHNICITY_RE = /(东亚|亚洲|亚裔|汉族|华人|中国|日本|韩国|朝鲜|欧洲|白人|黑人|非洲|拉丁|中东|阿拉伯|南亚|东南亚|混血|蒙古|藏族|维吾尔|鲜卑|匈奴|胡人|西域|印度)/;
// whole era words only — a bare 明 / 清 / 元 would match 明亮 / 清晰 / 元素
const ZH_ERA_RE = /(年代|世纪|时期|当代|现代|古代|近代|公元|未来|中世纪|维多利亚|民国|春秋|战国|先秦|秦朝|秦代|秦末|西汉|东汉|汉朝|汉代|汉初|汉末|三国|西晋|东晋|晋朝|南北朝|北魏|北齐|北周|南朝|隋朝|隋代|隋末|唐朝|唐代|初唐|盛唐|晚唐|五代|宋朝|宋代|北宋|南宋|元朝|元代|明朝|明代|明末|清朝|清代|晚清)/;

// the checked part of a Chinese render phrase: up to its first comma, at most 8 characters
const renderKeyZh = (preset) => preset.renderZh.split('，')[0].slice(0, 8);

/** The rules the image-prompt gates apply, in the project's image-prompt language. */
export function imagePromptKit(params) {
  const zh = params.imagePromptLang === 'zh';
  const preset = STYLE_PRESETS[params.style] || STYLE_PRESETS.realistic;
  const has = (text, word) => (zh ? foldZh(text).includes(foldZh(word)) : String(text ?? '').toLowerCase().includes(String(word).toLowerCase()));
  return {
    zh,
    label: zh ? 'Chinese' : 'English',
    inLang: (text) => (zh ? CJK_RE.test(String(text ?? '')) : isEnglish(text)),
    ethnicity: (text) => (zh ? ZH_ETHNICITY_RE.test(foldZh(text)) : ETHNICITY_RE.test(String(text ?? ''))),
    era: (text) => (zh ? ZH_ERA_RE.test(foldZh(text)) : ERA_RE.test(String(text ?? ''))),
    sheetRatio: (text) => /16\s*[:：]\s*9/.test(String(text ?? '')),
    // the style's render phrase — its first 30 characters in English, up to 8 before the first comma in Chinese
    render: zh ? preset.renderZh : preset.render,
    renderKey: zh ? renderKeyZh(preset) : preset.render.slice(0, 30),
    hasRender: (text) => has(text, zh ? renderKeyZh(preset) : preset.render.slice(0, 30)),
    framePhrase: zh ? preset.framePhraseZh : preset.framePhrase,
    negativeMust: zh ? preset.negativeMustZh : preset.negativeMust,
    negativeMustNot: zh ? preset.negativeMustNotZh : preset.negativeMustNot,
    has,
    bansPeople: (neg) => (zh ? /人/.test(foldZh(neg)) : /(people|person|figure|human|man|woman|crowd)/.test(String(neg).toLowerCase())),
    bansHands: (neg) => (zh ? /手/.test(foldZh(neg)) : /(hand|finger)/.test(String(neg).toLowerCase())),
    saysEmpty: (text) => (zh ? /(空场景|空无一人|没有人|没有任何人|无人|空景)/.test(foldZh(text)) : /(no people|empty|unpopulated|nobody|no one|no human)/i.test(String(text))),
    whiteBackground: (text) => (zh ? /(纯白背景|白色背景|白底)/.test(foldZh(text)) : /white background/i.test(String(text))),
    scalePhrase: (scale) => (zh ? PROP_SCALES_ZH[scale] : PROP_SCALES[scale]),
  };
}

// Shared by the two horror looks (and the costume looks' era check).
const COSTUME_ANACHRONISMS = /\b(electric|electricity|light ?bulbs?|bulbs?|neon|fluorescent|led|street ?lights?|lamp ?posts?|screens?|phones?|televisions?|tv)\b/i;
// The beautifiers: words that make a frame safe and attractive. Checked in every cut's frame.
const HORROR_REFUSED = /\b(golden|bokeh|beautiful|painterly|soft fill|cinematic warm|warm glow)\b/i;
// Supernatural light stays small: it lights only what it touches, never the whole set.
const HORROR_LOCAL_LIGHT = /\b(talisman|charm|seal|spell|rune|ritual|magic|glow(ing)?|aura|qi|spirit|mirror glint)\b|符|咒|法阵|法陣|灵光|靈光/i;
const HORROR_LOCAL_MUST = /\blights? only\b|\bonly lights?\b|只照亮|只照到/i;

/**
 * The drama's lighting and composition, orthogonal to the render style (`params.style`). Each
 * preset has a guide in reference/cinematography-<key>.md; the gates read only the fields below.
 *
 * `framePhrase` goes in every cut's frame and every scene lighting-state prompt; `videoPhrase` (or
 * `videoPhraseZh` for a Chinese prompt) in the video prompt's Look line when no keyframes carry it.
 * Every cut names its `light.source`; a person is never keyed from `bannedLight`; at least
 * `preferredShare` of the cuts with people in a segment are keyed from `preferredLight`; no cut is
 * slower than `maxStop`. `anachronisms`, when set, is what a `light.source` may not be in that era.
 * Optional: `kit` (the lens and stop `init` gives the camera package), `bokehShare` (that share of
 * a segment's cuts say `bokeh` in the frame), `widePerSegment` (every segment has that many cuts that step back —
 * `wide` / `extreme-wide`, or on a vertical ratio a `medium-wide` / `medium` — whose frames say `negative space`).
 * The phrases never name a nationality: that would pull every face towards it whatever the
 * character sheets say.
 */
export const CINEMATOGRAPHY_PRESETS = {
  // 悬疑 / 犯罪 / 惊悚 / 都市暗黑: the scene's own practicals, people in shadow, side and back light.
  'low-key': {
    label: 'low-key, practical-lit, negative space, wide open',
    framePhrase: 'low-key practical lighting',
    videoPhrase: 'low-key cinematography lit only by practical sources in the scene, faces held in shadow and shaped by side, back and rim light with no flat fill, compositions with generous negative space, shallow depth of field',
    videoPhraseZh: '低调光影，光线只来自场景内的现场光源，人物处于阴影中，以侧光、逆光、轮廓光勾勒，不打平光补光，构图留白，大光圈浅景深',
    sourceHint: 'the practical in or just outside the frame that the key comes from (a lamp, a window, a screen, a sign), not a film light',
    // 包围光 / 世界光: light from the lens axis or from nowhere flattens the face and kills the shadow side.
    bannedLight: ['frontal', 'ambient'],
    bannedWhy: 'floods the face (包围光 / 世界光) — stage the person so the practical sits beside or behind them',
    // 侧光 / 逆光 / 边缘光 / 轮廓光.
    preferredLight: ['side-left', 'side-right', 'back-left', 'back-right', 'backlight'],
    preferredWhat: 'keyed from the side or behind',
    preferredShare: 0.5,
    maxStop: 2.8,
  },
  // 甜宠 / 韩风唯美 / 浪漫: bright soft light on the face, a warm halo behind the hair, pastel air.
  'sweet-romance': {
    label: 'sweet romance: soft high-key glow, backlit halo, pastel, dreamy bokeh',
    framePhrase: 'soft romantic lighting',
    videoPhrase: 'soft romantic cinematography of a modern idol romance drama, bright airy high-key light from soft motivated sources, faces softly and flatteringly lit with a warm backlight haloing the hair, gentle low-contrast pastel grade with creamy highlights and lifted shadows, dreamy diffusion and soft halation, shot wide open with an extremely shallow depth of field, dreamy oversized creamy bokeh balls',
    videoPhraseZh: '唯美浪漫偶像剧质感，明亮通透的柔光，光线来自窗光、夕阳、串灯等柔和光源，人物面部柔和明亮，暖色逆光在发丝上形成光晕，低反差粉嫩柔和色调，高光奶油般柔和，暗部通透不死黑，柔焦朦胧，全开大光圈极浅景深，梦幻的大颗奶油光斑散景',
    sourceHint: 'the soft source in or just outside the frame that the light comes from (a big window, the low sun, overcast sky, string lights, a café lamp), not a film light',
    // 底光 / 顶光: the horror and interrogation lights — they carve eye sockets and chins.
    bannedLight: ['underlight', 'top'],
    bannedWhy: 'carves the face (底光 / 顶光 belong to a thriller) — turn the person toward the soft source or put it behind them as a halo',
    // 前侧柔光 for the face, 逆光 / 边缘光 for the halo in the hair.
    preferredLight: ['front-left', 'front-right', 'back-left', 'back-right', 'backlight'],
    preferredWhat: 'soft three-quarter front keyed or haloed from behind',
    preferredShare: 0.5,
    // The dreamiest bokeh: a T1.3 package, never slower than T2, and half the frames name the bokeh.
    maxStop: 2,
    kit: { lens: 'Zeiss Master Prime', aperture: 'T1.3' },
    bokehShare: 0.5,
  },
  // 年代 / 怀旧: a period film look — warm faded film stock, window sun and bare bulbs, unhurried frames.
  'period-nostalgia': {
    label: 'period nostalgia: vintage film stock, warm faded grade, window sun and bare bulbs',
    framePhrase: 'nostalgic period film look',
    videoPhrase: 'nostalgic period cinematography shot on vintage lenses and film stock, warm amber and faded pastel grade with muted greens and brick reds, soft film grain and gentle halation, motivated window sunlight and bare tungsten bulbs with dust drifting in the light, unhurried steady compositions that let the period details breathe',
    videoPhraseZh: '年代怀旧电影质感，老镜头与胶片拍摄，暖琥珀色与褪色的柔和色调，墨绿与砖红点缀，细腻胶片颗粒与柔和光晕，窗外阳光与裸钨丝灯泡的自然光，灰尘在光里浮动，构图稳定从容，让年代细节慢慢呈现',
    sourceHint: 'the period source the light comes from (sun through a window, a bare tungsten bulb, a desk lamp, a fluorescent tube, a coal stove, the glow of an old television), not a film light',
    // 顺光 reads as a modern flash snapshot, 底光 as horror.
    bannedLight: ['frontal', 'underlight'],
    bannedWhy: 'reads as a modern flash or a horror light — let the window or the bulb come in from the side',
    preferredLight: ['front-left', 'front-right', 'side-left', 'side-right', 'back-left', 'back-right'],
    preferredWhat: 'keyed by a window or a bulb from an angle',
    preferredShare: 0.5,
    maxStop: 4,
    anachronisms: /\b(led|smart ?phones?|phone screens?|laptops?|tablets?|flat[- ]?screens?|ring ?lights?)\b/i,
  },
  // 古装偶像 / 古偶 / 仙侠: luminous faces, gauze and petals, a glow through the sleeves.
  'costume-idol': {
    label: 'costume idol drama: luminous, gauze-diffused, backlit silk, mist and petals',
    framePhrase: 'ethereal costume drama lighting',
    videoPhrase: 'ethereal costume idol drama cinematography, bright soft light diffused through silk gauze and paper windows, faces luminous and flatteringly lit with a warm backlight glowing through flowing hair and sleeves, drifting mist, petals and shafts of light, soft pastel and jade palette with moon-white and pale gold, dreamy diffusion and halation, sweeping wide and extreme-wide vistas with vast negative space, close shots wide open with an extremely shallow depth of field and dreamy oversized creamy bokeh',
    videoPhraseZh: '唯美古装偶像剧质感，明亮柔和的光线透过纱幔与窗纸，人物面容通透柔美，暖色逆光穿过飘动的发丝与衣袖，薄雾、花瓣与光束缓缓飘散，淡雅的粉彩与青玉色调，月白与浅金点缀，柔焦朦胧与光晕，大量全景与大全景，构图大面积留白，近景全开大光圈极浅景深，梦幻的大颗奶油光斑散景',
    sourceHint: 'the soft period source (sun through paper windows or silk curtains, the open sky, moonlight, lanterns, candles, a glowing spell), never an electric light',
    bannedLight: ['underlight', 'top'],
    bannedWhy: 'carves the face (底光 / 顶光 belong to the dark court drama) — turn the person toward the soft source or put it behind them as a glow',
    preferredLight: ['front-left', 'front-right', 'back-left', 'back-right', 'backlight'],
    preferredWhat: 'soft three-quarter front keyed or glowing from behind',
    preferredShare: 0.5,
    maxStop: 2,
    kit: { lens: 'Zeiss Master Prime', aperture: 'T1.3' },
    bokehShare: 0.5,
    // 全景 / 大全景 with 大量留白: the world is part of the fantasy, so every segment steps back once
    // (both costume presets do).
    widePerSegment: 1,
    anachronisms: COSTUME_ANACHRONISMS,
  },
  // 古装写实暗黑 / 权谋 / 武侠: fire and lattice light only, faces carved out of the dark, real texture.
  'costume-dark': {
    label: 'dark historical realism: firelight and lattice windows, faces in shadow, smoke, earthy texture',
    framePhrase: 'low-key firelit period lighting',
    videoPhrase: 'gritty low-key historical cinematography with realistic texture, lit only by candles, oil lamps, braziers, torches and daylight or moonlight through lattice windows, faces carved by side and back light and falling into deep shadow, smoke and dust hanging in shafts of light, desaturated earthy palette of ochre, umber and cold steel blue, worn fabric, weathered wood and stone, sweeping wide and extreme-wide shots with vast negative space of darkness, smoke and sky, compositions with negative space, shallow depth of field',
    videoPhraseZh: '写实质感的暗黑古装影调，光线只来自蜡烛、油灯、火盆、火把，以及透过窗棂的日光或月光，人物面部被侧光与逆光雕刻，隐入浓重阴影，烟尘在光束中悬浮，低饱和的赭石、深棕与冷铁蓝色调，布料磨旧，木石斑驳，大量全景与大全景，大面积留白于黑暗、烟尘与天空之中，构图留白，大光圈浅景深',
    sourceHint: 'the period source the key comes from (a candle, an oil lamp, a brazier, a torch, daylight or moonlight through a lattice window), never an electric light',
    bannedLight: ['frontal', 'ambient'],
    bannedWhy: 'floods the face (包围光 / 世界光) — stage the person so the flame or the lattice window sits beside or behind them',
    preferredLight: ['side-left', 'side-right', 'back-left', 'back-right', 'backlight'],
    preferredWhat: 'keyed from the side or behind',
    preferredShare: 0.5,
    maxStop: 2.8,
    // 全景 / 大全景 with 大量留白, as in costume-idol — here the empty space is darkness, smoke and sky.
    widePerSegment: 1,
    anachronisms: COSTUME_ANACHRONISMS,
  },
  // 硬科幻: engineered, plausible, lit by instruments, work lights and a harsh single sun.
  'scifi-hard': {
    label: 'hard sci-fi: grounded engineered technology, instrument and work light, a harsh single sun, cold neutral palette',
    framePhrase: 'grounded hard science fiction lighting',
    videoPhrase: 'grounded hard science fiction cinematography, functional engineered technology with real weight and wear, light only from instrument panels, work lamps, screens and a harsh single sun, deep hard-edged shadows, a cold neutral palette of white, grey and amber warning lights, a sober documentary realism in the camera, a real sense of physical scale',
    videoPhraseZh: '写实硬科幻影调，功能性工业设计的科技设备厚重且有使用痕迹，光线只来自仪表面板、工作灯、屏幕与单一强烈的太阳，阴影浓重边缘锐利，白、灰与琥珀色警示灯构成的冷静中性色调，纪实般克制的镜头语言，真实的物理尺度感',
    sourceHint: 'the engineered or natural source the key comes from (an instrument panel, a screen, a work lamp, an LED strip, the sun through a viewport, the glow of a planet), never magic or free-floating light',
    // Space has no soft world light; the face is shaped by one hard source.
    bannedLight: ['frontal', 'ambient'],
    bannedWhy: 'is a soft world light space does not have — key the face from the panel, the lamp or the sun',
    preferredLight: ['side-left', 'side-right', 'back-left', 'back-right', 'top'],
    preferredWhat: 'keyed hard from the side, behind or an overhead panel',
    preferredShare: 0.5,
    maxStop: 2.8,
    anachronisms: /\b(magic|magical|spells?|runes?|qi|auras?|holograms?|holographic|force ?fields?|energy (beams?|orbs?|glow))\b/i,
    anachronismWhy: 'does not belong in hard science fiction (no magic, floating holograms or energy glows)',
  },
  // 软科幻 / 赛博朋克 / 未来都市: stylised, luminous, holograms and neon, the future through its people.
  'scifi-soft': {
    label: 'soft sci-fi: holograms and neon, dual-tone colour light, haze and reflections, imaginative technology',
    framePhrase: 'luminous soft science fiction lighting',
    videoPhrase: 'stylized soft science fiction cinematography, glowing holographic interfaces and neon light, dual-tone colour lighting in saturated cyan, magenta and violet, atmospheric haze catching beams of light, rain-slick reflective surfaces, sleek imaginative technology, the future seen through its people',
    videoPhraseZh: '风格化的软科幻影调，发光的全息界面与霓虹灯光，青、洋红与紫色的高饱和双色光，空气中的薄雾映出道道光束，雨后湿润反光的地面，流线型的奇想科技，透过人物看见未来',
    sourceHint: 'the glowing source the key comes from (a hologram, a neon sign, a glowing interface, an energy core, a light strip, a city of screens)',
    bannedLight: ['frontal', 'ambient'],
    bannedWhy: 'flattens the colour — let a neon or a hologram cut across the face from the side or behind',
    preferredLight: ['side-left', 'side-right', 'back-left', 'back-right', 'backlight'],
    preferredWhat: 'cut by colour light from the side or behind',
    preferredShare: 0.5,
    maxStop: 2.8,
  },
  // 恐怖 / 灵异 / 惊悚 / 都市怪谈 / 伪纪录片: darkness is the subject — one hard source carves a path
  // through a mostly black frame; faces only partly lit; the threat kept in shadow or out of focus.
  // Not low-key with a ghost added: low-key makes a thriller beautiful, horror makes the viewer search
  // the frame. Guide: reference/cinematography-horror.md.
  horror: {
    label: 'horror: most of the frame black, one hard motivated source, cold desaturated, faces partly lit, the threat unseen',
    framePhrase: 'horror low-key lighting, most of the frame in darkness',
    videoPhrase: 'horror cinematography: most of the frame in deep darkness, a single hard motivated source, cold desaturated colour, faces only partly lit from the side, below or behind, underexposed with crushed blacks, long uneasy holds, the threat kept in shadow or out of focus, no warm golden light, no glow flooding the scene, no evenly lit faces',
    videoPhraseZh: '恐怖片摄影：画面大部分沉入黑暗，单一硬光源，冷调低饱和，人脸只被侧光、底光或逆光照亮一部分，欠曝暗部压黑，长时间不安的停留，威胁藏在阴影或失焦处，不要暖金色光，不要光效铺满画面，不要均匀照亮的人脸',
    sourceHint: 'the one hard source the light comes from (a flashlight beam, a phone screen, a flickering tube, a single bare bulb, a candle carried, moonlight through a gap), not a film light',
    // A face fully and evenly lit is not horror.
    bannedLight: ['frontal', 'ambient'],
    bannedWhy: 'lights the whole face evenly, and an evenly lit face is not horror — put the source beside, below, above or behind the person',
    // 侧光 / 逆光 / 剪影 / 底光（鬼故事光） / 顶光.
    preferredLight: ['side-left', 'side-right', 'back-left', 'back-right', 'backlight', 'underlight', 'top'],
    preferredWhat: 'lit from the side, behind, below or above',
    preferredShare: 0.6,
    maxStop: 2.8,
    refusedWords: HORROR_REFUSED,
    refusedWhy: 'makes the frame beautiful and safe (cinematography-horror.md §10) — describe the dark, the one source and what stays hidden',
    localLight: HORROR_LOCAL_LIGHT,
    localLightMust: HORROR_LOCAL_MUST,
    horror: true,
  },
  // 古代恐怖 / 古装灵异 / 聊斋志怪 / 民俗古装 / 僵尸: the horror rules in a world lit only by fire and
  // the sky — a candle carried down a corridor, a paper lantern, moonlight through lattice. Nothing
  // electric. Guide: reference/cinematography-costume-horror.md.
  'costume-horror': {
    label: 'period horror: most of the frame black, one flame or the moon, faces partly lit, nothing electric',
    framePhrase: 'period horror lighting, most of the frame in darkness',
    videoPhrase: 'period horror cinematography: most of the frame in deep darkness, lit only by a single candle, oil lamp, paper lantern or moonlight through lattice, cold desaturated colour with the flame the only warmth, faces only partly lit from the side, below or behind, underexposed with crushed blacks, long uneasy holds, the threat kept in shadow, behind paper screens or out of focus, no warm golden light, no glow flooding the scene, no evenly lit faces',
    videoPhraseZh: '古代恐怖片摄影：画面大部分沉入黑暗，光线只来自一支蜡烛、一盏油灯、一盏纸灯笼或透过窗棂的月光，冷调低饱和，只有火光带一点暖，人脸只被侧光、底光或逆光照亮一部分，欠曝暗部压黑，长时间不安的停留，威胁藏在阴影、纸屏风后或失焦处，不要暖金色光，不要光效铺满画面，不要均匀照亮的人脸',
    sourceHint: 'the one period source the light comes from (a candle carried, an oil lamp, a paper lantern, a dying brazier, moonlight through lattice or a torn paper window), never an electric light',
    bannedLight: ['frontal', 'ambient'],
    bannedWhy: 'lights the whole face evenly, and an evenly lit face is not horror — put the flame beside, below or behind the person',
    preferredLight: ['side-left', 'side-right', 'back-left', 'back-right', 'backlight', 'underlight', 'top'],
    preferredWhat: 'lit from the side, behind, below or above',
    preferredShare: 0.6,
    maxStop: 2.8,
    anachronisms: COSTUME_ANACHRONISMS,
    refusedWords: HORROR_REFUSED,
    refusedWhy: 'makes the frame beautiful and safe (cinematography-horror.md §10) — describe the dark, the one flame and what stays hidden',
    localLight: HORROR_LOCAL_LIGHT,
    localLightMust: HORROR_LOCAL_MUST,
    horror: true,
  },
  // 末日 / 末世 / 废土 / 丧尸末日: the world after — ruins, dust and ash, a harsh sun or a fire, and
  // only what survivors run (generators, torches, headlights). Not horror and not neon: the city
  // is dead. Guide: reference/cinematography-apocalypse.md.
  apocalypse: {
    label: 'post-apocalyptic: ruins, dust and ash, harsh sun or firelight, only survivor light, the city dead',
    framePhrase: 'post-apocalyptic survival lighting',
    videoPhrase: 'gritty post-apocalyptic cinematography, a ruined world of collapsed concrete, rust and overgrowth, dust and ash hanging in the air, harsh bleached daylight or the flicker of fires, flares and flashlights, at night only what survivors run, generator bulbs and headlights, the dead city dark behind them, a desaturated palette of ash grey, rust and sick yellow, faces grimy and lit hard from the side or above, a handheld documentary urgency',
    videoPhraseZh: '粗粝的末日废土影调，坍塌的水泥、锈迹与疯长的植物，空气中悬浮着尘土与灰烬，惨白刺眼的日光或篝火、信号弹与手电的闪烁，夜里只有幸存者点亮的光，发电机灯泡与车头灯，身后死去的城市一片漆黑，灰烬灰、铁锈红与病态黄的低饱和色调，人脸脏污，被侧面或头顶的硬光照亮，纪实般急迫的手持感',
    sourceHint: 'what still burns or runs after the fall (the harsh sun through a broken roof, a fire in a barrel, a flare, a flashlight, a generator bulb, car headlights), never a working city light',
    bannedLight: ['frontal'],
    bannedWhy: 'reads as a clean studio portrait — the world after the fall is lit hard from the side or above',
    preferredLight: ['side-left', 'side-right', 'back-left', 'back-right', 'backlight', 'top'],
    preferredWhat: 'lit hard from the side, behind or above',
    preferredShare: 0.5,
    maxStop: 4,
    anachronisms: /\b(neon|holograms?|holographic|street ?lights?|billboards?|shop windows?|city lights?|skyline lights?|working screens?|chandeliers?)\b/i,
    anachronismWhy: 'is a light of the city before the fall — after it only fires, the sun and what survivors run are lit',
  },
  none: null,
};

/**
 * Found-footage / DV mode (cinematography-horror.md §8): the camera is in the story, so the frame
 * names the camcorder a character is holding, never a cinema package or a "cinematic film still".
 * `init --footage dv` sets this kit and look phrase; the `dv-consistency` gate holds them together.
 */
export const DV_KIT = { body: 'handheld consumer DV camcorder', lens: 'built-in zoom lens', aperture: 'f/1.8' };
export const DV_LOOK = 'footage from a handheld consumer DV camcorder carried by a character in the story, the camera-mounted light the only key, video noise in the shadows, blown highlights, auto-exposure pumping, focus hunting, off-centre unprofessional framing';
export const DV_LOOK_ZH = '故事中角色手持的家用DV摄像机拍下的画面，机头灯是唯一主光，暗部有视频噪点，高光过曝，自动曝光忽明忽暗，对焦来回寻找，构图偏离中心、不专业';
export const DV_RE = /\b(dv|camcorder|found[- ]footage|vhs|home video|handycam)\b|摄像机拍下|攝像機拍下|伪纪录|偽紀錄|家用dv|手持dv/i;
const CINEMA_KIT_RE = /\b(arri|alexa|red (komodo|v-raptor|monstro)|venice|zeiss|cooke|master prime|supreme prime|panavision|anamorphic)\b/i;

/** A genre that is horror (not just a thriller): the look, the default grammar and the story genre follow it. */
export const HORROR_GENRE_RE = /恐怖|灵异|靈異|怪谈|怪談|诡异|詭異|鬼|驱魔|驅魔|伪纪录|偽紀錄|惊吓|驚嚇|吓人|嚇人|志怪|聊斋|聊齋|丧尸|喪屍|僵尸|殭屍|感染者|zombie|jump ?scare|found[- ]?footage|horror|haunt/i;
/** Horror set before electric light: the horror rules with a fire-and-moon world. */
export const COSTUME_HORROR_RE = /古代|古装|古裝|古风|古風|聊斋|聊齋|志怪|僵尸|殭屍|宫廷|宮廷|江湖|武侠|武俠|仙侠|仙俠|wuxia|xianxia|costume/i;
/** The world after the fall. */
export const APOCALYPSE_RE = /末日|末世|废土|廢土|核战|核戰|天灾|天災|apocalyp|wasteland/i;
/** A horde threat: the monsters are many and seen once the outbreak starts. */
export const ZOMBIE_RE = /丧尸|喪屍|感染者|活死人|zombie|undead|horde/i;

/** The cinematography preset in force, or null when the project opts out. */
export function cinematographyOf(params) {
  return CINEMATOGRAPHY_PRESETS[params?.cinematography] || null;
}

/**
 * The preset a genre calls for when `init` is not told. Period and costume come first, because a
 * 古装偶像 is a costume drama before it is a romance. A bare 古装 reads as idol (most 古装短剧 are);
 * SKILL.md says to confirm that with the user.
 */
export function cinematographyForGenre(genre) {
  const g = String(genre || '');
  // The world after the fall has its own look, zombies or not; 末世囤货 is lit as the apocalypse too.
  if (APOCALYPSE_RE.test(g)) return 'apocalypse';
  // Horror wins over the setting: a ghost story is lit as horror — by fire and moon when it is set
  // before electric light. 惊悚 alone stays low-key (a thriller); with a ghost, a curse or a rulebook it is horror.
  if (HORROR_GENRE_RE.test(g)) return COSTUME_HORROR_RE.test(g) ? 'costume-horror' : 'horror';
  const romance = /甜宠|甜寵|恋爱|戀愛|爱情|愛情|浪漫|韩风|韓風|韩剧|韓劇|偶像|romance|romantic|rom-?com/i;
  if (/古装|古裝|古偶|仙侠|仙俠|玄幻|宫廷|宮廷|宫斗|宮鬥|武侠|武俠|江湖|权谋|權謀|历史|歷史|wuxia|xianxia|costume|historical/i.test(g)) {
    if (/古偶|仙侠|仙俠|玄幻/i.test(g) || romance.test(g)) return 'costume-idol';
    if (/暗黑|写实|寫實|权谋|權謀|武侠|武俠|江湖|悬疑|懸疑|复仇|復仇|宫斗|宮鬥|历史|歷史|historical|wuxia/i.test(g)) return 'costume-dark';
    return 'costume-idol';
  }
  if (/硬科幻|hard sci-?fi/i.test(g)) return 'scifi-hard';
  if (/软科幻|軟科幻|科幻|未来|未來|赛博|賽博|星际|星際|cyberpunk|sci-?fi|science fiction/i.test(g)) return 'scifi-soft';
  if (/年代|怀旧|懷舊|复古|復古|[七八九]十年代|[789]0年代|民国|民國|period|nostalgi|retro/i.test(g)) return 'period-nostalgia';
  return romance.test(g) ? 'sweet-romance' : 'low-key';
}

// ── action ──────────────────────────────────────────────────────────────────

/**
 * How a fight is cut, orthogonal to the cinematography (the light) and the render style. Applies
 * only to segments marked `action: true`. Every style shares the hard rules (ACTION_RULES); its own
 * fields drive the advisory `action-advice` gate and the prompt's Action line. Guides:
 * reference/action-<key>.md. The phrases never name a film, a franchise or a performer.
 *
 * `cutSeconds` is the average cut length the style reads at; `needs` are shots the style's fight
 * segments (across an episode) should contain at least once.
 */
const isWide = (c) => c.size === 'wide' || c.size === 'extreme-wide';
/** Portrait (9:16 and the like): a third of the width, so room is made in depth, not with a big wide. */
export const isVerticalRatio = (ratio) => { const [w, h] = String(ratio || '').split(':').map(Number); return h > w; };
/**
 * A cut that steps back. Landscape needs a wide / extreme-wide; on a vertical ratio a medium-wide or
 * a medium does the same job (pass `{ medium: false }` when only full bodies will do, as in a fight).
 * A wide on 9:16 is still right when the story needs the scale, or to open a new scene.
 */
export const stepsBack = (c, params, { medium = true } = {}) => isWide(c)
  || (isVerticalRatio(params?.ratio) && (c.size === 'medium-wide' || (medium && c.size === 'medium')));
const saysSlowMo = (c) => /slow[- ]?motion|slow-mo|升格|慢动作|慢鏡|慢镜/i.test(`${c.motion?.action || ''} ${c.motion?.result || ''} ${c.cameraNote?.path || ''} ${c.cameraNote?.hold || ''} ${c.frame || ''}`);
const shaky = (c) => c.camera === 'Shake Slightly' || c.camera === 'Shake Strongly';
export const ACTION_STYLES = {
  'gun-fu': {
    label: '近身枪斗 — close-quarters gunplay fused with grappling, long takes, full bodies',
    videoPhrase: 'grounded tactical gun-fu action, close-quarters gunplay fused with judo throws and joint locks, long unbroken takes framed wide enough to see full bodies, efficient precise movement with no wasted motion, muzzle flashes lighting the dark and spent casings falling',
    videoPhraseZh: '写实战术枪斗动作，近身枪战融合柔道摔投与关节技，长镜头不间断，景别足以看清全身动作，动作精准利落毫不拖泥带水，枪口火光照亮黑暗，弹壳纷纷落地',
    cutSeconds: [3.5, 5],
    needs: [{ what: 'a long take (a cut of 4 s or more)', test: (c) => Number(c.seconds) >= 4 }, { what: 'a wide or medium full-body cut', test: (c) => isWide(c) || c.size === 'medium-wide' || c.size === 'medium' }],
    look: 'low-key',
  },
  'hk-kungfu': {
    label: '港式功夫 — crisp full-body exchanges, props as weapons, speed-ramped hits, comedy between blows',
    videoPhrase: 'classic kung fu action choreography, crisp full-body fight framing, rapid exchanges of strikes and blocks, everyday objects used as weapons, snappy speed-ramped impacts with the key hit repeated from a second angle, playful physical comedy between blows',
    videoPhraseZh: '经典功夫动作设计，全身入画的清晰打斗构图，拳脚攻防快速往来，随手拿起身边物件当武器，打击点快慢变速，关键一击换角度重复，招式之间带着诙谐的肢体喜剧',
    cutSeconds: [2, 3],
    needs: [{ what: 'a locked-off wide or medium that shows the whole exchange', test: (c) => c.camera === 'Static Shot' && (isWide(c) || c.size === 'medium-wide' || c.size === 'medium') }],
    look: 'none',
  },
  'wuxia-fantasy': {
    label: '仙侠武侠 — wire-work flight, flowing silk, sword light and qi, slow motion and freeze poses',
    videoPhrase: 'graceful wire-work martial arts fantasy, fighters floating and gliding through the air, flowing sleeves and hair, glowing sword-light trails and swirling qi energy, slow-motion leaps and freeze-frame poses, balletic poetic movement',
    videoPhraseZh: '飘逸的仙侠武侠动作，威亚吊挂般腾空飞掠，衣袖与发丝随风飘扬，剑光划出发光轨迹，真气流转环绕，升格慢动作腾跃与定格亮相，动作如舞蹈般写意',
    cutSeconds: [3, 5],
    needs: [{ what: 'a slow-motion cut', test: saysSlowMo }, { what: 'a rising or orbiting camera (Pedestal Up / Tilt Up / Arc Shot)', test: (c) => ['Pedestal Up', 'Tilt Up', 'Arc Shot'].includes(c.camera) }],
    look: 'costume-idol',
  },
  'historical-realist': {
    label: '写实冷兵器 — heavy blades, mud and exhaustion, few blows, each one final',
    videoPhrase: 'brutal grounded cold-weapon combat, heavy swords and spears with real weight, short desperate exchanges, mud, sweat and ragged breath, the camera handheld close to the fighters, every blow final',
    videoPhraseZh: '残酷写实的冷兵器搏杀，刀枪沉重有真实分量，短促而拼命的交锋，泥泞、汗水与粗重喘息，手持摄影紧贴搏斗者，每一击都致命',
    cutSeconds: [2.5, 4],
    needs: [{ what: 'a handheld cut (Shake Slightly / Shake Strongly)', test: shaky }],
    look: 'costume-dark',
  },
  'bullet-time': {
    label: '子弹时间 — time freezes mid-move, the camera orbits, bullets trace trails, then snap to speed',
    videoPhrase: 'stylized bullet-time action, time slowing to a near freeze mid-move, the camera orbiting the frozen moment, bullets tracing visible rippling trails through the air, debris and shell casings suspended, then snapping back to full speed',
    videoPhraseZh: '风格化的子弹时间动作，动作进行中时间骤然放慢近乎静止，摄影机环绕凝固的瞬间，子弹在空气中划出清晰的波纹轨迹，碎片与弹壳悬浮半空，随后骤然恢复全速',
    cutSeconds: [3, 5],
    needs: [{ what: 'an Arc Shot around a frozen moment', test: (c) => c.camera === 'Arc Shot' }, { what: 'a slow-motion cut', test: saysSlowMo }],
    look: 'low-key',
  },
  superhero: {
    label: '超级英雄 — power reveals, low-angle hero framing, landings, spectacle',
    videoPhrase: 'large-scale superhero spectacle action, heroic low-angle framing, powers visibly igniting with glowing energy effects, a powerful three-point landing, sweeping destruction in the background, confident heroic poses',
    videoPhraseZh: '大场面超级英雄动作，英雄式低角度构图，超能力发动时能量光效清晰可见，强力的三点式落地，背景中大范围的破坏场面，自信的英雄姿态',
    cutSeconds: [2.5, 4.5],
    needs: [{ what: 'a low-angle hero cut (height low or ground)', test: (c) => c.height === 'low' || c.height === 'ground' }, { what: 'a slow-motion power reveal', test: saysSlowMo }],
    look: 'none',
  },
  'street-brawl': {
    label: '写实街头格斗 — raw handheld close-quarters fighting in cramped spaces',
    videoPhrase: 'raw handheld street brawl, messy desperate close-quarters fighting in a cramped space, bodies slammed into walls and doors, grappling and exhaustion, the camera jostled and close',
    videoPhraseZh: '粗粝的手持街头搏斗，狭窄空间里混乱拼命的近身肉搏，身体被狠狠撞向墙壁与门板，扭打缠斗、精疲力竭，摄影机贴身晃动',
    cutSeconds: [2, 3.5],
    needs: [{ what: 'a handheld cut (Shake Slightly / Shake Strongly)', test: shaky }],
    look: 'low-key',
  },
  'car-chase': {
    label: '飞车追逐 — low tracking alongside, driver inside vs cars outside, near misses, a crash',
    videoPhrase: 'high-speed car chase, low tracking shots racing alongside the cars, tyres screeching and drifting through tight turns, near misses with traffic, cutting between the tense driver inside and the speeding cars outside',
    videoPhraseZh: '高速飞车追逐，低机位跟拍与车辆并驾齐驱，轮胎尖啸着漂移过急弯，与车流惊险擦身而过，在车内紧张的驾驶者与车外飞驰的车辆之间交替切换',
    cutSeconds: [2, 3],
    needs: [{ what: 'a Tracking Shot alongside the cars', test: (c) => c.camera === 'Tracking Shot' }, { what: 'a cut inside the car (medium / close on the driver)', test: (c) => c.size === 'close' || c.size === 'medium' }],
    look: 'none',
  },
  // A fight in a horror story is a struggle against something stronger, not a duel
  // (cinematography-horror.md §7): no wire-work, no glowing beams, one clear image per beat.
  'horror-struggle': {
    label: '恐怖搏斗 — outmatched in the dark, short ugly confused moves, the threat half-seen, ritual tools physical',
    videoPhrase: 'a desperate struggle in the dark, the fighter outmatched, short ugly confused moves lit only by the swinging light, the threat half-seen, ritual tools kept physical with fire, sparks and smoke, every exchange ending worse for the hero',
    videoPhraseZh: '黑暗中的绝望挣扎，主角明显处于下风，动作短促、难看、混乱，只被摇晃的光源照亮，威胁只露出一半，法器保持实物质感，只有火焰、火星与烟，每一次交锋都让主角更糟',
    cutSeconds: [2.5, 4],
    needs: [{ what: 'a handheld cut (Shake Slightly / Shake Strongly)', test: shaky }, { what: 'a close insert on one clear image (the charm, the hand, the lid)', test: (c) => c.size === 'close' || c.size === 'extreme-close' }],
    look: 'horror',
  },
  // 丧尸动作 / 末日丧尸: survivors against a horde — the geography of the choke point, the mass
  // moving as one, makeshift blunt weapons, a bite shown by its consequence. Never gore.
  'zombie-horde': {
    label: '丧尸围城 — the horde as one mass, choke points and barricades, blunt makeshift weapons, the bite by its consequence',
    videoPhrase: 'desperate survival action against a horde of the infected, wide shots that show the choke point, the barricade and the way out, the horde surging forward as one mass, survivors swinging blunt makeshift weapons, short frantic exchanges, a bite shown only by its consequence, the camera handheld among the survivors',
    videoPhraseZh: '绝望的求生动作，对抗成群的感染者，全景交代瓶颈通道、路障与出口，尸潮如同一个整体涌来，幸存者挥舞临时找来的钝器，交锋短促慌乱，被咬只通过后果表现，摄影机手持混在幸存者之中',
    cutSeconds: [2.5, 4],
    needs: [{ what: 'a wide or high shot that shows the horde and the choke point', test: (c) => isWide(c) || c.height === 'high' || c.height === 'top' }, { what: 'a handheld cut among the survivors (Shake Slightly / Shake Strongly)', test: shaky }],
    look: 'horror',
  },
  none: null,
};

/** The action style in force, or null. */
export function actionOf(params) {
  return ACTION_STYLES[params?.action] || null;
}

/** An action style a genre names outright; anything less clear stays `none` and is asked. */
export function actionForGenre(genre) {
  const g = String(genre || '');
  if (ZOMBIE_RE.test(g) && (/动作|動作|打斗|打鬥|搏斗|搏鬥|求生|生存|围城|圍城|action|survival/i.test(g) || APOCALYPSE_RE.test(g))) return 'zombie-horde';
  if (/驱魔|驅魔|捉鬼|抓鬼|除灵|除靈|exorcis/i.test(g) || (HORROR_GENRE_RE.test(g) && /动作|動作|打斗|打鬥|搏斗|搏鬥|action/i.test(g))) return 'horror-struggle';
  if (/飞车|飛車|追车|追車|赛车|賽車|car ?chase/i.test(g)) return 'car-chase';
  if (/超级英雄|超級英雄|超能力|superhero/i.test(g)) return 'superhero';
  if (/子弹时间|子彈時間|bullet[- ]?time/i.test(g)) return 'bullet-time';
  if (/(科幻|未来|未來|赛博|賽博|sci-?fi|cyberpunk).*(动作|動作|打斗|打鬥)|(动作|動作|打斗|打鬥).*(科幻|未来|未來|赛博|賽博)/i.test(g)) return 'bullet-time';
  if (/枪战|槍戰|枪斗|槍鬥|杀手|殺手|gun ?fu|gunfight/i.test(g)) return 'gun-fu';
  if (/港式动作|港式動作|功夫|kung ?fu/i.test(g)) return 'hk-kungfu';
  if (/冷兵器|战争|戰爭|沙场|沙場/i.test(g)) return 'historical-realist';
  if (/(仙侠|仙俠|玄幻|武侠|武俠).*(动作|動作|打斗|打鬥|武打)|(动作|動作|打斗|打鬥|武打).*(仙侠|仙俠|玄幻|武侠|武俠)/.test(g)) return 'wuxia-fantasy';
  if (/街头|街頭|格斗|格鬥|黑帮|黑幫|brawl/i.test(g)) return 'street-brawl';
  return 'none';
}

/** The hard rules every fight segment is held to; `segment.actionExceptions` may waive one when the user asks. */
export const ACTION_RULES = ['open-wide', 'one-move', 'impact-reaction', 'no-graphic'];
export const ACTION_MOVE_KINDS = ['strike', 'kick', 'shot', 'slash', 'stab', 'block', 'dodge', 'throw', 'grapple', 'fall', 'leap', 'draw', 'reload', 'power', 'stance', 'chase', 'swerve', 'crash', 'none'];
/** What a video model performs one of per cut: a blow, a shot, a throw, a manoeuvre. */
export const MOVE_VERBS_EN = ['punches', 'kicks', 'strikes', 'hits', 'slashes', 'stabs', 'shoots', 'fires', 'blocks', 'parries', 'throws', 'flips', 'elbows', 'knees', 'headbutts', 'sweeps', 'chops', 'thrusts', 'slams', 'swings', 'tackles', 'dodges', 'swerves', 'drifts', 'rams', 'crashes'];
export const MOVE_VERBS_ZH = ['出拳', '挥拳', '踢', '劈', '砍', '刺', '捅', '开枪', '開槍', '射击', '射擊', '格挡', '格擋', '摔', '扫腿', '掃腿', '肘击', '肘擊', '膝撞', '撞向', '闪避', '閃避', '漂移', '撞车', '撞車'];
const CHAIN_RE = /\b(then|and then|followed by|combo|in quick succession|one after another)\b|然后|然後|接着|接著|随即|隨即|连环|連環|连续|連續/i;
const BLOOD_RE = /\bblood(y|ied)?\b|\bgore\b|\bwounds?\b|\bbleed(s|ing)?\b|血|伤口|傷口/i;
/** What providers refuse outright even when blood is allowed. */
const GRAPHIC_RE = /\bdismember\w*|\bdecapitat\w*|\bbeheaded?\b|\bsevered (head|limb|arm|leg|hand)s?\b|\bentrails\b|\bguts spill\w*|\bdisembowel\w*|断肢|斷肢|斩首|斬首|砍头|砍頭|内脏|內臟|开膛|開膛/i;
/**
 * Films, franchises, characters and performers a prompt must never name: the model pulls in their
 * faces and look, and content filters flag them. Describe the camera, the rhythm and the movement.
 */
export const IP_NAMES_RE = /\bjohn wick\b|\bmatrix\b|\bmarvel\b|\bavengers?\b|\bspider-?man\b|\biron ?man\b|\bcaptain america\b|\bthor\b|\bhulk\b|\bbatman\b|\bsuperman\b|\bneo\b|\bkeanu\b|\bbruce lee\b|\bjackie chan\b|\bdonnie yen\b|\bjet li\b|\bip man\b|\bcrouching tiger\b|\bjason bourne\b|\bfast (and|&) furious\b|\bmission impossible\b|\boldboy\b|约翰·?威克|約翰·?威克|黑客帝国|駭客任務|漫威|复仇者|復仇者|蜘蛛侠|蜘蛛俠|钢铁侠|鋼鐵俠|李小龙|李小龍|成龙|成龍|甄子丹|李连杰|李連杰|叶问|葉問|卧虎藏龙|臥虎藏龍|速度与激情|速度與激情|碟中谍|不可能的任務/i;

// ── composition ─────────────────────────────────────────────────────────────

/**
 * What the frame is built for (`params.composition`, overridable per segment with
 * `segment.composition`). `standard` adds nothing. `art-first` (艺术优先) puts the composition
 * before coverage in any genre: every cut names its composition devices (COMPOSITION_DEVICES),
 * whose phrases go in the frame; at least `signatureShare` of a segment's cuts use a signature
 * device; every segment steps back at least once (a wide; on a vertical ratio a medium-wide or medium will do); the prompt carries a Composition line.
 */
export const COMPOSITION_DEVICES = {
  'negative-space': 'vast negative space',
  symmetry: 'perfectly symmetrical composition',
  'grand-scale': 'monumental scale with small figures in an immense space',
  'frame-in-frame': 'framed within a frame',
  'leading-lines': 'strong leading lines',
  silhouette: 'a stark silhouette against the light',
  'layered-depth': 'layered foreground, midground and background',
  'color-block': 'bold blocks of flat colour',
  'top-down': 'a graphic top-down view',
  thirds: 'the subject placed on a third',
};
export const COMPOSITION_DEVICES_ZH = {
  'negative-space': '大面积留白', symmetry: '严格对称构图', 'grand-scale': '宏大壮观的空间中人物渺小',
  'frame-in-frame': '框中框构图', 'leading-lines': '强烈的引导线', silhouette: '逆光中的鲜明剪影',
  'layered-depth': '前中后景层次分明', 'color-block': '大块平涂色块', 'top-down': '图形化的俯视构图', thirds: '主体位于三分线',
};
export const COMPOSITION_STYLES = {
  standard: null,
  'art-first': {
    label: '艺术优先 — composition before coverage: negative space, symmetry, monumental scale',
    videoPhrase: 'art-first composition, every frame composed like a painting, vast negative space, rigorous symmetry, monumental scale with small figures in immense spaces, strong graphic geometry, a patient steady camera',
    videoPhraseZh: '艺术优先的构图，每一帧都如画作般经营，大面积留白，严谨对称，宏大壮观的空间中人物渺小，强烈的几何图形感，耐心稳定的镜头',
    signature: ['negative-space', 'symmetry', 'grand-scale'],
    signatureShare: 0.5,
    widePerSegment: 1,
    cutSeconds: [3, 6],
  },
};
export const COMPOSITION_RULES = ['composition-device', 'signature-share', 'art-wide'];

/** The composition style this segment is framed in: its own, else the drama's. */
export function compositionOf(seg, params) {
  return COMPOSITION_STYLES[seg?.composition || params?.composition] || null;
}

/** A genre that asks for art-house framing. */
export function compositionForGenre(genre) {
  return /艺术|藝術|文艺|文藝|唯美构图|唯美構圖|art-?house|art-?first|arthouse/i.test(String(genre || '')) ? 'art-first' : 'standard';
}

// ── grammar ─────────────────────────────────────────────────────────────────

/**
 * How a segment is cut. A drama is set up on independent axes — render style, cinematography (the
 * light), register (the lines), action style, comedy style — and each storyboard segment then has
 * one or more **grammars**: its own `segment.grammar` (a string or an array), else
 * `params.grammar`. `drama` adds nothing to the base rules; `action` cuts a fight in
 * `params.action`'s style; `faceslap` cuts a 打脸 payoff; `comedy` cuts a gag in `params.comedy`'s
 * style. Grammars combine: `['action', 'comedy']` is a comic fight, and every rule of each applies.
 * Guide: reference/grammar.md.
 */
export const GRAMMARS = ['drama', 'action', 'faceslap', 'comedy', 'horror'];
export const FACESLAP_RULES = ['reveal-insert', 'reaction-chain'];
export const COMEDY_RULES = ['punchline-reaction', 'setup-first'];
export const HORROR_RULES = ['horror-hold', 'still-reveal', 'dread-pace', 'scare-ration', 'reveal-ladder'];
/** Every rule a segment may waive through `exceptions` when the user asks. */
export const GRAMMAR_RULES = [...ACTION_RULES, ...FACESLAP_RULES, ...COMEDY_RULES, ...HORROR_RULES, ...COMPOSITION_RULES];
export const GAG_KINDS = ['setup', 'build', 'punchline'];

/** 爽剧打脸: the turning of the tables — pressure, the proof, a cascade of faces. */
export const FACESLAP = {
  label: '爽剧打脸 — the underestimated hero, the proof in close-up, a cascade of stunned faces',
  videoPhrase: 'a triumphant turning-the-tables payoff, the underestimated hero framed from a low angle with unhurried confidence, the proof revealed in a decisive close-up, a cascade of stunned faces as the whole room changes its tune',
  videoPhraseZh: '扬眉吐气的反转打脸，被看低的主角以低角度从容亮相，证据在果断的特写中揭晓，众人震惊的表情接连出现，全场态度瞬间反转',
  minReactions: 2,
};
/**
 * 恐怖: the scare cycle (reference/grammar-horror.md). A horror segment is cut by rhythm, not by
 * coverage: quiet → build → false alarm → relief → the real scare → aftermath. A cut may be marked
 * `scare: false-alarm | scare | reveal`; a cut where the threat is present or implied names its rung
 * on the reveal ladder `threat: sound | trace | shape | part | full`. Holds may run past
 * `params.maxCutSeconds`, up to `maxHoldSeconds`.
 */
export const SCARE_CUTS = ['false-alarm', 'scare', 'reveal'];
export const THREAT_RUNGS = ['sound', 'trace', 'shape', 'part', 'full'];
export const HORROR = {
  label: '恐怖 — the scare cycle: long holds, the threat withheld, one short scare after the silence',
  videoPhrase: 'a slow-burn horror build, long uneasy holds in which almost nothing moves, the threat kept unseen, in shadow or out of focus, near silence before anything happens',
  videoPhraseZh: '慢热的恐怖铺垫，长时间不安的停留，画面里几乎没有动静，威胁始终不露面，藏在阴影或失焦处，事情发生前近乎寂静',
  // A scare is preceded by a hold of this long in the same generation.
  holdSeconds: 4,
  // A dread hold may run this long, past params.maxCutSeconds.
  maxHoldSeconds: 10,
  // Dread passages average at least this per cut (≤ 1 cut per 4 s).
  dreadCutSeconds: 4,
  // About one real scare per this many seconds of the episode.
  secondsPerScare: 20,
  // The full reveal is brief.
  revealMaxSeconds: 3,
  // The camera never moves into a reveal — except the jolt (a shake) or a camera a character holds.
  stillCameras: ['Static Shot', 'Shake Slightly', 'Shake Strongly', 'POV'],
  // A horror segment's prompt beyond this many characters averages into a bland, bright frame (advisory).
  maxPromptChars: 4000,
};
/**
 * How a horror drama scares (`params.horrorStyle`). `dread` (slow-burn: J-horror, psychological,
 * 灵异) rations the scares and shows the threat in full once, late. `jump` (the haunted-house
 * jump-scare film, 惊吓, short vertical horror) hits more often, sets up each hit with fake-outs, and
 * may flash the threat in full on every scare — briefly. Both keep the hold before the scare and
 * the still camera on it: that is what makes a jump scare land instead of feel cheap.
 */
export const HORROR_STYLES = {
  dread: {
    label: '慢热惊悚 — few scares, long holds, the threat shown in full once and late',
    secondsPerScare: 20,
    falseAlarmsPerScare: 1,
    fullOnce: true,
    fullLate: true,
    fullMaxSeconds: 3,
  },
  jump: {
    label: '惊吓 — a hit every 12 s or so, fake-outs before the real one, the threat flashing in full on the scare',
    videoPhrase: 'sudden hard scares after quiet, the threat appearing without warning in a flash of light or between cuts, gone as fast',
    videoPhraseZh: '寂静之后的突然惊吓，威胁毫无预兆地在一道闪光或剪辑之间出现，又转瞬消失',
    secondsPerScare: 12,
    falseAlarmsPerScare: 2,
    fullOnce: false,
    fullLate: false,
    fullMaxSeconds: 2,
  },
};
export function horrorStyleOf(params) {
  return HORROR_STYLES[params?.horrorStyle] || HORROR_STYLES.dread;
}
/** 惊吓 / 吓人 / jump scare / 鬼屋 / 密室 → jump; everything else horror is dread. */
export function horrorStyleForGenre(genre) {
  return /惊吓|驚嚇|吓人|嚇人|jump ?scare|鬼屋|密室|haunted house|funhouse/i.test(String(genre || '')) ? 'jump' : 'dread';
}
/** The threat kinds: one presence held back, or a horde seen once it breaks out. */
export const THREAT_KINDS = ['single', 'horde'];
/** A horror look (either era). */
export const isHorrorLook = (params) => Boolean(cinematographyOf(params)?.horror);
const isRealScare = (c) => c?.scare === 'scare' || c?.scare === 'reveal';
/** The longest a cut in this segment may run: horror holds go past params.maxCutSeconds. */
export function maxCutFor(seg, params) {
  return grammarsOf(seg, params).includes('horror') ? Math.max(Number(params.maxCutSeconds) || 0, HORROR.maxHoldSeconds) : Number(params.maxCutSeconds);
}

/** The 爽点 types a 打脸 payoff is the natural way to cut. */
export const FACESLAP_SATISFACTION = ['打脸', '身份揭露', '智商碾压', '复仇'];

/**
 * Comedy styles (`params.comedy`). `hold` is how long the laugh is given: the reaction after a
 * punchline, or the punchline itself held that long plus a second.
 */
export const COMEDY_STYLES = {
  slapstick: {
    label: '无厘头喜剧 — big physical gags, crash zooms on stunned faces, whip pans, cartoon sound',
    videoPhrase: 'exaggerated slapstick comedy, big physical gags and rubber-faced reactions, snappy crash zooms onto stunned faces, whip pans and freeze-frame beats, cartoonish sound-effect timing',
    videoPhraseZh: '夸张的无厘头喜剧，大幅度肢体笑料与夸张表情反应，快速推镜怼脸，甩镜与定格笑点，卡通式音效节奏',
    hold: 2,
    cutSeconds: [2, 3],
    needs: [{ what: 'a crash zoom (Zoom In) onto a face', test: (c) => c.camera === 'Zoom In' }],
  },
  deadpan: {
    label: '冷面处境喜剧 — static symmetrical frames held a beat too long, straight faces, the awkward silence',
    videoPhrase: 'deadpan situational comedy, symmetrical static frames held a beat too long, characters reacting with blank straight faces, the awkward silence itself as the joke, no mugging',
    videoPhraseZh: '冷面处境喜剧，对称的固定机位画面刻意多停一拍，角色面无表情地反应，尴尬的沉默本身就是笑点，不做夸张表情',
    hold: 3,
    cutSeconds: [3, 5],
    needs: [{ what: 'a locked-off wide or medium (Static Shot)', test: (c) => c.camera === 'Static Shot' && (isWide(c) || c.size === 'medium-wide' || c.size === 'medium') }],
  },
  romcom: {
    label: '甜宠喜剧 — flustered blushes and double-takes, misunderstandings in bright frames, cute timing',
    videoPhrase: 'light romantic comedy, embarrassed blushes and flustered double-takes, misunderstandings played out in bright cheerful frames, cute comic timing with playful pops of sound',
    videoPhraseZh: '轻快的甜宠喜剧，害羞脸红与慌乱的二次反应，误会在明亮欢快的画面里上演，可爱俏皮的喜剧节奏与音效点缀',
    hold: 2,
    cutSeconds: [2, 4],
    needs: [{ what: 'a close-up reaction (the blush, the double-take)', test: (c) => c.purpose?.kind === 'reaction' && (c.size === 'close' || c.size === 'extreme-close') }],
  },
  none: null,
};

export function comedyOf(params) {
  return COMEDY_STYLES[params?.comedy] || null;
}

/** The grammars a segment is cut in: its own, else the drama's default. `action: true` is the old spelling of `grammar: 'action'`. */
export function grammarsOf(seg, params) {
  const own = asList(seg?.grammar).map(String);
  const list = own.length ? own : [String(params?.grammar || 'drama')];
  if (seg?.action === true && !list.includes('action')) list.push('action');
  return uniq(list);
}

/** The rules waived for this segment on the user's request: `exceptions` (or the old `actionExceptions`). */
function waivedRules(seg) {
  const map = new Map();
  for (const x of [...asList(seg?.exceptions), ...asList(seg?.actionExceptions)]) {
    if (GRAMMAR_RULES.includes(x?.rule) && String(x.reason || '').trim()) map.set(x.rule, x.reason);
  }
  return map;
}

/** A comedy genre makes comedy the default grammar; everything else is drama. */
export function grammarForGenre(genre) {
  const g = String(genre || '');
  if (/喜剧|喜劇|搞笑|爆笑|无厘头|無厘頭|沙雕|comedy|sitcom/i.test(g)) return 'comedy';
  return HORROR_GENRE_RE.test(g) ? 'horror' : 'drama';
}

/** The comedy style a comedy genre implies; `none` when the genre is not a comedy. */
export function comedyForGenre(genre) {
  const g = String(genre || '');
  if (grammarForGenre(g) !== 'comedy') return 'none';
  if (/冷面|处境|處境|sitcom|deadpan/i.test(g)) return 'deadpan';
  if (/甜宠|甜寵|恋爱|戀愛|爱情|愛情|浪漫|romcom|romantic/i.test(g)) return 'romcom';
  return 'slapstick';
}

/** The labelled lines a segment's prompt carries for its grammars, in the prompt's language. */
export function grammarLines(seg, params, lang = 'en') {
  const g = grammarsOf(seg, params);
  const zh = lang === 'zh';
  const out = [];
  const action = actionOf(params), comedy = comedyOf(params);
  if (g.includes('action') && action) out.push(zh ? `动作：${action.videoPhraseZh}。` : `Action: ${action.videoPhrase}.`);
  if (g.includes('faceslap')) out.push(zh ? `爽点：${FACESLAP.videoPhraseZh}。` : `Payoff: ${FACESLAP.videoPhrase}.`);
  if (g.includes('comedy') && comedy) out.push(zh ? `喜剧：${comedy.videoPhraseZh}。` : `Comedy: ${comedy.videoPhrase}.`);
  if (g.includes('horror')) {
    const hs = horrorStyleOf(params);
    const extra = hs.videoPhrase ? (zh ? `，${hs.videoPhraseZh}` : `, ${hs.videoPhrase}`) : '';
    out.push(zh ? `恐怖：${HORROR.videoPhraseZh}${extra}。` : `Horror: ${HORROR.videoPhrase}${extra}.`);
  }
  const art = compositionOf(seg, params);
  if (art) out.push(zh ? `构图：${art.videoPhraseZh}。` : `Composition: ${art.videoPhrase}.`);
  return out;
}

// ── format ──────────────────────────────────────────────────────────────────

/**
 * What is being made (`params.format`). The pipeline is the same — outline units, scripts,
 * storyboards — and so is the story structure; what changes is the unit's length and the rhythm it
 * is held to. `short` 短剧: 1–3 minute episodes, a hook and a cliff every episode. `medium` 中剧:
 * 4–15 minute episodes, the same series mechanics at a slower pulse. `movie` 电影: one film written
 * as ~5-minute parts (段) — each part a unit with its own turn, but no paywall and no cliff at every
 * cut, only at the act breaks. Guide: reference/format.md.
 */
export const FORMATS = {
  short: { label: '短剧', unit: '集', minutes: [1, 3], ratio: '9:16', hookSeconds: 15, turnSeconds: 30, maxConsecutiveLines: 3, minActionRatio: 0.35, hookEveryUnit: true, cliff: 'every' },
  medium: { label: '中剧', unit: '集', minutes: [4, 15], ratio: '16:9', hookSeconds: 30, turnSeconds: 60, maxConsecutiveLines: 4, minActionRatio: 0.3, hookEveryUnit: true, cliff: 'every' },
  movie: { label: '电影', unit: '段', minutes: [3, 8], ratio: '16:9', hookSeconds: 60, turnSeconds: 90, maxConsecutiveLines: 5, minActionRatio: 0.25, hookEveryUnit: false, cliff: 'act' },
};
/** The episode length the genre research is written for; `span` converts from it. */
export const SHORT_EPISODE_MINUTES = 1.5;

export function formatOf(params) {
  return FORMATS[params?.format] || FORMATS.short;
}

/**
 * A count the rules state in short-drama episodes, in this format's units. A series converts by
 * runtime (three 1.5-minute episodes are one 5-minute episode); a movie, which is not paced like a
 * paywalled series, converts by share of the film when the rule gives one.
 */
export function span(params, shortEps, movieShare) {
  const f = params?.format || 'short';
  if (f === 'short') return shortEps;
  const N = Number(params?.episodes) || 1;
  if (f === 'movie' && movieShare != null) return Math.max(1, Math.round(movieShare * N));
  return Math.max(1, Math.round((shortEps * SHORT_EPISODE_MINUTES) / (Number(params?.minutesPerEpisode) || SHORT_EPISODE_MINUTES)));
}

/** Whether the run is at least as long as `shortEps` short-drama episodes (by runtime outside `short`). */
export function runsAtLeast(params, shortEps) {
  const N = Number(params?.episodes) || 0;
  if ((params?.format || 'short') === 'short') return N >= shortEps;
  return N * (Number(params?.minutesPerEpisode) || SHORT_EPISODE_MINUTES) >= shortEps * SHORT_EPISODE_MINUTES;
}

/** The format a genre or an episode length implies: 电影 / 微电影 / movie → movie, over 3 minutes → medium. */
export function formatForGenre(genre, minutes) {
  if (/电影|電影|微电影|微電影|movie|film/i.test(String(genre || ''))) return 'movie';
  if (/中剧|中劇|横屏剧|橫屏劇/.test(String(genre || '')) || Number(minutes) > 3) return 'medium';
  return 'short';
}

/** Whether this unit ends an act (a structure phase) other than the last — where a movie cliffs. */
function endsAct(project, ep) {
  const phases = project.outline?.structure || [];
  return phases.slice(0, -1).some((ph) => Array.isArray(ph.episodes) && Number(ph.episodes[1]) === Number(ep));
}

// ── story genres ────────────────────────────────────────────────────────────

/**
 * How the story is written, per genre (`params.story`, a list: genres combine — 复仇 + 甜宠 is
 * the commonest 短剧 there is). Each genre adds an outline ledger the gates can count, character
 * fields, and a few script markers; its rules are in reference/story-<key>.md. The thresholds come
 * from the genre research in those guides and are defaults: `outline.storyExceptions` waives a rule
 * for the whole drama when the user asks.
 */
export const STORY_GENRES = {
  revenge: { label: '复仇 / 逆袭', rules: ['first-payback', 'payback-gap', 'payback-ledger', 'setup-before-payback', 'tiers-ascending', 'big-payback-cadence', 'hero-delivers'] },
  sweet: { label: '甜宠', rules: ['sweet-share', 'sweet-gap', 'meet-bind', 'first-touch', 'first-kiss', 'midpoint-confession', 'misunderstanding-run', 'black-moment', 'he-ending'] },
  mystery: { label: '悬疑', rules: ['central-question', 'culprit-early', 'clue-count', 'clue-lead', 'clue-echo', 'red-herrings', 'open-questions', 'clue-on-screen'] },
  comedy: { label: '喜剧', rules: ['comic-premise', 'comic-cast', 'running-gags', 'gag-density', 'gag-setup', 'punchline-brevity'] },
  angst: { label: '虐恋 / 追妻火葬场', rules: ['abuse-cap', 'turn-timing', 'regret-outweighs', 'pursuit-length', 'release-cadence', 'engineered-misbelief', 'exit-by-choice', 'costly-regret', 'ending-contract', 'male-lead-red-lines'] },
  family: { label: '家庭伦理', rules: ['family-web', 'every-member-resolves', 'tear-cadence', 'public-vindication', 'secret-hygiene', 'earned-reconciliation', 'child-compliance'] },
  palace: { label: '宫斗 / 权谋', rules: ['scheme-setup', 'no-teleported-evidence', 'authority-not-rescue', 'competent-antagonist', 'rank-climb', 'faction-realignment', 'moral-capital'] },
  cultivation: { label: '玄幻 / 修仙 / 系统', rules: ['golden-finger', 'upgrade-cadence', 'no-level-skip', 'cause-and-cost', 'foe-known', 'peak-held', 'hidden-master-reveals'] },
  scifi: { label: '科幻', rules: ['novum-first', 'one-novum', 'rule-costs', 'show-before-use', 'countdown', 'loops', 'foreknowledge', 'midpoint-turn'] },
  horror: { label: '恐怖 / 灵异 / 惊悚', rules: ['scare-cadence', 'false-alarms', 'early-threat', 'hide-the-monster', 'fair-rules', 'rule-horror', 'mainland-explanation'] },
};
/** Where the drama is released: `mainland` holds the supernatural to a rational explanation, `overseas` does not. */
export const MARKETS = ['mainland', 'overseas'];
export const ANGST_ENDINGS = ['HE', 'HE-second', 'BE', 'OE'];
export const ANGST_KINDS = ['虐', '悔', '追', '糖'];
/** What the male lead may never do to her — regulators and audiences both refuse it. */
const ANGST_RED_LINES_RE = /掌掴|扇耳光|扇她|逼.{0,4}下跪|扔钱|下药|迷药|挖肾|取肾|家暴|囚禁|强吻|强迫|刀抵|打她|殴打/;
export const FAMILY_END_STATES = ['和解', '清醒切割', '惩戒', '离世'];
export const SCHEME_STAKES = ['minor', 'major', 'master'];
export const SCHEME_OUTCOMES = ['success', 'countered', 'backfired'];
export const START_POWERS = ['废柴', '隐藏大佬', '满级'];
export const NOVUM_RULE_KINDS = ['power', 'limit', 'cost', 'trigger', 'exception'];
export const SCARE_TYPES = ['氛围', '假警报', '惊吓', '揭示', '规则惩罚'];
/** Mainland releases explain the threat by one of these; the supernatural stays overseas. */
export const RATIONAL_EXPLANATIONS = ['人为', '幻觉', '科学', '骗局', '精神'];
export const STORY_RULES = Object.values(STORY_GENRES).flatMap((g) => g.rules);
/** 爽点 types that pay a revenge back; the sweet ones. */
export const PAYBACK_TYPES = ['打脸', '复仇', '身份揭露', '智商碾压'];
export const SWEET_TYPES = ['强宠', '情感释放'];
export const PAYBACK_SCALES = ['small', 'big', 'final'];
export const ROMANCE_MILESTONES = ['meet', 'bind', 'spark', 'touch', 'jealousy', 'protect', 'kiss', 'confession', 'misunderstanding', 'reconcile', 'public', 'black-moment', 'commit'];
export const MYSTERY_MODES = ['whodunit', 'inverted', 'thriller'];
export const MYSTERY_ROLES = ['investigator', 'culprit', 'accomplice', 'suspect', 'unreliable-ally', 'victim', 'witness'];
export const COMIC_ROLES = ['逗', '捧', 'both'];

/** The drama's story genres, as a list of known keys. */
export function storyOf(params) {
  return asList(params?.story).map(String).filter((k) => Object.hasOwn(STORY_GENRES, k));
}

/** The story genres a genre string names. */
export function storyForGenre(genre) {
  const g = String(genre || '');
  const out = [];
  if (/复仇|復仇|逆袭|逆襲|战神|戰神|赘婿|贅婿|打脸|打臉|重生|真假千金|虐渣|revenge|underdog/i.test(g)) out.push('revenge');
  if (/甜宠|甜寵|恋爱|戀愛|爱情|愛情|先婚后爱|先婚後愛|闪婚|閃婚|霸总|霸總|契约婚|契約婚|浪漫|romance|romcom/i.test(g)) out.push('sweet');
  if (/悬疑|懸疑|推理|刑侦|刑偵|惊悚|驚悚|探案|mystery|thriller|detective/i.test(g)) out.push('mystery');
  if (/喜剧|喜劇|搞笑|爆笑|沙雕|无厘头|無厘頭|comedy|sitcom/i.test(g)) out.push('comedy');
  if (/虐恋|虐戀|虐心|追妻|火葬场|火葬場|替身|白月光|带球跑|帶球跑|angst/i.test(g)) out.push('angst');
  if (/家庭|伦理|倫理|婆媳|萌宝|萌寶|认亲|認親|寻亲|尋親|亲情|親情|豪门恩怨|豪門恩怨|family/i.test(g)) out.push('family');
  if (/宫斗|宮鬥|宅斗|宅鬥|权谋|權謀|夺嫡|奪嫡|palace intrigue/i.test(g)) out.push('palace');
  if (/修仙|玄幻|系统|系統|异能|異能|升级|升級|神医|神醫|cultivation|xianxia|litrpg/i.test(g)) out.push('cultivation');
  if (/科幻|末世|末日|废土|廢土|时间循环|時間循環|穿越时空|穿越時空|赛博|賽博|星际|星際|未来|未來|囤货|囤貨|sci-?fi|science fiction|cyberpunk/i.test(g)) out.push('scifi');
  if (HORROR_GENRE_RE.test(g) || /惊悚|驚悚|民俗/.test(g)) out.push('horror');
  return out;
}

/** The story rules waived for the whole drama, on the user's request. */
function storyWaived(project) {
  const map = new Map();
  for (const x of asList(project.outline?.storyExceptions)) if (STORY_RULES.includes(x?.rule) && String(x.reason || '').trim()) map.set(x.rule, x.reason);
  return map;
}

/** The outline phase an episode belongs to. */
function phaseOfEp(project, ep) {
  return (project.outline?.structure || []).find((s) => Array.isArray(s.episodes) && ep >= Number(s.episodes[0]) && ep <= Number(s.episodes[1]))?.phase || '';
}

/** The longest run of consecutive outline episodes for which `pred` holds: `{ len, from }`. */
function longestRun(episodes, pred) {
  let best = { len: 0, from: 0 }, len = 0, from = 0;
  for (const e of episodes) {
    if (pred(e)) { if (!len) from = e.ep; len += 1; if (len > best.len) best = { len, from }; } else len = 0;
  }
  return best;
}

/** Outline episodes, in order. */
function outlineEpisodes(project) {
  return [...(project.outline?.episodes || [])].sort((a, b) => Number(a.ep) - Number(b.ep));
}

/** Script beats of an episode, flattened with where they sit. */
function scriptBeats(e) {
  return (e.scenes || []).flatMap((sc, si) => (sc.flow || []).map((b, bi) => ({ b, si: si + 1, bi: bi + 1 })));
}

/** `T1.5` / `f/2` / `2.8` → 1.5 / 2 / 2.8; NaN when there is no number. */
export function stopNumber(stop) {
  const m = String(stop || '').match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : NaN;
}

const LANG_TAGS = { zh: 'Chinese', en: 'English', ja: 'Japanese', ko: 'Korean', fr: 'French', de: 'German', es: 'Spanish' };
const QUOTE_RE = /[「」『』“”]/;
const QUOTE_RE_G = /[「」『』“”"]/g;
const QUOTED_LINE_RE = /["“「『][^"”」』]{2,}["”」』]/;
const ETHNICITY_RE = /\b(asian|chinese|han|japanese|korean|caucasian|european|african|black|white|latino|latina|hispanic|middle[- ]eastern|arab|indian|south asian|southeast asian|mixed[- ]race|indigenous|slavic|nordic|mediterranean)\b/i;
const ERA_RE = /\b(1[0-9]{3}s?|20[0-9]{2}s?|century|era|contemporary|modern[- ]day|present[- ]day|republican|dynasty|medieval|victorian|edwardian|futuristic|ancient|post-war|prewar|wartime|1990s|2000s|2010s|2020s)\b/i;
const CJK_RE = /[㐀-鿿]/;

// ── small helpers ───────────────────────────────────────────────────────────

export const nonWhitespace = (s) => String(s ?? '').replace(/\s+/g, '').length;
export const lineSeconds = (line, params) => nonWhitespace(line) / params.charsPerSecond;
const round2 = (n) => Math.round(n * 100) / 100;
const pad2 = (n) => String(n).padStart(2, '0');
const uniq = (arr) => [...new Set(arr)];
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

export function slug(name) {
  return String(name ?? '')
    .trim()
    .replace(/[\\/:*?"<>|#%&{}$!'`@+=~^\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase() || 'untitled';
}

export function paramsOf(project) {
  const p = { ...DEFAULT_PARAMS, ...(project.params || {}) };
  p.thresholds = { ...DEFAULT_PARAMS.thresholds, ...(project.params?.thresholds || {}) };
  // Named, or read from the look, so a later change of look carries the level with it.
  if (project.params?.foregroundLevel == null) p.foregroundLevel = foregroundForLook(p);
  // The model decides how long a segment may be; an explicit param still wins, but it is then gated.
  const mode = videoModel(p);
  if (project.params?.maxSegmentSeconds == null) p.maxSegmentSeconds = mode.maxSegmentSeconds;
  if (project.params?.minSegmentSeconds == null) p.minSegmentSeconds = mode.minSegmentSeconds;
  if (project.params?.maxAudioRefs == null) p.maxAudioRefs = mode.maxAudioRefs;
  if (project.params?.maxVideoRefs == null) p.maxVideoRefs = mode.maxVideoRefs;
  // `auto` is the default, but a model without an autoDuration parameter has to be told a duration.
  if (project.params?.videoDuration == null && !mode.autoDuration) p.videoDuration = 'fixed';
  // The register is the drama's spoken 语体; the accent the video model is told to speak follows it.
  p.register = normalizeRegister(p.register);
  if (!String(p.speechAccent || '').trim() && REGISTER_ACCENT[p.register]) p.speechAccent = REGISTER_ACCENT[p.register][mode.promptLang === 'zh' ? 'zh' : 'en'];
  // The rhythm follows the format unless the project sets it.
  const fmt = FORMATS[p.format] || FORMATS.short;
  for (const key of ['hookSeconds', 'turnSeconds', 'maxConsecutiveLines', 'minActionRatio']) if (project.params?.[key] == null) p[key] = fmt[key];
  if (p.thresholds.maxPrimaryScenes == null) {
    const eps = Number(p.episodes) || 0;
    p.thresholds.maxPrimaryScenes = Math.min(15, Math.max(5, 4 + Math.ceil(eps / 10)));
  }
  return p;
}

export function langTag(lang) {
  return LANG_TAGS[String(lang || 'zh').toLowerCase()] || 'Chinese';
}

/** Names/aliases that must not appear in English prompts. */
export function forbiddenNames(project) {
  const out = [];
  for (const c of project.characters || []) {
    for (const n of [c.name, ...(c.aliases || []), c.disguise?.name]) if (n && String(n).trim().length >= 2) out.push(String(n).trim());
  }
  return uniq(out);
}

export function containsName(text, name) {
  if (!text || !name) return false;
  if (CJK_RE.test(name)) return text.includes(name);
  return new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text);
}

function promptTokens(text) {
  const t = foldZh(text);
  const words = t.match(/[a-z0-9']+/g) || [];
  // Chinese has no spaces: compare character bigrams inside each run of CJK characters.
  const bigrams = [];
  for (const run of t.match(/[\u3400-\u9fff]+/g) || []) for (let i = 0; i + 1 < run.length; i++) bigrams.push(run.slice(i, i + 2));
  return new Set([...words, ...bigrams]);
}

export function jaccard(a, b) {
  const wa = promptTokens(a);
  const wb = promptTokens(b);
  if (wa.size < 8 || wb.size < 8) return 0;
  let inter = 0;
  for (const w of wa) if (wb.has(w)) inter += 1;
  return inter / (wa.size + wb.size - inter);
}

export function isEnglish(text) {
  return !CJK_RE.test(String(text ?? ''));
}

function beatsOfEpisode(project, ep) {
  return (project.outline?.beats || []).filter((b) => Number(b.episode) === Number(ep));
}

function sceneById(project, id) {
  return (project.scenes || []).find((s) => s.id === id);
}
function characterById(project, id) {
  return (project.characters || []).find((c) => c.id === id);
}
/**
 * The name the drama's own documents use for a character in episode `ep`. A character with
 * `disguise: {name, revealEpisode}` goes by the disguise name before the reveal, so an episode's
 * script, polish sheet and segment sheet never spoil who they are. Without `ep` it is the real name.
 */
export function displayName(project, id, ep) {
  const c = characterById(project, id);
  if (!c) return id;
  const d = c.disguise;
  if (isObject(d) && String(d.name || '').trim() && ep != null && Number(ep) < Number(d.revealEpisode)) return String(d.name).trim();
  return c.name || id;
}
function propById(project, id) {
  return (project.props || []).find((p) => p.id === id);
}

// ── screenplay craft helpers ────────────────────────────────────────────────

/** Every beat of the episode with its cumulative start/end second, in order. */
export function beatOffsets(episode, params) {
  const out = [];
  let t = 0;
  (episode.scenes || []).forEach((sc, si) => {
    (sc.flow || []).forEach((b, bi) => {
      const secs = beatSeconds(b, params);
      out.push({ si: si + 1, bi: bi + 1, start: t, end: t + secs, beat: b });
      t += secs;
    });
  });
  return out;
}

/** The beat a `[sceneIndex, beatIndex]` pointer names, or null. */
export function beatAt(episode, ref) {
  if (!Array.isArray(ref) || ref.length !== 2) return null;
  const [si, bi] = ref.map(Number);
  return ((episode.scenes || [])[si - 1]?.flow || [])[bi - 1] || null;
}

/**
 * Where the episode turns: the hook, every beat marked `turn`, the 爽点 and the cliff (the end).
 * The 30-second rule is measured between consecutive points.
 */
export function turnPoints(episode, params) {
  const offsets = beatOffsets(episode, params);
  const points = [];
  const find = (ref) => offsets.find((o) => Array.isArray(ref) && o.si === Number(ref[0]) && o.bi === Number(ref[1]));
  const hook = find(episode.hookBeat);
  if (hook) points.push({ at: hook.start, what: 'hook' });
  for (const o of offsets) if (o.beat.turn === true) points.push({ at: o.start, what: `turn S${o.si} b${o.bi}` });
  const sat = find(episode.satisfactionBeat);
  if (sat) points.push({ at: sat.start, what: '爽点' });
  if (offsets.length) points.push({ at: offsets[offsets.length - 1].end, what: 'cliff' });
  return points.sort((a, b) => a.at - b.at);
}

const CN_DIGITS = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '兩': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
/** A rough age from an `ageRange` string ("24 岁左右", "六十岁出头", "四十上下"); null when there is none. */
export function parseAge(text) {
  const t = String(text || '');
  const digits = t.match(/(\d{1,3})/);
  if (digits) return Number(digits[1]);
  const m = t.match(/([一二两兩三四五六七八九]?)十([一二三四五六七八九]?)|([一二两兩三四五六七八九])/);
  if (!m) return null;
  if (m[3] !== undefined) return CN_DIGITS[m[3]];
  const tens = m[1] ? CN_DIGITS[m[1]] : 1;
  const ones = m[2] ? CN_DIGITS[m[2]] : 0;
  return tens * 10 + ones;
}

/** Action vs line beats over the episode, and the longest run of lines with no action between. */
export function talkAndAction(episode) {
  let actions = 0, lines = 0, run = 0, longest = 0;
  for (const sc of episode.scenes || []) {
    run = 0;
    for (const b of sc.flow || []) {
      if (b.line !== undefined) { lines += 1; run += 1; longest = Math.max(longest, run); }
      else { actions += 1; run = 0; }
    }
  }
  return { actions, lines, longestLineRun: longest, ratio: lines ? actions / lines : Infinity };
}

const wordCount = (text) => (String(text || '').match(/[A-Za-z']+/g) || []).length;
const asList = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
const isEnglishRegister = (register) => /^英文/.test(String(register || ''));

// ── shot language helpers ────────────────────────────────────────────────────

const boundaryOf = (b) => (isObject(b) ? b : {});
const heldOf = (b, id) => asList(boundaryOf(b).heldProps?.[id]).map(String).sort();
/** A cut's start boundary: its own on a segment's first cut, else the previous cut's end. */
export function cutStart(seg, k) {
  const cuts = seg?.cuts || [];
  return k === 0 ? boundaryOf(cuts[0]?.start) : boundaryOf(cuts[k - 1]?.end);
}
/** Every character who appears in the segment, in first-appearance order. */
export function segmentCharacters(seg) {
  const out = [];
  for (const c of seg?.cuts || []) for (const id of c.characters || []) if (!out.includes(id)) out.push(id);
  return out;
}
const sizeIndex = (size) => (size in SIZE_RANK ? SIZE_RANK[size] : -1);
/** Does this cut claim a beat that carries `ref` ([sceneIndex, beatIndex]) — same scene, in range. */
function cutClaims(seg, cut, ref) {
  if (!Array.isArray(ref) || ref.length !== 2 || !Array.isArray(cut.beats)) return false;
  return Number(ref[0]) === Number(seg.sceneIndex) && Number(ref[1]) >= Number(cut.beats[0]) && Number(ref[1]) <= Number(cut.beats[1]);
}
/** The beats a cut claims, with their index. */
function cutBeats(scene, cut) {
  const [from, to] = Array.isArray(cut.beats) ? cut.beats.map(Number) : [0, -1];
  const out = [];
  for (let i = from; i <= to; i++) { const b = (scene?.flow || [])[i - 1]; if (b) out.push({ bi: i, beat: b }); }
  return out;
}
/** The scenes that get a visual plan: the one with the 爽点 and the one with the cliff (the last). */
export function keyScenes(episode) {
  const out = new Set();
  if (Array.isArray(episode.satisfactionBeat)) out.add(Number(episode.satisfactionBeat[0]));
  if ((episode.scenes || []).length) out.add((episode.scenes || []).length);
  return [...out].filter((n) => n >= 1).sort((a, b) => a - b);
}

/** Per-shot text of a prompt, keyed by cut number, for every dialect. */
export function shotTexts(prompt, family, references) {
  const map = new Map();
  let re;
  if (family === 'h3') return shotParagraphs(prompt);
  if (family === 'wan') re = /镜头(\d+)（[\s\S]*?(?=\n镜头\d+（|\n\s*\n|$)/g;
  else if (references === 'sheets' || references === 'storyboard') re = /^Shot (\d+) \(([\s\S]*?)(?=\nShot \d+ \(|\n\s*\n|$)/gm;
  else return map;
  let m;
  while ((m = re.exec(prompt))) map.set(Number(m[1]), m[0].trim());
  return map;
}

/** `sound.music` as {intent, cues[]}: a string is an intent with no cues, `N/A` is no music. */
export function musicOf(sound) {
  const m = isObject(sound) ? sound.music : undefined;
  if (isObject(m)) return { intent: String(m.intent || '').trim(), cues: asList(m.cues) };
  const text = String(m || '').trim();
  return { intent: text === 'N/A' ? '' : text, cues: [] };
}
/** A cue's `at` — a cut number (its start) or "7.5s" — as seconds, or null. */
export function cueSeconds(at, cuts) {
  const starts = cutStarts(cuts || []);
  if (typeof at === 'number' && Number.isInteger(at) && at >= 1 && at <= starts.length) return starts[at - 1];
  const m = String(at ?? '').match(/^(\d+(?:\.\d+)?)\s*s$/);
  if (m) return Number(m[1]);
  if (typeof at === 'number') return at;
  return null;
}
const tc = (a, b) => `[${a.toFixed(1)}s:${b.toFixed(1)}s]`;

/**
 * The Seed Audio prompt for a segment's soundtrack, derived from `sound` and the cuts: every element
 * carries a `[start s:end s]` timecode so the bed lines up with the clip. `bed` = ambience + sfx +
 * music, no voices; `full` adds every line at its cut, read in the connected `@Audio N` voices
 * (`Name (@Audio 1, delivery): "line"`, the Seed Audio 1.5 dialogue form).
 */
export function audioPrompt(project, episode, seg, opts = {}) {
  const params = paramsOf(project);
  const mode = opts.mode || params.audioTrack;
  const scene = (episode.scenes || [])[Number(seg.sceneIndex) - 1] || {};
  const cuts = seg.cuts || [];
  const starts = cutStarts(cuts);
  const total = cuts.reduce((sum, c) => sum + (Number(c.seconds) || 0), 0);
  const sound = isObject(seg.sound) ? seg.sound : {};
  const music = musicOf(sound);
  const lines = [];
  const references = [];
  lines.push(`${tc(0, total)} Ambience, continuous: ${sound.ambience || '…'}.`);
  for (const x of asList(sound.sfx)) {
    const k = Number(x?.cut);
    if (!(k >= 1 && k <= cuts.length)) continue;
    lines.push(`${tc(starts[k - 1], starts[k - 1] + (Number(cuts[k - 1].seconds) || 0))} SFX: ${x.event}.`);
  }
  if (music.intent) {
    // The cues cut the timeline into states: enter → (swell | duck | drop) → silence / out.
    const cues = music.cues.map((c) => ({ at: cueSeconds(c?.at, cuts), do: c?.do, note: c?.note })).filter((c) => c.at != null).sort((a, b) => a.at - b.at);
    if (!cues.length) lines.push(`${tc(0, total)} Music, instrumental, under everything: ${music.intent}.`);
    else {
      const verb = { enter: 'enters', swell: 'swells', duck: 'ducks under the voices', drop: 'drops low', silence: 'falls silent', out: 'fades out' };
      lines.push(`Music, instrumental: ${music.intent}.`);
      if (cues[0].at > 0) lines.push(`${tc(0, cues[0].at)} no music.`);
      cues.forEach((c, i) => {
        const end = i + 1 < cues.length ? cues[i + 1].at : total;
        lines.push(`${tc(c.at, end)} the music ${verb[c.do] || c.do}${c.note ? ` — ${c.note}` : ''}.`);
      });
    }
  } else lines.push('No music.');
  if (mode === 'full') {
    const voices = audioReferences(project, episode, seg);
    voices.forEach((r, i) => references.push({ label: `@Audio ${i + 1}`, entity: r.entity, asset: r.asset, why: r.why }));
    const labelOf = new Map(references.map((r) => [r.entity, r.label]));
    cuts.forEach((c, k) => {
      let t = starts[k] + (Number(params.speechLeadSeconds) || 0);
      for (const l of claimedLines(scene, [c])) {
        const ch = characterById(project, l.speaker);
        const secs = lineSeconds(l.line, params);
        const name = l.speaker === 'VO' ? 'Inner voice' : displayName(project, l.speaker, episode.ep);
        const tags = [labelOf.get(l.speaker), l.speaker === 'VO' ? 'off-screen' : identityOf(ch), speechDirection(ch, l.delivery, 'en')].filter(Boolean);
        lines.push(`${tc(t, Math.min(total, t + secs))} ${name} (${tags.join(', ')}): "${String(l.line).replace(QUOTE_RE_G, '')}"`);
        t += secs;
      }
    });
    lines.push(`Speak only the quoted dialogue; do not read names, timecodes or directions aloud.${music.intent ? ' Music stays low, under the voices.' : ''} No other voices.`);
  } else lines.push('No dialogue, no vocals, no narration.');
  const prompt = lines.join('\n');
  return { segment: seg.id, mode, seconds: total, prompt, references, model: AUDIO_MODEL };
}

/** Seconds → SMPTE `HH:MM:SS:FF` at a whole-number frame rate. */
export function smpte(seconds, fps = 24) {
  const f = Math.max(0, Math.round(Number(seconds) * fps));
  const ff = f % fps, total = Math.floor(f / fps);
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60, ff].map(pad2).join(':');
}

/**
 * The episode's spotting sheet for the post soundtrack (`audioTrack: post`): the storyboard laid end to
 * end on one timeline — scene beds (BGE), every line (where the music ducks), each segment's music
 * intent and cues, the `post: true` sound design, the sfx already in the clips (never doubled), and the
 * hook / turns / 爽点 / cliff as the 起承转合 anchors. It is the PLANNED timeline: the Sound Designer
 * conforms it to the edited video's real cuts before writing the Seed Audio prompts, one per section
 * of ≤ AUDIO_MAX_SECONDS, split at a scene change where one fits.
 */
export function scoreSheet(project, episode, opts = {}) {
  const params = paramsOf(project);
  const fps = Math.round(Number(opts.fps || params.scoreFps)) || 24;
  const segs = (episode.storyboard?.segments || []).filter((s) => (s.cuts || []).length);
  const rows = [];
  const spans = [];
  const beatAtTime = new Map();
  let t = 0, bed = null;
  for (const seg of segs) {
    const cuts = seg.cuts;
    const starts = cutStarts(cuts);
    const total = cuts.reduce((sum, c) => sum + (Number(c.seconds) || 0), 0);
    const si = Number(seg.sceneIndex);
    const scene = (episode.scenes || [])[si - 1] || {};
    const sound = isObject(seg.sound) ? seg.sound : {};
    const newScene = !spans.length || spans[spans.length - 1].scene !== si;
    spans.push({ segment: seg.id, scene: si, start: t, end: t + total });
    rows.push({ at: t, end: t + total, layer: 'segment', segment: seg.id, what: `S${si}${newScene ? ' — new scene' : ''}` });
    if (newScene || !bed) {
      bed = { at: t, end: t + total, layer: 'BGE', segment: seg.id, what: sound.ambience || '…' };
      rows.push(bed);
    } else bed.end = t + total;
    cuts.forEach((c, k) => {
      const [from, to] = c.beats || [0, -1];
      for (let b = from; b <= to; b++) if (!beatAtTime.has(`${si}:${b}`)) beatAtTime.set(`${si}:${b}`, t + starts[k]);
      let at = t + starts[k] + (Number(params.speechLeadSeconds) || 0);
      for (const l of claimedLines(scene, [c])) {
        const secs = lineSeconds(l.line, params);
        const who = l.speaker === 'VO' ? 'VO' : characterById(project, l.speaker)?.name || l.speaker;
        rows.push({ at, end: Math.min(t + total, at + secs), layer: 'DX', segment: seg.id, what: `${who}: ${l.line}` });
        at += secs;
      }
    });
    for (const x of asList(sound.sfx)) {
      const k = Number(x?.cut);
      if (!(k >= 1 && k <= cuts.length)) continue;
      const at = t + starts[k - 1];
      rows.push({ at, end: at + (Number(cuts[k - 1].seconds) || 0), layer: x.post === true ? 'design' : 'sfx in clip', segment: seg.id, what: String(x.event) });
    }
    const music = musicOf(sound);
    if (music.intent) {
      const cues = music.cues.map((c) => ({ at: cueSeconds(c?.at, cuts), do: c?.do, note: c?.note })).filter((c) => c.at != null).sort((a, b) => a.at - b.at);
      if (!cues.length) rows.push({ at: t, end: t + total, layer: 'BGM', segment: seg.id, what: `bed — ${music.intent}` });
      cues.forEach((c, i) => rows.push({ at: t + c.at, end: t + (i + 1 < cues.length ? cues[i + 1].at : total), layer: 'BGM', segment: seg.id, what: `${c.do} — ${music.intent}${c.note ? ` (${c.note})` : ''}` }));
    }
    t += total;
  }
  const point = (ref, what) => {
    const at = Array.isArray(ref) ? beatAtTime.get(`${Number(ref[0])}:${Number(ref[1])}`) : undefined;
    if (at != null) rows.push({ at, end: at, layer: 'story', segment: '', what });
  };
  point(episode.hookBeat, 'hook (起)');
  (episode.scenes || []).forEach((sc, si) => (sc.flow || []).forEach((b, bi) => { if (b.turn === true) point([si + 1, bi + 1], 'turn (转)'); }));
  point(episode.satisfactionBeat, '爽点');
  if (segs.length) rows.push({ at: t, end: t, layer: 'story', segment: '', what: 'cliff (合) — last frame' });
  const order = ['story', 'segment', 'BGE', 'BGM', 'design', 'sfx in clip', 'DX'];
  rows.sort((a, b) => a.at - b.at || order.indexOf(a.layer) - order.indexOf(b.layer));
  // Seed Audio sections: ≤ AUDIO_MAX_SECONDS, cut at a segment boundary, the latest scene change when one fits.
  const sections = [];
  let open = [];
  for (const sp of spans) {
    if (open.length && sp.end - open[0].start > AUDIO_MAX_SECONDS) {
      let cut = open.length;
      for (let i = open.length - 1; i > 0; i--) if (open[i].scene !== open[i - 1].scene) { cut = i; break; }
      sections.push(open.slice(0, cut));
      open = open.slice(cut);
    }
    open.push(sp);
  }
  if (open.length) sections.push(open);
  return {
    episode: `E${pad2(episode.ep)}`,
    fps,
    seconds: t,
    rows: rows.map((r) => ({ ...r, tcIn: smpte(r.at, fps), tcOut: smpte(r.end, fps) })),
    sections: sections.map((g, i) => ({ n: i + 1, start: g[0].start, end: g[g.length - 1].end, seconds: g[g.length - 1].end - g[0].start, segments: g.map((x) => x.segment), tcIn: smpte(g[0].start, fps), tcOut: smpte(g[g.length - 1].end, fps) })),
  };
}

// ── gates ───────────────────────────────────────────────────────────────────
//
// A gate is {id, stage, label, run(ctx) -> string[]} where the strings are the
// failures. `ctx` = {project, params, episodes: Map<ep, episodeJson>, eps}.

// `advisory` gates print their findings as ⚠ and never fail `validate`: the rule is a strong default
// the writer may knowingly break (a 穿越 character speaking 古装 in a modern register is correct).
function gate(id, stage, label, run, opts = {}) {
  return { id, stage, label, run, advisory: opts.advisory === true };
}

const ASSET_CONDITIONS = ['new', 'lived-in', 'worn'];
// Whole English words, so "stainless" is not "stain". Chinese marks are the wear words themselves.
const WORN_CONDITION_RE = /\b(worn|rust|rusty|rusted|faded|chipped|torn|frayed|peeling|stain|stained|stains)\b|殘舊|残旧|生鏽|生锈|褪色|剝落|剥落/i;
const CLEAN_BAN_RE = /showroom[-\s]?clean|brand[-\s]?new/i;

function assetConditionFailures(entity, texts) {
  const out = [];
  if (!ASSET_CONDITIONS.includes(entity.condition)) out.push(`${entity.id}: condition must be new, lived-in or worn`);
  if (!String(entity.conditionReason || '').trim()) out.push(`${entity.id}: conditionReason must say why the story gives this condition`);
  if (entity.condition === 'new') {
    for (const [where, text] of texts) {
      if (WORN_CONDITION_RE.test(String(text || ''))) out.push(`${entity.id}: condition is new but ${where} describes wear`);
    }
  }
  if (entity.condition && entity.condition !== 'worn' && CLEAN_BAN_RE.test(String(entity.image?.negativePrompt || ''))) {
    out.push(`${entity.id}: only condition worn may ban brand-new or showroom-clean`);
  }
  return out;
}

function sceneConditionTexts(scene) {
  const texts = [];
  for (const a of scene.anchors || []) texts.push([`anchor "${a.name || ''}"`, `${a.name || ''} ${a.desc || ''}`]);
  const img = scene.image || {};
  for (const key of ['prompt', 'sheet']) if (img[key]) texts.push([`image.${key}`, img[key]]);
  for (const l of scene.lighting || []) if (l.prompt) texts.push([`lighting "${l.state || ''}"`, l.prompt]);
  return texts;
}

function propConditionTexts(prop) {
  const texts = [];
  for (const a of prop.anchors || []) texts.push([`anchor "${a.name || ''}"`, `${a.name || ''} ${a.desc || ''}`]);
  const img = prop.image || {};
  for (const key of ['prompt', 'sheet']) if (img[key]) texts.push([`image.${key}`, img[key]]);
  for (const st of prop.states || []) if (st.prompt) texts.push([`state "${st.state || ''}"`, st.prompt]);
  return texts;
}

// ── reference binding helpers ───────────────────────────────────────────────
// The storyboard's picture plan has to survive into the delivery text. The model reads ONE string:
// a shot that never names its @imageK falls back to whatever it last saw, and two pictures the
// legend describes in the same words are two pictures the model will swap.
const ID_STOPWORDS = new Set(['the', 'and', 'with', 'her', 'his', 'one', 'man', 'woman', 'from', 'this']);
function identityTokens(ch) {
  const out = new Set();
  const add = (text) => {
    for (const w of String(text || '').toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/)) if (w.length > 2 && !ID_STOPWORDS.has(w)) out.add(w);
    for (const run of String(text || '').match(/[\u4e00-\u9fff]+/g) || []) {
      if (run.length <= 3) out.add(run);
      else for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
    }
  };
  add(ch?.identityEn);
  add(ch?.profile?.appearance);
  add(ch?.profile?.identity);
  const g = ch?.profile?.gender;
  if (g) out.add(g === '男' ? '男' : '女');
  return out;
}
/** The legend text that belongs to one label: from its `@imageN` to the next label. */
function legendSpanOf(head, label) {
  const m = new RegExp(`${label}(?!\\d)`).exec(head);
  if (!m) return '';
  const rest = head.slice(m.index + label.length);
  const next = rest.search(/@image\d+/);
  return (next < 0 ? rest : rest.slice(0, next)).trim();
}
/** Per-shot text for every family: h3 / wan / seedance sheets have a parser, keyframes are read here. */
function referenceShotTexts(prompt, mode, params) {
  const texts = shotTexts(prompt, mode.family, params.references);
  if (texts.size) return texts;
  const map = new Map();
  const re = /(?:^|\n)\s*From @image(\d+)[^\n]*([\s\S]*?)(?=\n\s*From @image\d+|\n\s*\n|$)/g;
  for (let m; (m = re.exec(prompt)); ) map.set(Number(m[1]), m[0]);
  return map;
}
/** label per sheet entity (people, props and the room), for the binding checks. */
function sheetLabelsOf(images) {
  const m = new Map();
  for (const r of images) if (r.asset === 'sheet' || r.asset === 'headshot') if (!m.has(r.entity)) m.set(r.entity, r.label);
  return m;
}
const NEGATIVE_REF = /not its|never its|only its|only this object|no person|take no person|not the composition|只照|唔照|不要照|只取|这张图里没有人|不要照它的人物/i;

export const GATES = [
  // ── outline ───────────────────────────────────────────────────────────
  gate('params', 'outline', 'params complete and valid', ({ project, params }) => {
    const out = [];
    if (!(Number(params.episodes) >= 1)) out.push('params.episodes must be a positive integer');
    if (!(Number(params.minutesPerEpisode) > 0)) out.push('params.minutesPerEpisode must be > 0');
    if (!params.genre) out.push('params.genre is required — it decides the beat types');
    if (!ADAPT_MODES.includes(params.adaptMode)) out.push(`params.adaptMode must be one of ${ADAPT_MODES.join(' / ')}`);
    if (!VIDEO_MODES.includes(params.video)) out.push(`params.video must be one of ${VIDEO_MODES.join(' / ')}`);
    if (!AUDIO_TRACK_MODES.includes(params.audioTrack)) out.push(`params.audioTrack must be one of ${AUDIO_TRACK_MODES.join(' / ')}`);
    if (!FOREGROUND_LEVELS[params.foregroundLevel]) out.push(`params.foregroundLevel must be one of ${Object.keys(FOREGROUND_LEVELS).join(' / ')}`);
    if (!REGISTERS.includes(params.register)) out.push(`params.register (语体) must be one of ${REGISTERS.join(' / ')} — it decides how the lines are written and the accent the model speaks`);
    if (!REFERENCE_MODES.includes(params.references)) out.push(`params.references must be one of ${REFERENCE_MODES.join(' / ')}`);
    if (!DURATION_MODES.includes(params.videoDuration)) out.push(`params.videoDuration must be one of ${DURATION_MODES.join(' / ')}`);
    if (!VIDEO_REFERENCE_MODES.includes(params.videoReferences)) out.push(`params.videoReferences must be one of ${VIDEO_REFERENCE_MODES.join(' / ')}`);
    if (!STORYBOARD_STYLES.includes(params.storyboardStyle)) out.push(`params.storyboardStyle must be one of ${STORYBOARD_STYLES.join(' / ')}`);
    if (!VIDEO_EXTEND_MODES.includes(params.videoExtend)) out.push(`params.videoExtend must be one of ${VIDEO_EXTEND_MODES.join(' / ')}`);
    else if (params.videoExtend === 'on') {
      const m = videoModel(params);
      if (!(m.taskModes || []).includes('extend')) out.push(`params.videoExtend = on needs a model with the extend task mode (seedance = ${VIDEO_MODELS.seedance.model}) — ${m.model} has none`);
      if (!sheetsLike(params)) out.push('params.videoExtend = on needs params.references = sheets or storyboard — an extension continues the previous clip, a keyframe would fight its boundary frame');
    }
    if (!KEYFRAME_CHAIN_MODES.includes(params.keyframeChain)) out.push(`params.keyframeChain must be one of ${KEYFRAME_CHAIN_MODES.join(' / ')}`);
    if (!STORYBOARD_FACES.includes(params.storyboardFaces)) out.push(`params.storyboardFaces must be one of ${STORYBOARD_FACES.join(' / ')}`);
    if (!TOP_VIEW_MODES.includes(params.topView)) out.push(`params.topView must be one of ${TOP_VIEW_MODES.join(' / ')}`);
    else if (params.topView === 'on' && params.references !== 'sheets') out.push(`params.topView = on needs params.references = sheets — in ${params.references} mode the ${params.references === 'storyboard' ? 'storyboard panels' : 'keyframes'} already fix where everyone is`);
    const mode = videoModel(params);
    if (params.videoDuration === 'auto' && !mode.autoDuration) out.push(`${mode.model} has no auto duration \u2014 set params.videoDuration = fixed and give every segment a whole-second total`);
    if (!(Number(params.minSegmentSeconds) >= mode.minSegmentSeconds && Number(params.maxSegmentSeconds) <= mode.maxSegmentSeconds && params.minSegmentSeconds <= params.maxSegmentSeconds)) {
      out.push(`params.min/maxSegmentSeconds = ${params.minSegmentSeconds}\u2013${params.maxSegmentSeconds} s, but ${mode.model} takes ${mode.minSegmentSeconds}\u2013${mode.maxSegmentSeconds} s \u2014 leave them out to follow the model`);
    }
    if (mode.family === 'seedance' && params.style === 'photoreal') {
      // BytePlus rejects photorealistic people in reference images ("input image may contain real person", HTTP 400).
      if (!sheetsLike(params)) out.push(`${mode.model} + photoreal: keyframes (photoreal people) are refused by the provider's real-person check \u2014 set params.references = sheets`);
      // A photo grid shows photoreal people, so it passes only where the sheets do: with the permission.
      if (params.references === 'storyboard' && params.storyboardStyle === 'photo' && project.params?.humanReferences !== true) out.push(`${mode.model} + photoreal: a photo storyboard (photoreal people) is refused by the provider's real-person check unless the account has the real-person permission \u2014 set params.storyboardStyle = sketch, or params.humanReferences = true once it is enabled`);
      if (project.params?.humanReferences === undefined) out.push(`${mode.model} + photoreal: the provider's real-person check refuses character sheets unless the account has the real-person permission \u2014 set params.humanReferences explicitly (false: describe people in the prompt; true: the permission is enabled)`);
    }
    if (params.videoResolution && !videoResolutionFor(mode, params.videoResolution)) out.push(`params.videoResolution ${params.videoResolution} is not a tier of ${mode.model} \u2014 it takes ${mode.resolutions.join(' / ')}`);
    if (!STYLE_PRESETS[params.style]) out.push(`params.style must be one of ${Object.keys(STYLE_PRESETS).join(' / ')}`);
    if (!Object.hasOwn(ACTION_STYLES, params.action)) out.push(`params.action must be one of ${Object.keys(ACTION_STYLES).join(' / ')}`);
    if (!['blood', 'implied'].includes(params.violence)) out.push('params.violence must be blood or implied');
    if (!GRAMMARS.includes(params.grammar)) out.push(`params.grammar must be one of ${GRAMMARS.join(' / ')}`);
    if (!Object.hasOwn(FORMATS, params.format)) out.push(`params.format must be one of ${Object.keys(FORMATS).join(' / ')}`);
    else {
      const [lo, hi] = FORMATS[params.format].minutes;
      const m = Number(params.minutesPerEpisode);
      if (m && (m < lo || m > hi)) out.push(`params.minutesPerEpisode ${m} is outside the ${params.format} range ${lo}\u2013${hi} minutes \u2014 pick the format that fits (short 1\u20133, medium 4\u201315, movie parts 3\u20138)`);
    }
    if (!MARKETS.includes(params.market)) out.push(`params.market must be one of ${MARKETS.join(' / ')}`);
    for (const k of asList(params.story)) if (!Object.hasOwn(STORY_GENRES, k)) out.push(`params.story "${k}" is not one of ${Object.keys(STORY_GENRES).join(' / ')}`);
    if (!Object.hasOwn(COMPOSITION_STYLES, params.composition)) out.push(`params.composition must be one of ${Object.keys(COMPOSITION_STYLES).join(' / ')}`);
    if (params.horrorStyle !== undefined && !Object.hasOwn(HORROR_STYLES, params.horrorStyle)) out.push(`params.horrorStyle must be one of ${Object.keys(HORROR_STYLES).join(' / ')}`);
    if (!Object.hasOwn(COMEDY_STYLES, params.comedy)) out.push(`params.comedy must be one of ${Object.keys(COMEDY_STYLES).join(' / ')}`);
    if (!Object.hasOwn(CINEMATOGRAPHY_PRESETS, params.cinematography)) out.push(`params.cinematography must be one of ${Object.keys(CINEMATOGRAPHY_PRESETS).join(' / ')}`);
    // Horror is a struggle against something stronger; wire-work flight and power spectacle turn it into wuxia.
    if (isHorrorLook(params) && ['wuxia-fantasy', 'superhero'].includes(params.action)) out.push(`params.cinematography ${params.cinematography} with params.action ${params.action} turns the scare into a fantasy fight — use action horror-struggle (cinematography-horror.md §7)`);
    if (!IMAGE_PROMPT_LANGS.includes(params.imagePromptLang)) out.push(`params.imagePromptLang must be one of ${IMAGE_PROMPT_LANGS.join(' / ')} (the language of the character / scene / prop image prompts)`);
    if (!/^\d+:\d+$/.test(String(params.ratio))) out.push('params.ratio must look like 9:16');
    if (!project.title) out.push('title is required');
    return out;
  }),
  gate('adaptation', 'outline', 'adaptation decisions recorded', ({ project, params }) => {
    const o = project.outline || {};
    const out = [];
    if (!o.core) out.push('outline.core (one-sentence core) is required');
    if (params.adaptMode !== '原创' && !(o.keep || []).length) out.push('outline.keep needs at least one entry when adapting a source');
    if (!['原创', '忠实'].includes(params.adaptMode) && !(o.cut || []).length) out.push(`adaptMode ${params.adaptMode} must cut something — outline.cut is empty`);
    for (const [key, list] of [['keep', o.keep], ['cut', o.cut], ['merge', o.merge]]) {
      for (const it of list || []) if (!it.what || !it.why) out.push(`outline.${key}: every entry needs what + why`);
    }
    for (const it of o.risks || []) if (!it.what || !it.plan) out.push('outline.risks: every entry needs what + plan');
    for (const key of ['cutNote', 'mergeNote']) if (key in o && !String(o[key]).trim()) out.push(`outline.${key} is present but empty`);
    return out;
  }),
  gate('tiers', 'outline', 'character tiers within caps', ({ project, params }) => {
    const t = params.thresholds;
    const out = [];
    const seen = new Set();
    const count = { lead: 0, support: 0, functional: 0 };
    for (const c of project.characters || []) {
      if (!/^C\d{2,}$/.test(String(c.id))) out.push(`character id "${c.id}" must look like C01`);
      if (seen.has(c.id)) out.push(`duplicate character id ${c.id}`);
      seen.add(c.id);
      if (!c.name) out.push(`${c.id}: name is required`);
      if (!TIERS.includes(c.tier)) out.push(`${c.id}: tier must be one of ${TIERS.join(' / ')}`);
      else count[c.tier] += 1;
      if (!c.role) out.push(`${c.id}: role is required`);
      if (['lead', 'support'].includes(c.tier) && !c.arc) out.push(`${c.id}: ${c.tier} characters need an arc`);
      if (!Array.isArray(c.from) || !c.from.length) out.push(`${c.id}: from[] must record where the character comes from (or ["原创"])`);
      if (c.disguise !== undefined) {
        const d = isObject(c.disguise) ? c.disguise : {};
        const rev = Number(d.revealEpisode);
        if (!String(d.name || '').trim()) out.push(`${c.id}: disguise.name is empty — the name this character goes by before the reveal`);
        else if (String(d.name).trim() === c.name) out.push(`${c.id}: disguise.name equals the real name`);
        if (!(Number.isInteger(rev) && rev >= 2 && rev <= Number(params.episodes))) out.push(`${c.id}: disguise.revealEpisode must be an episode in 2–${params.episodes} (the first episode that uses the real name)`);
      }
    }
    if (count.lead < 1 || count.lead > t.maxLeads) out.push(`lead characters: ${count.lead}, must be 1–${t.maxLeads}`);
    if (count.support > t.maxSupport) out.push(`support characters: ${count.support}, max ${t.maxSupport}`);
    if (count.functional > t.maxFunctional) out.push(`functional characters: ${count.functional}, max ${t.maxFunctional}`);
    return out;
  }),
  gate('scenes', 'outline', 'scenes registered, primary cap, reuse plans', ({ project, params }) => {
    const out = [];
    const seen = new Set();
    let primary = 0;
    const usage = new Map();
    for (const e of project.outline?.episodes || []) for (const id of e.sceneIds || []) usage.set(id, (usage.get(id) || 0) + 1);
    for (const s of project.scenes || []) {
      if (!/^S\d{2,}$/.test(String(s.id))) out.push(`scene id "${s.id}" must look like S01`);
      if (seen.has(s.id)) out.push(`duplicate scene id ${s.id}`);
      seen.add(s.id);
      if (!s.name) out.push(`${s.id}: name is required`);
      if (typeof s.primary !== 'boolean') out.push(`${s.id}: primary must be true/false`);
      if (s.primary) primary += 1;
      if ((usage.get(s.id) || 0) === 1 && !s.reusePlan && !s.variantOf) out.push(`${s.id}: used in only one episode — add a reusePlan (or make it a variantOf)`);
    }
    if (primary > params.thresholds.maxPrimaryScenes) out.push(`primary scenes: ${primary}, max ${params.thresholds.maxPrimaryScenes} for ${params.episodes} episodes`);
    return out;
  }),
  gate('props-cap', 'outline', 'narrative props ≤ cap, each with a function', ({ project, params }) => {
    const out = [];
    const props = project.props || [];
    if (props.length > params.thresholds.maxProps) out.push(`props: ${props.length}, max ${params.thresholds.maxProps} — the rest is set dressing`);
    const beatIds = new Set((project.outline?.beats || []).map((b) => b.id));
    const seen = new Set();
    for (const p of props) {
      if (!/^P\d{2,}$/.test(String(p.id))) out.push(`prop id "${p.id}" must look like P01`);
      if (seen.has(p.id)) out.push(`duplicate prop id ${p.id}`);
      seen.add(p.id);
      if (!p.name) out.push(`${p.id}: name is required`);
      if (!p.function) out.push(`${p.id}: function is required — if you cannot say what it carries, it is not a narrative prop`);
      for (const b of p.beatIds || []) if (!beatIds.has(b)) out.push(`${p.id}: beatIds references unknown beat ${b}`);
    }
    return out;
  }),
  gate('beats', 'outline', 'beat rhythm: gap ≤ N, first-episode hook, major timing', ({ project, params }) => {
    const out = [];
    const beats = project.outline?.beats || [];
    const eps = Number(params.episodes) || 0;
    if (!beats.length) return ['outline.beats is empty'];
    const seen = new Set();
    for (const b of beats) {
      if (!/^B\d{2,}$/.test(String(b.id))) out.push(`beat id "${b.id}" must look like B01`);
      if (seen.has(b.id)) out.push(`duplicate beat id ${b.id}`);
      seen.add(b.id);
      if (!b.type) out.push(`${b.id}: type is required`);
      if (!['major', 'minor'].includes(b.weight || 'minor')) out.push(`${b.id}: weight must be major or minor`);
      if (!(Number(b.episode) >= 1 && Number(b.episode) <= eps)) out.push(`${b.id}: episode ${b.episode} is outside 1–${eps}`);
      if (!b.setup || !b.payoff) out.push(`${b.id}: setup and payoff are required`);
    }
    const positions = uniq(beats.map((b) => Number(b.episode)).filter((n) => n >= 1)).sort((a, b) => a - b);
    if (positions.length) {
      if (positions[0] > 1) out.push(`no beat in episode 1 — the first episode needs a hook beat`);
      const gap = params.thresholds.maxBeatGap;
      let prev = 0;
      for (const p of positions) {
        if (p - prev > gap) out.push(`beat gap: nothing between episode ${prev} and ${p} (max gap ${gap})`);
        prev = p;
      }
      if (prev !== eps) out.push(`the finale (episode ${eps}) has no beat — the last beat sits on episode ${prev}`);
    }
    const majors = beats.filter((b) => b.weight === 'major').map((b) => Number(b.episode));
    if (!majors.length) out.push('at least one major beat is required');
    else if (Math.min(...majors) >= eps && eps > 1) out.push('the first major beat cannot sit on the last episode');
    return out;
  }),
  gate('episodes', 'outline', 'every episode has synopsis / hook / suspense, narrative only', ({ project, params }) => {
    const out = [];
    const eps = project.outline?.episodes || [];
    const n = Number(params.episodes) || 0;
    if (eps.length !== n) out.push(`outline.episodes has ${eps.length} entries, params.episodes is ${n}`);
    eps.forEach((e, i) => {
      if (Number(e.ep) !== i + 1) out.push(`outline.episodes[${i}].ep should be ${i + 1}`);
      for (const key of ['synopsis', 'hook', 'suspense']) {
        if (!String(e[key] || '').trim()) out.push(`ep ${e.ep}: ${key} is empty`);
        else if (QUOTE_RE.test(e[key])) out.push(`ep ${e.ep}: ${key} contains dialogue quotes — synopses are narrative`);
      }
      if ((e.characterIds || []).length >= 3 && !String(e.crowdPlan || '').trim()) out.push(`ep ${e.ep}: ${e.characterIds.length} characters need a crowdPlan (how the group is staged)`);
      for (const w of e.warnings || []) if (!WARNINGS.includes(w)) out.push(`ep ${e.ep}: unknown warning "${w}" (use ${WARNINGS.join(' / ')})`);
    });
    return out;
  }),
  gate('refs', 'outline', 'episode references resolve; no idle character / scene / prop', ({ project }) => {
    const out = [];
    const chars = new Set((project.characters || []).map((c) => c.id));
    const scenes = new Set((project.scenes || []).map((s) => s.id));
    const props = new Set((project.props || []).map((p) => p.id));
    const used = { c: new Set(), s: new Set(), p: new Set() };
    for (const e of project.outline?.episodes || []) {
      if (!(e.sceneIds || []).length) out.push(`ep ${e.ep}: sceneIds is empty`);
      if (!(e.characterIds || []).length) out.push(`ep ${e.ep}: characterIds is empty`);
      for (const id of e.sceneIds || []) (scenes.has(id) ? used.s.add(id) : out.push(`ep ${e.ep}: unknown scene ${id}`));
      for (const id of e.characterIds || []) (chars.has(id) ? used.c.add(id) : out.push(`ep ${e.ep}: unknown character ${id}`));
      for (const id of e.propIds || []) (props.has(id) ? used.p.add(id) : out.push(`ep ${e.ep}: unknown prop ${id}`));
    }
    if ((project.outline?.episodes || []).length) {
      for (const id of chars) if (!used.c.has(id)) out.push(`character ${id} appears in no episode`);
      for (const id of scenes) if (!used.s.has(id)) out.push(`scene ${id} is used in no episode`);
      for (const id of props) if (!used.p.has(id)) out.push(`prop ${id} appears in no episode`);
    }
    return out;
  }),

  gate('brief', 'outline', '创作简报: the six judgements, in the drama language', ({ project }) => {
    const out = [];
    const b = project.outline?.brief;
    if (!isObject(b)) return ['outline.brief is missing — the 创作简报 (logline, audience, satisfactionEngine, mainHook, protagonistPressure, antagonistPressure, emotionalLine, promise) comes before any episode'];
    for (const key of ['logline', 'audience', 'satisfactionEngine', 'mainHook', 'protagonistPressure', 'antagonistPressure', 'emotionalLine', 'promise']) {
      const v = String(b[key] || '').trim();
      if (!v) out.push(`outline.brief.${key} is empty`);
      else if (QUOTE_RE.test(v)) out.push(`outline.brief.${key} contains dialogue quotes — the brief is narrative`);
    }
    const engine = String(b.satisfactionEngine || '');
    if (engine && !SATISFACTION_TYPES.some((t) => engine.includes(t))) out.push(`outline.brief.satisfactionEngine must name one of ${SATISFACTION_TYPES.join(' / ')} (it can add how it varies)`);
    return out;
  }),
  gate('structure', 'outline', '三段结构: golden → escalation → climax tiling every episode', ({ project, params }) => {
    const out = [];
    const phases = project.outline?.structure;
    const n = Number(params.episodes) || 0;
    if (!Array.isArray(phases) || !phases.length) return ['outline.structure is missing — three phases (golden / escalation / climax) with episode ranges'];
    // Single-episode dramas: golden + climax both cover ep 1 (retention and payoff in the same 集).
    const expect = n === 1 ? ['golden', 'climax'] : n >= 3 ? PHASES : PHASES.filter((p) => p !== 'escalation');
    const got = phases.map((p) => p.phase);
    if (got.join(',') !== expect.join(',')) out.push(`outline.structure phases must be ${expect.join(' → ')} in that order (got ${got.join(', ') || 'none'})`);
    let cursor = 1;
    phases.forEach((p, i) => {
      const [a, b] = Array.isArray(p.episodes) ? p.episodes.map(Number) : [NaN, NaN];
      if (!(a >= 1 && b >= a && b <= n)) { out.push(`outline.structure[${i}] (${p.phase}): episodes must be [from, to] inside 1–${n}`); return; }
      if (n === 1) {
        if (!(a === 1 && b === 1)) out.push(`outline.structure[${i}] (${p.phase}): for a 1-episode drama both phases must be [1, 1]`);
      } else {
        if (a !== cursor) out.push(`outline.structure[${i}] (${p.phase}) starts at ${a}, expected ${cursor} — the phases must tile the episodes without gaps`);
        cursor = b + 1;
      }
      for (const key of ['task', 'satisfactionPlan', 'hookPlan']) if (!String(p[key] || '').trim()) out.push(`outline.structure[${i}] (${p.phase}): ${key} is empty`);
      if (p.phase === 'golden') {
        // 黄金窗口 is the first ~20 % — and never less than the first three episodes of a long run.
        const cap = Math.max(Math.ceil(n * (params.format === 'movie' ? 0.3 : 0.2)), n >= 6 ? 3 : 1);
        if (b > cap) out.push(`golden window ends at episode ${b}; for ${n} episodes it must end by ${cap} (the first ~20 %)`);
        if (n >= 6 && b < 3) out.push(`golden window ends at episode ${b}; with ${n} episodes the first three episodes are the retention window`);
      }
    });
    if (n !== 1 && phases.length && cursor - 1 !== n && !out.some((m) => m.includes('inside 1'))) out.push(`outline.structure ends at episode ${cursor - 1}, the drama has ${n}`);
    return out;
  }),
  gate('guideline', 'outline', '创作指引: tone, dialogue, visuals, limits, ≥3 forbidden, 3–5 priorities', ({ project }) => {
    const out = [];
    const g = project.outline?.guideline;
    if (!isObject(g)) return ['outline.guideline is missing — the 创作指引 is re-read before every stage'];
    for (const key of ['tone', 'emotionalIntensity', 'dialogueStyle', 'visualStyle', 'productionLimits']) if (!String(g[key] || '').trim()) out.push(`outline.guideline.${key} is empty`);
    const forbidden = asList(g.forbidden).filter((x) => String(x).trim());
    if (forbidden.length < 3) out.push(`outline.guideline.forbidden has ${forbidden.length} rules, needs at least 3 (what this drama must never do)`);
    const priorities = asList(g.priorities).filter((x) => String(x).trim());
    if (priorities.length < 3 || priorities.length > 5) out.push(`outline.guideline.priorities has ${priorities.length} entries, needs 3–5 不可偏离重点`);
    if (/\{\{|\}\}/.test(JSON.stringify(g))) out.push('outline.guideline still contains {{placeholders}}');
    return out;
  }),
  gate('episode-design', 'outline', '分集目录: every episode has function / task / change / 爽点 / 钩子, and the first three build retention', ({ project, params }) => {
    const out = [];
    const eps = project.outline?.episodes || [];
    const n = Number(params.episodes) || 0;
    const engine = String(project.outline?.brief?.satisfactionEngine || '');
    const fnOf = (e) => asList(e.function).map(String);
    eps.forEach((e) => {
      const where = `ep ${e.ep}`;
      const fns = fnOf(e);
      if (!fns.length) out.push(`${where}: function is empty (${EPISODE_FUNCTIONS.join(' / ')})`);
      for (const f of fns) if (!EPISODE_FUNCTIONS.includes(f)) out.push(`${where}: function "${f}" is not one of ${EPISODE_FUNCTIONS.join(' / ')}`);
      const task = isObject(e.task) ? e.task : {};
      for (const key of ['goal', 'obstacle', 'stake']) if (!String(task[key] || '').trim()) out.push(`${where}: task.${key} is empty (本集任务: 目标 / 阻力 / 代价)`);
      if (!String(e.change || '').trim()) out.push(`${where}: change is empty — 这一集改变了什么? if only a conversation happened, the episode is not strong enough`);
      const sat = isObject(e.satisfaction) ? e.satisfaction : {};
      if (!SATISFACTION_TYPES.includes(sat.type)) out.push(`${where}: satisfaction.type must be one of ${SATISFACTION_TYPES.join(' / ')}`);
      if (!String(sat.action || '').trim()) out.push(`${where}: satisfaction.action is empty — a 爽点 is done by a visible action, not a feeling`);
      if (!HOOK_TYPES.includes(e.hookType)) out.push(`${where}: hookType must be one of ${HOOK_TYPES.join(' / ')}`);
      for (const key of ['change']) if (QUOTE_RE.test(String(e[key] || ''))) out.push(`${where}: ${key} contains dialogue quotes`);
    });
    const byEp = (k) => eps.find((e) => Number(e.ep) === k);
    const e1 = byEp(1);
    if (e1 && fnOf(e1).length && !fnOf(e1).includes('开局钩子')) out.push('ep 1: function must include 开局钩子 — the first episode grabs');
    if (n >= 3 && params.format !== 'movie') {
      const e2 = byEp(2), e3 = byEp(3);
      if (e2 && engine && e2.satisfaction?.type && !engine.includes(e2.satisfaction.type)) out.push(`ep 2: satisfaction.type "${e2.satisfaction.type}" must be the brief's engine (${engine}) — episode two proves the 爽点`);
      if (e3 && fnOf(e3).length && !fnOf(e3).some((f) => ['冲突升级', '身份揭露', '大反转'].includes(f))) out.push('ep 3: function must include 冲突升级 / 身份揭露 / 大反转 — episode three widens the main line');
    }
    const last = byEp(n);
    if (last && n > 1 && fnOf(last).length && !fnOf(last).some((f) => ['清算收束', '大反转'].includes(f))) out.push(`ep ${n}: the finale's function must include 清算收束 or 大反转`);
    let same = 1;
    for (let i = 1; i < eps.length; i++) {
      same = eps[i].hookType && eps[i].hookType === eps[i - 1].hookType ? same + 1 : 1;
      if (same === 4) out.push(`ep ${eps[i].ep}: the same hookType "${eps[i].hookType}" four episodes in a row — vary the hook`);
    }
    return out;
  }),

  // ── characters ────────────────────────────────────────────────────────
  gate('profile', 'characters', 'profiles complete in the drama language, each with a distinct name-free English identity', ({ project }) => {
    const out = [];
    for (const c of project.characters || []) {
      if (!String(c.oneLiner || '').trim()) out.push(`${c.id}: oneLiner is empty`);
      const p = c.profile || {};
      for (const key of ['gender', 'ageRange', 'identity', 'appearance', 'temperament', 'motivation']) {
        if (!String(p[key] || '').trim()) out.push(`${c.id}: profile.${key} is empty`);
      }
      if (!Array.isArray(p.personality) || p.personality.length < 3 || p.personality.length > 5) out.push(`${c.id}: profile.personality needs 3–5 words`);
      if (!Array.isArray(p.evidence)) out.push(`${c.id}: profile.evidence must be an array (empty is fine)`);
      // How a prompt says "this person" without saying who they are.
      const identity = String(c.identityEn || '').trim();
      if (!identity) out.push(`${c.id}: identityEn is empty — a short English identity with no name ("the woman in her mid thirties"), used wherever a prompt has to attribute a line`);
      else {
        if (!isEnglish(identity)) out.push(`${c.id}: identityEn must be English`);
        if (identity.length > 80) out.push(`${c.id}: identityEn is ${identity.length} chars, max 80`);
        for (const nm of forbiddenNames(project)) if (containsName(identity, nm)) out.push(`${c.id}: identityEn contains the name "${nm}"`);
      }
    }
    const seenIdentity = new Map();
    for (const c of project.characters || []) {
      const key = String(c.identityEn || '').trim().toLowerCase();
      if (!key) continue;
      if (seenIdentity.has(key)) out.push(`${c.id}: identityEn is the same as ${seenIdentity.get(key)}'s — two people a prompt cannot tell apart`);
      else seenIdentity.set(key, c.id);
    }
    return out;
  }),
  gate('char-prompts', 'characters', 'image prompts in params.imagePromptLang (English by default), no names, ethnicity + era stated', ({ project, params }) => {
    const out = [];
    const names = forbiddenNames(project);
    const kit = imagePromptKit(params);
    for (const c of project.characters || []) {
      const img = c.image || {};
      for (const key of ['prompt', 'negativePrompt', 'sheet']) {
        const text = String(img[key] || '');
        if (!text.trim()) { out.push(`${c.id}: image.${key} is empty`); continue; }
        if (!kit.inLang(text)) out.push(`${c.id}: image.${key} must be ${kit.label} (params.imagePromptLang = ${params.imagePromptLang})`);
        for (const n of names) if (containsName(text, n)) out.push(`${c.id}: image.${key} contains the name "${n}" — describe, don't name`);
      }
      if (!Array.isArray(img.tags) || !img.tags.length) out.push(`${c.id}: image.tags is empty`);
      if (img.prompt && !kit.ethnicity(img.prompt)) out.push(`${c.id}: image.prompt must state ethnicity / facial heritage${kit.zh ? '（如 东亚、汉族）' : ''}`);
      if (img.prompt && !kit.era(img.prompt)) out.push(`${c.id}: image.prompt must state the era${kit.zh ? '（如 当代、秦末汉初、唐代）' : ''}`);
      if (img.sheet && !kit.sheetRatio(img.sheet)) out.push(`${c.id}: image.sheet must specify the 16:9 canvas`);
      if (img.sheet && !kit.hasRender(img.sheet)) out.push(`${c.id}: image.sheet must contain the ${params.style} render phrase "${kit.renderKey}…" (see STYLE_PRESETS${kit.zh ? '.renderZh' : ''})`);
      const neg = String(img.negativePrompt || '');
      for (const word of kit.negativeMustNot) if (kit.has(neg, word)) out.push(`${c.id}: style ${params.style} must not ban "${word}" in the negative prompt`);
      for (const word of kit.negativeMust) if (!kit.has(neg, word)) out.push(`${c.id}: style ${params.style} must ban "${word}" in the negative prompt`);
    }
    return out;
  }),
  gate('voice', 'characters', 'voice: six local fields, a 3–5 s acted sample line, a compact English video direction, prompt ≤ 400 chars, no quoted lines', ({ project, params }) => {
    const out = [];
    for (const c of project.characters || []) {
      const v = c.voice || {};
      for (const key of ['timbre', 'pitch', 'pace', 'accent', 'emotion']) {
        const text = String(v[key] || '');
        if (!text.trim()) { out.push(`${c.id}: voice.${key} is empty`); continue; }
        // pasted verbatim beside the character's first line in every Chinese segment prompt, and into the voice-sample prompt
        const nm = forbiddenNames(project).find((n) => containsName(text, n));
        if (nm) out.push(`${c.id}: voice.${key} contains the name "${nm}" — it is pasted into prompts; say 对她 / 对他 or describe the person`);
      }
      if (params.voiceSamples !== false) {
        const sample = v.sample || {};
        const line = String(sample.line || '').trim();
        const direction = String(sample.direction || '').trim();
        if (!line) out.push(`${c.id}: voice.sample.line is empty — one short acted line for the voice reference`);
        else {
          const [lo, hi] = params.voiceSampleSeconds || [3, 5];
          const secs = voiceSampleSeconds(c, params);
          if (secs < lo || secs > hi) out.push(`${c.id}: voice.sample.line runs ≈${round2(secs)} s at ${params.speechCharsPerSecond} chars/s, must be ${lo}–${hi} s (about ${Math.ceil(lo * params.speechCharsPerSecond)}–${Math.floor(hi * params.speechCharsPerSecond)} characters)`);
          if (QUOTE_RE.test(line)) out.push(`${c.id}: voice.sample.line must not carry quote marks — the engine reads them`);
        }
        if (!direction) out.push(`${c.id}: voice.sample.direction is empty — say how it is acted; it becomes the parenthetical the model obeys`);
        else {
          const nm = forbiddenNames(project).find((n) => containsName(direction, n));
          if (nm) out.push(`${c.id}: voice.sample.direction contains the name "${nm}" — it goes into the voice-sample prompt`);
        }
      }
      // The compact form the video prompt puts beside every line this character speaks.
      const vd = String(v.videoDirection || '').trim();
      if (!vd) out.push(`${c.id}: voice.videoDirection is empty — one short English clause (how they speak: pace, where the voice sits, what it does at the end of a phrase, accent) that goes beside every line they say in a video prompt`);
      else {
        if (!isEnglish(vd)) out.push(`${c.id}: voice.videoDirection must be English — it goes into an English video prompt`);
        if (vd.length > 160) out.push(`${c.id}: voice.videoDirection is ${vd.length} chars, max 160 — it is repeated on every line, so compress voice.prompt`);
        if (QUOTED_LINE_RE.test(vd)) out.push(`${c.id}: voice.videoDirection contains a quoted line`);
        for (const nm of forbiddenNames(project)) if (containsName(vd, nm)) out.push(`${c.id}: voice.videoDirection contains the name "${nm}"`);
      }
      const prompt = String(v.prompt || '');
      if (!prompt.trim()) out.push(`${c.id}: voice.prompt is empty`);
      else {
        if (!isEnglish(prompt)) out.push(`${c.id}: voice.prompt must be English`);
        if (prompt.length > 400) out.push(`${c.id}: voice.prompt is ${prompt.length} chars, max 400 — write a parameter string, not prose`);
        if (QUOTED_LINE_RE.test(prompt)) out.push(`${c.id}: voice.prompt contains a quoted line — engines read it aloud`);
        const nm = forbiddenNames(project).find((n) => containsName(prompt, n));
        if (nm) out.push(`${c.id}: voice.prompt contains the name "${nm}"`);
      }
    }
    return out;
  }),
  gate('distinct', 'characters', 'characters are distinguishable (prompt similarity < 75 %)', ({ project }) => {
    const out = [];
    const chars = project.characters || [];
    for (let i = 0; i < chars.length; i++) {
      for (let j = i + 1; j < chars.length; j++) {
        const a = chars[i], b = chars[j];
        const img = jaccard(a.image?.prompt, b.image?.prompt);
        const voice = jaccard(a.voice?.prompt, b.voice?.prompt);
        if (img > 0.75) out.push(`${a.id} and ${b.id}: image prompts are ${Math.round(img * 100)}% alike — differentiate face, build, clothing`);
        if (voice > 0.75) out.push(`${a.id} and ${b.id}: voice prompts are ${Math.round(voice * 100)}% alike`);
      }
    }
    return out;
  }),

  gate('bible', 'characters', '人物圣经: function, hook line, want ≠ need, misbelief, contradiction, speech, arc — by tier', ({ project, params }) => {
    const out = [];
    const n = Number(params.episodes) || 0;
    for (const c of project.characters || []) {
      const b = isObject(c.bible) ? c.bible : null;
      if (!b) { out.push(`${c.id}: bible is missing (剧情功能 at least; the full 人物圣经 for leads and support)`); continue; }
      const need = (key, label = key) => { if (!String(b[key] || '').trim()) out.push(`${c.id}: bible.${label} is empty`); };
      if (!CHARACTER_FUNCTIONS.includes(b.function)) out.push(`${c.id}: bible.function must be one of ${CHARACTER_FUNCTIONS.join(' / ')}`);
      if (c.tier === 'functional') continue;
      for (const key of ['hookLine', 'want', 'need', 'misbelief', 'contradiction', 'pressureResponse']) need(key);
      const speech = isObject(b.speech) ? b.speech : {};
      for (const key of ['rhythm', 'silence']) if (!String(speech[key] || '').trim()) out.push(`${c.id}: bible.speech.${key} is empty (说话节奏 / 沉默方式 — the dialogue is written from this)`);
      if (speech.register && !REGISTERS.includes(normalizeRegister(speech.register))) out.push(`${c.id}: bible.speech.register "${speech.register}" is not one of ${REGISTERS.join(' / ')}`);
      const want = String(b.want || '').replace(/\s+/g, ''), needV = String(b.need || '').replace(/\s+/g, '');
      if (want && want === needV) out.push(`${c.id}: bible.want and bible.need are the same sentence — Want is the goal they chase, Need is the truth they must face`);
      if (c.tier !== 'lead') continue;
      for (const key of ['wound', 'firstImpression', 'finalUnderstanding']) need(key);
      const choices = asList(b.pastChoices);
      if (choices.length < 2) out.push(`${c.id}: bible.pastChoices needs at least 2 past choices (when / pressure / choice / gained / lost / residue)`);
      choices.forEach((ch, i) => { for (const key of ['when', 'pressure', 'choice', 'gained', 'lost', 'residue']) if (!String(ch?.[key] || '').trim()) out.push(`${c.id}: bible.pastChoices[${i}].${key} is empty`); });
      for (const key of ['forbidden', 'mustFace']) {
        const items = asList(b[key]).map((x) => String(x).trim());
        if (items.length !== 3) out.push(`${c.id}: bible.${key} needs exactly 3 entries (got ${items.length})`);
        for (const it of items) if (it.length < 6) out.push(`${c.id}: bible.${key} entry "${it}" is too short to be a rule`);
      }
      const arc = asList(b.arc);
      if (arc.length < 3) out.push(`${c.id}: bible.arc needs at least 3 stages (${ARC_STAGES.join(' / ')})`);
      arc.forEach((st, i) => {
        if (!ARC_STAGES.includes(st?.stage)) out.push(`${c.id}: bible.arc[${i}].stage must be one of ${ARC_STAGES.join(' / ')}`);
        if (!(Number(st?.episode) >= 1 && Number(st?.episode) <= n)) out.push(`${c.id}: bible.arc[${i}].episode ${st?.episode} is outside 1–${n}`);
        for (const key of ['state', 'change']) if (!String(st?.[key] || '').trim()) out.push(`${c.id}: bible.arc[${i}].${key} is empty`);
      });
      if (arc.length && !arc.some((st) => st?.stage === '高潮选择')) out.push(`${c.id}: bible.arc has no 高潮选择 stage — where Want and Need collide`);
    }
    return out;
  }),
  gate('relationships', 'characters', '人物关系网: leads have relationships with surface / real / power; a secret somewhere in the cast', ({ project, params }) => {
    const out = [];
    const n = Number(params.episodes) || 0;
    const ids = new Set((project.characters || []).map((c) => c.id));
    let secrets = 0;
    for (const c of project.characters || []) {
      const rels = asList(c.profile?.relationships);
      rels.forEach((r, i) => {
        if (r?.id && !ids.has(r.id)) out.push(`${c.id}: relationships[${i}].id ${r.id} is not a character`);
        if (r?.turnEpisode != null && !(Number(r.turnEpisode) >= 1 && Number(r.turnEpisode) <= n)) out.push(`${c.id}: relationships[${i}].turnEpisode ${r.turnEpisode} is outside 1–${n}`);
        if (String(r?.secret || '').trim()) secrets += 1;
      });
      if (c.tier !== 'lead') continue;
      const full = rels.filter((r) => r?.id && ids.has(r.id) && ['surface', 'real', 'power'].every((k) => String(r[k] || '').trim()));
      if (!full.length) out.push(`${c.id}: a lead needs at least one relationship with id + surface (表面关系) + real (真正关系) + power (权力差)`);
    }
    if ((project.characters || []).some((c) => c.tier === 'lead') && !secrets) out.push('no relationship in the cast carries a secret — 秘密与谎言 is where the reversals come from');
    return out;
  }),

  // ── story genres (outline) ────────────────────────────────────────────
  gate('story-revenge', 'outline', '复仇/逆袭: an early payback, no long stretch without one, a payback ladder that climbs the antagonist tiers, the hero lands the last blow', ({ project, params }) => {
    if (!storyOf(params).includes('revenge')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    const eps = outlineEpisodes(project);
    const mixed = storyOf(params).length > 1;
    const isPayback = (e) => PAYBACK_TYPES.includes(e.satisfaction?.type);
    if (!waived.has('first-payback') && N >= 3 && !eps.some((e) => e.ep <= span(params, 3, 0.2) && isPayback(e))) out.push(`复仇: no payback 爽点 (${PAYBACK_TYPES.join(' / ')}) in units 1–${span(params, 3, 0.2)} — close one full 压→爽 loop inside the golden opening`);
    const gapMax = span(params, mixed ? 5 : 3, mixed ? 0.3 : 0.2);
    const gap = longestRun(eps, (e) => !isPayback(e));
    if (!waived.has('payback-gap') && gap.len > gapMax) out.push(`复仇: ${gap.len} episodes in a row from E${pad2(gap.from)} without a payback 爽点 — at most ${gapMax}${mixed ? ' when mixed with another genre' : ''}`);
    const chars = project.characters || [];
    const byId = new Map(chars.map((c) => [c.id, c]));
    const antagonists = chars.filter((c) => isObject(c.antagonist));
    const paybacks = asList(project.outline?.paybacks);
    if (!waived.has('payback-ledger')) {
      if (!antagonists.length) out.push('复仇: no character has an antagonist block { tier 1–3, firstPressEp, motive } — the ladder needs rungs');
      for (const a of antagonists) {
        if (![1, 2, 3].includes(Number(a.antagonist.tier))) out.push(`${a.id}: antagonist.tier must be 1 (petty oppressor), 2 (power holder) or 3 (arch-nemesis)`);
        if (!String(a.antagonist.motive || '').trim()) out.push(`${a.id}: antagonist.motive is empty — an antagonist with no reason of their own is an 极端反派`);
      }
      if (!paybacks.length) out.push('复仇: outline.paybacks is empty — list every payback { ep, target, scale: small / big / final, by, how }');
      for (const [i, pb] of paybacks.entries()) {
        const where = `paybacks[${i}]`;
        if (!(Number(pb.ep) >= 1 && Number(pb.ep) <= N)) out.push(`${where}: ep must be 1–${N}`);
        if (!byId.get(pb.target)?.antagonist) out.push(`${where}: target ${pb.target} is not a character with an antagonist block`);
        if (!PAYBACK_SCALES.includes(pb.scale)) out.push(`${where}: scale must be one of ${PAYBACK_SCALES.join(' / ')}`);
        if (!byId.has(pb.by)) out.push(`${where}: by ${pb.by} is not a character — who lands it`);
      }
      for (const a of antagonists) {
        const finals = paybacks.filter((pb) => pb.target === a.id && pb.scale === 'final');
        if (finals.length !== 1) out.push(`${a.id}: ${finals.length} final paybacks — every antagonist is finished exactly once`);
      }
    }
    const finalOf = (a) => paybacks.find((pb) => pb.target === a.id && pb.scale === 'final');
    if (!waived.has('setup-before-payback')) {
      for (const a of antagonists) {
        const first = paybacks.filter((pb) => pb.target === a.id).map((pb) => Number(pb.ep)).sort((x, y) => x - y)[0];
        const press = Number(a.antagonist.firstPressEp);
        if (!(press >= 1)) { out.push(`${a.id}: antagonist.firstPressEp is required — the episode they first press the hero`); continue; }
        const need = Number(a.antagonist.tier) >= 2 ? span(params, 3, 0.1) : 1;
        if (first && first - press < need) out.push(`${a.id}: first payback in E${pad2(first)} only ${first - press} episode(s) after they first press in E${pad2(press)} — a tier ${a.antagonist.tier} needs ${need}`);
      }
    }
    const top = Math.max(0, ...antagonists.map((a) => Number(a.antagonist.tier) || 0));
    if (!waived.has('tiers-ascending') && antagonists.length) {
      const order = antagonists.filter(finalOf).map((a) => ({ a, ep: Number(finalOf(a).ep), tier: Number(a.antagonist.tier) })).sort((x, y) => x.ep - y.ep);
      for (let i = 1; i < order.length; i++) if (order[i].tier < order[i - 1].tier) out.push(`${order[i].a.id} (tier ${order[i].tier}) is finished in E${pad2(order[i].ep)}, after ${order[i - 1].a.id} (tier ${order[i - 1].tier}) — the ladder climbs: lower tiers fall first`);
      const topFinal = order.filter((x) => x.tier === top).map((x) => x.ep).sort((x, y) => y - x)[0];
      if (runsAtLeast(params, 10) && topFinal && topFinal < Math.ceil(0.8 * N)) out.push(`复仇: the top antagonist falls in E${pad2(topFinal)} — the arch-nemesis is finished in the climax, at ${Math.ceil(0.8 * N)} or later`);
    }
    if (!waived.has('big-payback-cadence') && runsAtLeast(params, 20)) {
      const esc = (project.outline?.structure || []).find((x) => x.phase === 'escalation');
      if (esc) {
        const bigs = paybacks.filter((pb) => pb.scale !== 'small').map((pb) => Number(pb.ep)).filter((ep) => ep >= esc.episodes[0] && ep <= esc.episodes[1]).sort((x, y) => x - y);
        const marks = [Number(esc.episodes[0]) - 1, ...bigs, Number(esc.episodes[1])];
        const cadence = span(params, 10, 0.3);
        for (let i = 1; i < marks.length; i++) if (marks[i] - marks[i - 1] > cadence) { out.push(`复仇: E${pad2(marks[i - 1] + 1)}–E${pad2(marks[i])} is more than ${cadence} units of escalation without a big payback — 小爽 builds, but a big one lands every 5–10 episodes`); break; }
      }
    }
    if (!waived.has('hero-delivers')) {
      for (const a of antagonists.filter((x) => Number(x.antagonist.tier) === top)) {
        const f = finalOf(a);
        if (f && byId.get(f.by)?.tier !== 'lead') out.push(`${a.id}: the arch-nemesis is finished by ${f.by}, not a lead — the backer may stand behind the hero, never land the last blow`);
      }
    }
    return out;
  }),
  gate('story-sweet', 'outline', '甜宠: sugar in most episodes and never far apart, the milestones on time (meet E1, bind ≤ E3, touch ≤ E5, confession mid-run), short misunderstandings, one black moment, a happy ending', ({ project, params }) => {
    if (!storyOf(params).includes('sweet')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    const eps = outlineEpisodes(project);
    const mixed = storyOf(params).length > 1;
    const isSweet = (e) => SWEET_TYPES.includes(e.satisfaction?.type);
    const share = eps.length ? eps.filter(isSweet).length / eps.length : 0;
    const want = mixed ? 0.25 : 0.4;
    if (!waived.has('sweet-share') && N >= 3 && share < want) out.push(`甜宠: ${Math.round(share * 100)} % of episodes pay in sugar (${SWEET_TYPES.join(' / ')}) — at least ${Math.round(want * 100)} %${mixed ? ' when mixed' : ''}`);
    if (!waived.has('sweet-gap')) {
      const extra = mixed ? 2 : 0;
      const gap = longestRun(eps, (e) => !isSweet(e));
      const climaxGap = phaseOfEp(project, gap.from + gap.len - 1) === 'climax';
      const limit = span(params, (climaxGap ? 4 : 3) + extra, (climaxGap ? 0.25 : 0.2) + (extra ? 0.1 : 0));
      if (gap.len > limit) out.push(`甜宠: ${gap.len} episodes in a row from E${pad2(gap.from)} without sugar — at most ${limit}`);
    }
    const rom = asList(project.outline?.romance);
    for (const [i, m] of rom.entries()) {
      if (!ROMANCE_MILESTONES.includes(m.milestone)) out.push(`romance[${i}]: milestone must be one of ${ROMANCE_MILESTONES.join(' / ')}`);
      if (!(Number(m.ep) >= 1 && Number(m.ep) <= N)) out.push(`romance[${i}]: ep must be 1–${N}`);
    }
    const firstOf = (k) => rom.filter((m) => m.milestone === k).map((m) => Number(m.ep)).sort((a, b) => a - b)[0];
    if (!waived.has('meet-bind')) {
      if (firstOf('meet') !== 1) out.push('甜宠: the leads meet in E01 (romance milestone meet at ep 1)');
      if (!(firstOf('bind') <= span(params, 3, 0.15))) out.push(`甜宠: nothing binds the leads by E${pad2(span(params, 3, 0.15))} (milestone bind: 闪婚 / 契约 / 同居 / 替嫁 / 婚约) — without it they drift apart`);
    }
    const touch = Math.min(firstOf('touch') || Infinity, firstOf('kiss') || Infinity);
    if (!waived.has('first-touch') && runsAtLeast(params, 10) && !(touch <= span(params, 5, 0.3))) out.push(`甜宠: no physical closeness (milestone touch) by E${pad2(span(params, 5, 0.3))} — show the promise early`);
    if (!waived.has('first-kiss') && runsAtLeast(params, 10) && !(firstOf('kiss') <= Math.floor(0.5 * N))) out.push(`甜宠: no first kiss by E${pad2(Math.floor(0.5 * N))} (half the run)`);
    if (!waived.has('midpoint-confession') && runsAtLeast(params, 20)) {
      const lo = Math.ceil(0.4 * N), hi = Math.floor(0.6 * N);
      if (!rom.some((m) => m.milestone === 'confession' && Number(m.ep) >= lo && Number(m.ep) <= hi)) out.push(`甜宠: no confession between E${pad2(lo)} and E${pad2(hi)} — the midpoint of love`);
    }
    if (!waived.has('misunderstanding-run')) {
      let long = 0;
      for (const m of rom.filter((x) => x.milestone === 'misunderstanding')) {
        const len = Number(m.until) - Number(m.ep) + 1;
        if (!(len >= 1)) { out.push(`misunderstanding at E${pad2(m.ep)}: until (the episode it clears) is required`); continue; }
        const limit = phaseOfEp(project, Number(m.ep)) === 'climax' ? span(params, 5, 0.3) : span(params, 3, 0.2);
        if (len > limit) out.push(`甜宠: the misunderstanding from E${pad2(m.ep)} lasts ${len} episodes — at most ${limit}; a misunderstanding one line would clear loses the audience`);
        if (len > span(params, 3, 0.2)) long += 1;
      }
      if (long > 1) out.push(`甜宠: ${long} misunderstandings run past the limit — only one may`);
    }
    const blacks = rom.filter((m) => m.milestone === 'black-moment');
    if (!waived.has('black-moment')) {
      if (blacks.length > 1) out.push(`甜宠: ${blacks.length} black moments — the genre allows one`);
      for (const b of blacks) {
        const ep = Number(b.ep);
        if (runsAtLeast(params, 10) && (ep < Math.ceil(0.7 * N) || ep > Math.floor(0.9 * N))) out.push(`甜宠: the black moment in E${pad2(ep)} belongs between E${pad2(Math.ceil(0.7 * N))} and E${pad2(Math.floor(0.9 * N))}`);
        if (!rom.some((m) => ['reconcile', 'commit'].includes(m.milestone) && Number(m.ep) > ep && Number(m.ep) <= ep + span(params, 5, 0.25))) out.push(`甜宠: nothing reconciles the leads within ${span(params, 5, 0.25)} units of the black moment in E${pad2(ep)}`);
      }
    }
    if (!waived.has('he-ending') && N >= 3 && !eps.filter((e) => e.ep > N - span(params, 3, 0.15)).some(isSweet)) out.push('甜宠: nothing near the end pays in sugar — the genre promises a happy ending');
    return out;
  }),
  gate('story-mystery', 'outline', '悬疑: one central question asked early and answered late, the culprit on screen early, every answer built from clues planted well before it, red herrings dismissed, a bounded number of open questions', ({ project, params }) => {
    if (!storyOf(params).includes('mystery')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    const mode = project.outline?.mysteryMode || 'whodunit';
    if (!MYSTERY_MODES.includes(mode)) out.push(`outline.mysteryMode must be one of ${MYSTERY_MODES.join(' / ')}`);
    const qs = asList(project.outline?.questions);
    const clues = asList(project.outline?.clues);
    const clueById = new Map(clues.map((c) => [c.id, c]));
    const golden = (project.outline?.structure || []).find((x) => x.phase === 'golden');
    const goldenEnd = golden ? Number(golden.episodes[1]) : 3;
    for (const [i, c] of clues.entries()) {
      if (!c.id || !String(c.what || '').trim()) out.push(`clues[${i}]: id and what are required`);
      if (!['true', 'red-herring'].includes(c.kind)) out.push(`clues[${i}]: kind must be true or red-herring`);
      if (!(Number(c.plantEp) >= 1 && Number(c.plantEp) <= N)) out.push(`clues[${i}]: plantEp must be 1–${N}`);
      if (c.prop && !(project.props || []).some((p) => p.id === c.prop)) out.push(`clues[${i}]: prop ${c.prop} does not exist — a clue is something the camera can show`);
    }
    const central = qs.filter((q) => Number(q.layer) === 1);
    if (!waived.has('central-question')) {
      if (central.length !== 1) out.push(`悬疑: ${central.length} layer-1 questions — exactly one central question hangs over the drama`);
      for (const q of central) {
        if (!(Number(q.openEp) <= span(params, 3, 0.15))) out.push(`悬疑: the central question opens in E${pad2(q.openEp)} — ask it by E${pad2(span(params, 3, 0.15))}`);
        if (runsAtLeast(params, 10) && !(Number(q.answerEp) >= Math.ceil(0.8 * N) && Number(q.answerEp) <= N)) out.push(`悬疑: the central question is answered in E${pad2(q.answerEp)} — the truth lands in the climax, E${pad2(Math.ceil(0.8 * N))}–E${pad2(N)}`);
      }
    }
    if (!waived.has('culprit-early') && mode !== 'thriller') {
      const culprits = (project.characters || []).filter((c) => c.mysteryRole === 'culprit');
      if (culprits.length !== 1) out.push(`悬疑: ${culprits.length} characters with mysteryRole culprit — exactly one mastermind (accomplices are accomplice)`);
      const limit = runsAtLeast(params, 10) ? Math.min(Math.max(span(params, 5, 0.25), goldenEnd), Math.ceil(0.3 * N)) : 1;
      for (const c of culprits) if (!(Number(c.firstEp) <= limit)) out.push(`${c.id}: the culprit first appears in E${pad2(c.firstEp)} — on screen by E${pad2(limit)}, or the solution cheats`);
    }
    for (const [i, q] of qs.entries()) {
      if (![1, 2, 3].includes(Number(q.layer))) out.push(`questions[${i}]: layer must be 1 (central), 2 (major) or 3 (local)`);
      if (!(Number(q.openEp) >= 1)) out.push(`questions[${i}]: openEp is required`);
      if (!q.answerEp) continue;
      const own = asList(q.clues).map((id) => clueById.get(id));
      if (own.some((c) => !c)) out.push(`questions[${i}]: clue ${asList(q.clues).find((id) => !clueById.get(id))} does not exist`);
      const trueClues = own.filter((c) => c && c.kind === 'true');
      const need = { 1: 3, 2: 2, 3: 1 }[Number(q.layer)] || 1;
      if (!waived.has('clue-count') && trueClues.length < need) out.push(`questions[${i}] (layer ${q.layer}): answered with ${trueClues.length} true clue(s) — at least ${need}, all shown before the answer`);
      const answer = Number(q.answerEp);
      const lead = Math.min({ 1: Math.max(span(params, 10, 0.25), Math.ceil(0.15 * N)), 2: span(params, 3, 0.1), 3: 1 }[Number(q.layer)] || 1, Math.max(1, answer - 1));
      if (!waived.has('clue-lead')) {
        for (const c of trueClues) if (answer - Number(c.plantEp) < lead) out.push(`questions[${i}]: clue ${c.id} is planted in E${pad2(c.plantEp)}, only ${answer - Number(c.plantEp)} episode(s) before the answer in E${pad2(answer)} — at least ${lead}`);
        if (Number(q.layer) === 1 && runsAtLeast(params, 10) && !trueClues.some((c) => Number(c.plantEp) <= goldenEnd)) out.push(`questions[${i}]: no clue to the central question is planted in the golden episodes — play the cards early`);
      }
      if (!waived.has('clue-echo')) {
        for (const c of trueClues) {
          if (answer - Number(c.plantEp) <= span(params, 20, 0.5)) continue;
          if (!asList(c.echoEps).map(Number).some((e) => e < answer && answer - e <= span(params, 15, 0.35))) out.push(`clue ${c.id}: ${answer - Number(c.plantEp)} units between plant and payoff — echo it (echoEps) within ${span(params, 15, 0.35)} units of the answer, or the audience has forgotten it`);
        }
      }
    }
    if (!waived.has('red-herrings')) {
      const reds = clues.filter((c) => c.kind === 'red-herring');
      const trues = clues.filter((c) => c.kind === 'true');
      if (reds.length > trues.length) out.push(`悬疑: ${reds.length} red herrings against ${trues.length} true clues — fewer false trails than true ones, or the audience feels tricked`);
      const truthEp = Number(central[0]?.answerEp) || N;
      for (const r of reds) if (!(Number(r.dismissedEp) > Number(r.plantEp) && Number(r.dismissedEp) <= truthEp)) out.push(`red herring ${r.id}: dismissedEp must fall after it is planted and no later than the truth (E${pad2(truthEp)})`);
    }
    if (!waived.has('open-questions')) {
      for (let ep = 1; ep <= N; ep++) {
        const open = qs.filter((q) => Number(q.openEp) <= ep && !(Number(q.answerEp) <= ep)).length;
        if (open > 6) { out.push(`悬疑: ${open} questions are open in E${pad2(ep)} — at most 6, or the fragment viewer is lost`); break; }
      }
    }
    return out;
  }),
  gate('story-comedy', 'outline', '喜剧: a comic premise, every lead and support with a comic flaw, a straight man, running gags that recur and pay off late', ({ project, params }) => {
    if (!storyOf(params).includes('comedy')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    if (!waived.has('comic-premise') && !String(project.outline?.brief?.comicPremise || '').trim()) out.push('喜剧: outline.brief.comicPremise is empty — the gap between the normal world and the comic one (e.g. an 18-year-old body with a great-grandmother inside)');
    if (!waived.has('comic-cast')) {
      const cast = (project.characters || []).filter((c) => ['lead', 'support'].includes(c.tier));
      for (const c of cast) {
        if (!String(c.comic?.flaw || '').trim()) out.push(`${c.id}: comic.flaw is empty — every lead and support has a named comic flaw`);
        if (c.comic?.role && !COMIC_ROLES.includes(c.comic.role)) out.push(`${c.id}: comic.role must be one of ${COMIC_ROLES.join(' / ')}`);
      }
      const leads = cast.filter((c) => c.tier === 'lead').map((c) => String(c.comic?.flaw || '').trim()).filter(Boolean);
      if (new Set(leads).size < leads.length) out.push('喜剧: two leads share a comic flaw — each one is funny in their own way');
      if (cast.length && !cast.some((c) => ['捧', 'both'].includes(c.comic?.role))) out.push('喜剧: nobody plays it straight (comic.role 捧 or both) — if everyone is unusual, nobody is');
    }
    if (!waived.has('running-gags')) {
      const gags = asList(project.outline?.runningGags);
      const need = runsAtLeast(params, 30) ? 2 : 1;
      if (runsAtLeast(params, 6) && gags.length < need) out.push(`喜剧: ${gags.length} running gag(s) — at least ${need}`);
      const minOcc = Math.min(3, Math.max(1, N));
      const minGap = runsAtLeast(params, 30) ? span(params, 3, 0.1) : 1;
      const climax = (project.outline?.structure || []).find((x) => x.phase === 'climax');
      for (const g of gags) {
        const eps = uniq(asList(g.eps).map(Number)).sort((a, b) => a - b);
        if (!g.id || !String(g.premise || '').trim()) out.push('runningGags: every running gag needs id and premise');
        if (eps.length < minOcc) out.push(`running gag ${g.id}: ${eps.length} occurrence(s) — at least ${minOcc}, each one escalated`);
        for (let i = 1; i < eps.length; i++) if (eps[i] - eps[i - 1] < minGap) { out.push(`running gag ${g.id}: E${pad2(eps[i - 1])} and E${pad2(eps[i])} are too close — let it rest ${minGap} episodes`); break; }
        if (runsAtLeast(params, 10) && climax && !(eps[eps.length - 1] >= Number(climax.episodes[0]))) out.push(`running gag ${g.id}: never returns in the climax — pay it off late`);
      }
    }
    return out;
  }),
  gate('story-angst', 'outline', '虐恋: the pain capped early, the turn at a quarter to a half, regret longer than the pain, every wound released within two episodes, an engineered misunderstanding the audience sees, she leaves by choice, the ending honoured, no red lines crossed by the male lead', ({ project, params }) => {
    if (!storyOf(params).includes('angst')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    const a = isObject(project.outline?.angst) ? project.outline.angst : {};
    const beats = asList(a.beats);
    const chars = project.characters || [];
    const byId = new Map(chars.map((c) => [c.id, c]));
    if (!ANGST_ENDINGS.includes(a.ending)) out.push(`outline.angst.ending must be one of ${ANGST_ENDINGS.join(' / ')} — decide it before writing`);
    for (const [i, b] of beats.entries()) {
      if (!ANGST_KINDS.includes(b.kind)) out.push(`angst.beats[${i}]: kind must be one of ${ANGST_KINDS.join(' / ')}`);
      if (!(Number(b.ep) >= 1 && Number(b.ep) <= N)) out.push(`angst.beats[${i}]: ep must be 1–${N}`);
    }
    const pain = beats.filter((b) => b.kind === '虐');
    const regret = beats.filter((b) => b.kind === '悔' || b.kind === '追');
    const turn = Number(a.turnEp);
    if (!waived.has('abuse-cap') && runsAtLeast(params, 10)) {
      const last = Math.max(0, ...pain.filter((b) => !(turn && Number(b.ep) >= turn)).map((b) => Number(b.ep)));
      if (last > Math.floor(0.35 * N)) out.push(`虐恋: the pain runs to E${pad2(last)} before the turn — the 虐 phase is at most ~30 % (E${pad2(Math.floor(0.35 * N))}); it establishes cause and effect, it does not wallow`);
    }
    if (!waived.has('turn-timing') && runsAtLeast(params, 10) && !(turn >= Math.ceil(0.25 * N) && turn <= Math.floor(0.45 * N))) out.push(`虐恋: turnEp (where regret begins) is ${a.turnEp ?? 'missing'} — it belongs between E${pad2(Math.ceil(0.25 * N))} and E${pad2(Math.floor(0.45 * N))}`);
    if (!waived.has('regret-outweighs') && pain.length && regret.length < 1.5 * pain.length) out.push(`虐恋: ${regret.length} regret / pursuit beats against ${pain.length} beats of pain — his regret outweighs her suffering (at least 1.5×)`);
    const he = a.ending === 'HE' || a.ending === 'HE-second';
    const pursuit = beats.filter((b) => b.kind === '追').map((b) => Number(b.ep)).sort((x, y) => x - y);
    if (!waived.has('pursuit-length') && he && runsAtLeast(params, 10)) {
      if (pursuit.length < 3) out.push(`虐恋: ${pursuit.length} pursuit (追) beats — at least three; forgiveness after one cry is 火葬场不够烧`);
      else if (Number(a.reconcileEp) - pursuit[0] < Math.ceil(0.15 * N)) out.push(`虐恋: the pursuit lasts ${Number(a.reconcileEp) - pursuit[0]} episodes — at least ${Math.ceil(0.15 * N)} before she forgives`);
    }
    if (!waived.has('release-cadence')) for (const b of pain) if (!(Number(b.releaseEp) >= Number(b.ep) && Number(b.releaseEp) <= Number(b.ep) + span(params, 2, 0.1))) out.push(`虐恋: the wound in E${pad2(b.ep)} is not released within ${span(params, 2, 0.1)} unit(s) (releaseEp) — pain is a deposit the drama repays; short-drama viewers swipe away`);
    const mb = isObject(a.misbelief) ? a.misbelief : null;
    if (!waived.has('engineered-misbelief')) {
      if (!mb) out.push('虐恋: outline.angst.misbelief is missing — { belief, engineeredBy, evidence, audienceRevealEp, heroRevealEp }: the misunderstanding is engineered, never a sentence nobody says');
      else {
        const by = byId.get(mb.engineeredBy);
        if (!by || by.tier === 'lead') out.push('虐恋: the misbelief is engineered by a non-lead (the 白月光, a rival, the family) — misbelief.engineeredBy');
        if (!String(mb.evidence || '').trim()) out.push('虐恋: misbelief.evidence is empty — the false belief rests on an artifact (a keepsake, a photo, a framed scene)');
        if (!(Number(mb.audienceRevealEp) <= span(params, 3, 0.15))) out.push(`虐恋: the audience learns the truth by E${pad2(span(params, 3, 0.15))} (misbelief.audienceRevealEp) — the tears come from dramatic irony`);
        if (runsAtLeast(params, 10) && !(Number(mb.heroRevealEp) <= Math.floor(0.55 * N))) out.push(`虐恋: he learns the truth (heroRevealEp) by E${pad2(Math.floor(0.55 * N))}`);
      }
    }
    if (!waived.has('exit-by-choice') && runsAtLeast(params, 10)) {
      const x = Number(a.exitEp);
      if (!(x >= Math.ceil(0.1 * N) && x <= Math.floor(0.4 * N)) || (turn && x > turn)) out.push(`虐恋: she leaves by her own choice (exitEp) between E${pad2(Math.ceil(0.1 * N))} and E${pad2(Math.floor(0.4 * N))}, no later than the turn`);
    }
    if (!waived.has('costly-regret')) {
      for (const b of regret) if (!String(b.cost || '').trim()) out.push(`虐恋: the ${b.kind} beat in E${pad2(b.ep)} costs him nothing — every regret and pursuit beat has a cost (status, pride, money, family)`);
      if (he && !beats.some((b) => b.kind === '追' && b.public && (!a.reconcileEp || Number(b.ep) <= Number(a.reconcileEp)))) out.push('虐恋: no public pursuit beat (public: true) before she forgives — the apology is made before witnesses');
    }
    if (!waived.has('ending-contract')) {
      if (he && runsAtLeast(params, 10) && !(Number(a.reconcileEp) >= Math.ceil(0.85 * N))) out.push(`虐恋: a happy ending reconciles late (reconcileEp at E${pad2(Math.ceil(0.85 * N))} or later)`);
      if (he && a.reconcileEp && !beats.some((b) => b.kind === '糖' && Number(b.ep) >= Number(a.reconcileEp))) out.push('虐恋: no sugar (糖) after the reconciliation — 先虐后甜 pays the debt');
      if (a.ending === 'BE' && /甜|HE|圆满|在一起/.test(String(project.outline?.brief?.promise || ''))) out.push('虐恋: the brief promises sweetness but the ending is BE — make the promise honest');
    }
    if (!waived.has('male-lead-red-lines')) {
      if (!asList(project.outline?.brief?.redLines).length) out.push('虐恋: outline.brief.redLines is empty — list what the male lead never does (strike, drug, confine, coerce)');
      for (const b of beats) {
        const inflictor = byId.get(b.inflictor);
        if (inflictor?.tier === 'lead' && ANGST_RED_LINES_RE.test(`${b.cost || ''} ${b.what || ''}`)) out.push(`虐恋: E${pad2(b.ep)} — the male lead crosses a red line (${`${b.cost || ''} ${b.what || ''}`.match(ANGST_RED_LINES_RE)[0]}); 虐 is emotional and situational, never physical abuse by him`);
      }
    }
    return out;
  }),
  gate('story-family', 'outline', '家庭伦理: a family web of two generations, every member resolved, tears on a steady beat, a public vindication before witnesses, secrets hinted before they are told, reconciliation earned by sacrifice, children never used as tools', ({ project, params }) => {
    if (!storyOf(params).includes('family')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    const eps = outlineEpisodes(project);
    const chars = project.characters || [];
    const fam = chars.filter((c) => isObject(c.family));
    if (!waived.has('family-web')) {
      const gens = new Set(fam.map((c) => Number(c.family.generation)).filter((x) => Number.isFinite(x)));
      if (fam.length < 5 || gens.size < 2) out.push(`家庭伦理: ${fam.length} family members over ${gens.size} generation(s) — the genre is a system: at least five members, two generations (characters[].family { generation, role, minor?, endState })`);
    }
    if (!waived.has('every-member-resolves')) for (const c of fam.filter((x) => ['lead', 'support'].includes(x.tier))) if (!FAMILY_END_STATES.includes(c.family.endState)) out.push(`${c.id}: family.endState must be one of ${FAMILY_END_STATES.join(' / ')} — every member of the family ends somewhere`);
    if (!waived.has('tear-cadence') && runsAtLeast(params, 10)) {
      const tears = eps.filter((e) => e.satisfaction?.type === '情感释放');
      if (tears.length < 0.2 * eps.length) out.push(`家庭伦理: ${tears.length} tear episodes (情感释放) — at least 20 %; 泪 is the promise`);
      const gap = longestRun(eps, (e) => e.satisfaction?.type !== '情感释放');
      if (gap.len > span(params, 6, 0.25)) out.push(`家庭伦理: ${gap.len} units in a row from E${pad2(gap.from)} without a tear — at most ${span(params, 6, 0.25)}`);
    }
    const vind = asList(project.outline?.vindications);
    if (!waived.has('public-vindication') && runsAtLeast(params, 20)) {
      const lo = Math.ceil(0.25 * N), hi = Math.floor(0.7 * N);
      if (!vind.some((v) => Number(v.ep) >= lo && Number(v.ep) <= hi && asList(v.witnesses).length >= 3)) out.push(`家庭伦理: no public vindication with three or more family witnesses between E${pad2(lo)} and E${pad2(hi)} (outline.vindications) — the wronged one is vindicated at the 寿宴, before everyone`);
      const climax = (project.outline?.structure || []).find((x) => x.phase === 'climax');
      if (climax && !vind.some((v) => Number(v.ep) >= Number(climax.episodes[0]))) out.push('家庭伦理: no second, larger vindication in the climax');
    }
    const secrets = asList(project.outline?.secrets);
    if (!waived.has('secret-hygiene')) {
      for (const [i, sc] of secrets.entries()) {
        if (!(Number(sc.plantEp) < Number(sc.revealEp))) out.push(`secrets[${i}]: plantEp must come before revealEp`);
        const hints = asList(sc.hintEps).map(Number).filter((e) => e > Number(sc.plantEp) && e < Number(sc.revealEp));
        if (hints.length < 2) out.push(`secrets[${i}] (${sc.content || sc.id}): ${hints.length} hint(s) between plant and reveal — at least two`);
      }
      const main = secrets[0];
      if (main && !(Number(main.audienceKnowsEp) <= span(params, 5, 0.2))) out.push(`家庭伦理: the audience learns the main secret by E${pad2(span(params, 5, 0.2))} (secrets[0].audienceKnowsEp) — 信息差 drives the family drama`);
      if (main && runsAtLeast(params, 20) && !(Number(main.revealEp) >= Math.ceil(0.5 * N) && Number(main.revealEp) <= Math.floor(0.85 * N))) out.push(`家庭伦理: the main secret is revealed in E${pad2(main.revealEp)} — between E${pad2(Math.ceil(0.5 * N))} and E${pad2(Math.floor(0.85 * N))}, with room for the fallout`);
    }
    if (!waived.has('earned-reconciliation')) {
      for (const [i, r] of asList(project.outline?.reconciliations).entries()) {
        if (r.endState !== '和解') continue;
        if (!(Number(r.woundEp) < Number(r.triggerEp) && Number(r.triggerEp) <= Number(r.turnEp))) out.push(`reconciliations[${i}]: woundEp < triggerEp (the evidence of sacrifice) ≤ turnEp`);
        if (runsAtLeast(params, 20) && Number(r.turnEp) - Number(r.woundEp) < span(params, 10, 0.3)) out.push(`reconciliations[${i}]: reconciled ${Number(r.turnEp) - Number(r.woundEp)} units after the wound — at least ${span(params, 10, 0.3)}`);
        if (vind.some((v) => Number(v.ep) === Number(r.turnEp) && r.pair && asList(r.pair).includes(v.char)) && !(Number(r.triggerEp) < Number(r.turnEp))) out.push(`reconciliations[${i}]: they reconcile the moment her status is revealed — repentance is earned by her sacrifice, not her wealth (富贵门前皆孝子)`);
      }
    }
    if (!waived.has('child-compliance')) {
      for (const c of fam.filter((x) => x.family.minor)) {
        for (const e of eps.filter((x) => ['智商碾压', '复仇', '打脸'].includes(x.satisfaction?.type))) {
          if (c.name && String(e.satisfaction?.action || '').includes(c.name)) out.push(`E${pad2(e.ep)}: the child ${c.name} lands the ${e.satisfaction.type} — children are truth-tellers and bridges, never schemers (NRTA 2026 儿童类微短剧 notice)`);
        }
      }
    }
    return out;
  }),
  gate('story-palace', 'outline', '宫斗/权谋: schemes planted well before they are sprung, counters built from earlier plants, the throne never a rescue button, antagonists who win, a rank ladder that climbs with a low point, betrayals foreshadowed, the heroine keeping moral capital', ({ project, params }) => {
    if (!storyOf(params).includes('palace')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    const chars = project.characters || [];
    const leads = new Set(chars.filter((c) => c.tier === 'lead').map((c) => c.id));
    const schemes = asList(project.outline?.schemes);
    if (!schemes.length) out.push('宫斗: outline.schemes is empty — every scheme { id, schemer, target, stakes, setupEp, revealEp, outcome, counteredBy? }');
    for (const [i, sc] of schemes.entries()) {
      if (!SCHEME_STAKES.includes(sc.stakes)) out.push(`schemes[${i}]: stakes must be one of ${SCHEME_STAKES.join(' / ')}`);
      if (!SCHEME_OUTCOMES.includes(sc.outcome)) out.push(`schemes[${i}]: outcome must be one of ${SCHEME_OUTCOMES.join(' / ')}`);
    }
    if (!waived.has('scheme-setup')) {
      const need = { minor: span(params, 2, 0.05), major: span(params, 5, 0.15), master: Math.min(span(params, 20, 0.5), Math.max(2, Math.floor(0.25 * N))) };
      for (const sc of schemes) if (Number(sc.revealEp) - Number(sc.setupEp) < (need[sc.stakes] || 2)) out.push(`scheme ${sc.id}: set up ${Number(sc.revealEp) - Number(sc.setupEp)} episode(s) before it is sprung — a ${sc.stakes} scheme needs ${need[sc.stakes] || 2}`);
      if (runsAtLeast(params, 20) && !schemes.some((sc) => sc.stakes === 'master' && Number(sc.setupEp) <= N / 2)) out.push('宫斗: no master scheme planted in the first half — the long plant is the genre (梅长苏\'s twelve-year setup, the 滴血验亲 counter-trap)');
    }
    const countered = schemes.filter((sc) => sc.outcome !== 'success');
    if (!waived.has('no-teleported-evidence')) for (const sc of countered) {
      if (!isObject(sc.counteredBy) || !(Number(sc.counteredBy.plantEp) < Number(sc.revealEp))) out.push(`scheme ${sc.id}: countered by something not planted before the reveal (counteredBy.plantEp) — no evidence out of nowhere`);
      if (!String(sc.flaw || '').trim()) out.push(`scheme ${sc.id}: countered with no flaw recorded — every loss has a cause (rushed, no proof, overreach)`);
    }
    if (!waived.has('authority-not-rescue')) {
      for (const ph of project.outline?.structure || []) {
        const n = countered.filter((sc) => sc.counteredBy?.type === 'authority' && Number(sc.revealEp) >= ph.episodes[0] && Number(sc.revealEp) <= ph.episodes[1]).length;
        if (n > 1) out.push(`宫斗: ${n} schemes in the ${ph.phase} phase are countered by the emperor alone — the arbiter has an agenda, never a rescue button`);
      }
    }
    if (!waived.has('competent-antagonist') && runsAtLeast(params, 20) && !schemes.some((sc) => !leads.has(sc.schemer) && leads.has(sc.target) && sc.outcome === 'success' && Number(sc.revealEp) <= N / 2)) out.push('宫斗: no antagonist scheme succeeds against the heroine before the midpoint — a strong enough villain saves a story');
    if (!waived.has('rank-climb')) {
      const events = asList(project.outline?.rankEvents).filter((r) => leads.has(r.char)).sort((a, b) => Number(a.ep) - Number(b.ep));
      const levels = asList(project.outline?.rankLadder?.levels);
      const idx = (x) => levels.indexOf(x);
      if (levels.length < 3) out.push('宫斗: outline.rankLadder.levels lists the ranks low → high (at least three)');
      const ups = events.filter((r, i) => i === 0 || idx(r.to) > idx(events[i - 1].to));
      const firstBy = Math.min(span(params, 12, 0.2), N);
      if (!events.length || Number(events[0].ep) > firstBy) out.push(`宫斗: the heroine's first rank event lands after E${pad2(firstBy)} — the ladder is the progress bar`);
      if (runsAtLeast(params, 15) && ups.length < Math.ceil(N / span(params, 15, 0.3))) out.push(`宫斗: ${ups.length} rank rises — at least ${Math.ceil(N / span(params, 15, 0.3))}`);
      for (let i = 1; i < events.length; i++) if (Number(events[i].ep) - Number(events[i - 1].ep) > span(params, 15, 0.3)) { out.push(`宫斗: no rank event between E${pad2(events[i - 1].ep)} and E${pad2(events[i].ep)} — at most ${span(params, 15, 0.3)} units`); break; }
      if (runsAtLeast(params, 20) && !events.some((r, i) => i > 0 && idx(r.to) < idx(events[i - 1].to) && Number(r.ep) >= Math.ceil(0.3 * N) && Number(r.ep) <= Math.floor(0.6 * N))) out.push(`宫斗: no low point (a demotion, 冷宫, 禁足) between E${pad2(Math.ceil(0.3 * N))} and E${pad2(Math.floor(0.6 * N))}`);
      if (runsAtLeast(params, 10) && levels.length && !events.some((r) => r.to === levels[levels.length - 1] && Number(r.ep) >= Math.ceil(0.9 * N))) out.push(`宫斗: the heroine reaches the top rung (${levels[levels.length - 1]}) in the last 10 % — the seizure of power`);
    }
    if (!waived.has('faction-realignment')) {
      const factions = asList(project.outline?.factions);
      if (runsAtLeast(params, 20) && (factions.length < 2 || factions.length > 4)) out.push(`宫斗: ${factions.length} factions — two to four, or the audience cannot track them`);
      for (const [i, al] of asList(project.outline?.allegiance).entries()) {
        if (!String(al.motive || '').trim() || !(Number(al.foreshadowEp) <= Number(al.ep) - span(params, 5, 0.15))) out.push(`allegiance[${i}]: a switch of sides needs a motive and foreshadowing at least ${span(params, 5, 0.15)} units earlier (foreshadowEp)`);
      }
    }
    if (!waived.has('moral-capital')) {
      for (const sc of schemes.filter((x) => leads.has(x.schemer))) {
        const provoked = schemes.some((o) => o.schemer === sc.target && leads.has(o.target) && Number(o.setupEp) < Number(sc.setupEp));
        if (!provoked && !String(sc.justice || '').trim()) out.push(`scheme ${sc.id}: the heroine schemes against ${sc.target}, who never schemed against her first — keep her moral capital (or record the justice goal in justice)`);
      }
    }
    return out;
  }),
  gate('story-cultivation', 'outline', '玄幻/修仙/系统: the 金手指 on in the first two episodes with rules and costs, steady breakthroughs one realm at a time with a cause and a cost, the foe’s realm known before the fight, the peak held back', ({ project, params }) => {
    if (!storyOf(params).includes('cultivation')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    const o = project.outline || {};
    const realms = asList(o.powerSystem?.realms).map((r) => r.id);
    const at = (id) => realms.indexOf(id);
    if (realms.length < 3) out.push('修仙: outline.powerSystem.realms lists the realms low → high (at least three), each with a visual signature');
    const fingers = asList(o.goldenFinger);
    if (!waived.has('golden-finger')) {
      if (!fingers.length) out.push('修仙: outline.goldenFinger is missing — { type, name, activationEp, rules[], costs[] }');
      if (fingers.length > 2) out.push(`修仙: ${fingers.length} 金手指 — one or two; a sprawl of cheats bores`);
      for (const f of fingers) {
        if (!(Number(f.activationEp) <= span(params, 2, 0.1))) out.push(`修仙: the 金手指 ${f.name || ''} activates in E${pad2(f.activationEp)} — by E${pad2(span(params, 2, 0.1))}`);
        if (!asList(f.rules).length || !asList(f.costs).length) out.push(`修仙: the 金手指 ${f.name || ''} needs rules and costs — limits are more interesting than powers`);
      }
    }
    const start = o.startPower || '废柴';
    if (!START_POWERS.includes(start)) out.push(`outline.startPower must be one of ${START_POWERS.join(' / ')}`);
    const ups = asList(o.upgrades).sort((a, b) => Number(a.ep) - Number(b.ep));
    for (const [i, u] of ups.entries()) if (!realms.includes(u.to)) out.push(`upgrades[${i}]: realm ${u.to} is not in powerSystem.realms`);
    if (start === '废柴') {
      if (!waived.has('upgrade-cadence') && runsAtLeast(params, 12)) {
        const marks = [0, ...ups.map((u) => Number(u.ep)), N];
        const cadence = span(params, 12, 0.3);
        for (let i = 1; i < marks.length; i++) if (marks[i] - marks[i - 1] > cadence) { out.push(`修仙: E${pad2(marks[i - 1] + 1)}–E${pad2(marks[i])} goes more than ${cadence} units without a breakthrough — the level-up is the promise`); break; }
        const golden = (o.structure || []).find((x) => x.phase === 'golden');
        if (golden && !ups.some((u) => Number(u.ep) <= Number(golden.episodes[1]))) out.push('修仙: no breakthrough in the golden episodes — the first loop (humiliation → awakening → gain → 打脸) closes early');
      }
      if (!waived.has('no-level-skip')) {
        const byChar = new Map();
        for (const u of ups) {
          const prev = byChar.get(u.char);
          if (prev !== undefined && at(u.to) - prev > 1) out.push(`upgrades: ${u.char} jumps ${at(u.to) - prev} realms in E${pad2(u.ep)} — one realm at a time`);
          if (prev !== undefined && at(u.to) < prev) out.push(`upgrades: ${u.char} falls back a realm in E${pad2(u.ep)} — only an injury or a seal does that; record it as a cost`);
          byChar.set(u.char, at(u.to));
        }
      }
      if (!waived.has('peak-held') && runsAtLeast(params, 10) && realms.length) {
        const peak = ups.find((u) => u.to === realms[realms.length - 1]);
        if (peak && Number(peak.ep) < Math.ceil(0.85 * N)) out.push(`修仙: the peak realm is reached in E${pad2(peak.ep)} — hold it for the last 15 % (E${pad2(Math.ceil(0.85 * N))} on)`);
      }
    } else if (!waived.has('hidden-master-reveals') && runsAtLeast(params, 10)) {
      const reveals = outlineEpisodes(project).filter((e) => e.satisfaction?.type === '身份揭露').map((e) => e.ep);
      const marks = [0, ...reveals, N];
      const cadence = span(params, 10, 0.25);
      for (let i = 1; i < marks.length; i++) if (marks[i] - marks[i - 1] > cadence) { out.push(`修仙: a ${start} hero goes more than ${cadence} units (E${pad2(marks[i - 1] + 1)}–E${pad2(marks[i])}) without another layer of 身份揭露 — the tension is the hidden identity, not the win`); break; }
    }
    if (!waived.has('cause-and-cost')) for (const u of ups) if (!String(u.cause || '').trim() || !String(u.cost || '').trim()) out.push(`upgrades: the breakthrough in E${pad2(u.ep)} needs a cause and a cost (time, resources, injury, exposure, a debt to the system)`);
    if (!waived.has('foe-known')) for (const [i, f] of asList(o.fights).entries()) {
      if (!(Number(f.foeRevealedEp) <= Number(f.ep))) out.push(`fights[${i}]: the foe's realm is revealed after the fight in E${pad2(f.ep)} — say it first (foeRevealedEp), so 越级 reads`);
      const gap = at(f.foeRealm) - at(f.heroRealm);
      if (gap > 1) out.push(`fights[${i}]: the hero fights ${gap} realms up — at most one`);
      if (gap > 0 && !String(f.edge || '').trim()) out.push(`fights[${i}]: fighting above the realm needs an edge set up earlier (a rule, a pill, a treasure) — edge`);
    }
    return out;
  }),
  gate('story-scifi', 'outline', '科幻: one novum on screen in E1, world rules with limits and costs shown before they decide anything, a countdown that only counts down, loops that learn, foreknowledge paid off fast, a midpoint turn', ({ project, params }) => {
    if (!storyOf(params).includes('scifi')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    const o = project.outline || {};
    const novum = isObject(o.brief?.novum) ? o.brief.novum : null;
    if (!waived.has('novum-first') && (!novum || !String(novum.statement || '').trim() || !(Number(novum.firstEp) <= 1))) out.push('科幻: outline.brief.novum { statement, category, firstEp: 1 } — the one impossible thing is on screen in E01');
    if (!waived.has('one-novum')) {
      const loose = asList(o.secondaryNovums).filter((x) => !String(x.derivesFrom || '').trim());
      if (loose.length > 1) out.push(`科幻: ${loose.length} marvels that do not derive from the novum — Wells' law: one impossible assumption, developed with strict logic`);
    }
    const rules = asList(o.worldRules);
    for (const [i, r] of rules.entries()) if (!NOVUM_RULE_KINDS.includes(r.kind)) out.push(`worldRules[${i}]: kind must be one of ${NOVUM_RULE_KINDS.join(' / ')}`);
    if (!waived.has('rule-costs')) {
      const powers = rules.filter((r) => r.kind === 'power').length;
      const limits = rules.filter((r) => r.kind === 'limit' || r.kind === 'cost').length;
      if (limits < powers) out.push(`科幻: ${powers} power rule(s) and ${limits} limit / cost rule(s) — at least one limit or cost per power (limits are more interesting than powers)`);
    }
    if (!waived.has('show-before-use')) {
      const climax = (o.structure || []).find((x) => x.phase === 'climax');
      for (const r of rules) {
        const decides = asList(r.decidesEps).map(Number);
        if (decides.length && !(Number(r.shownEp) < Math.min(...decides))) out.push(`worldRules ${r.id}: decides E${pad2(Math.min(...decides))} but is shown in E${pad2(r.shownEp)} — show a rule in action before it decides a turn`);
        if (climax && decides.some((d) => d >= Number(climax.episodes[0])) && !(Number(r.shownEp) <= Number(climax.episodes[0]) - span(params, 3, 0.1))) out.push(`worldRules ${r.id}: decides the climax but is shown only in E${pad2(r.shownEp)} — at least ${span(params, 3, 0.1)} unit(s) before the climax`);
        if (r.brokenEp && !(r.kind === 'exception' && Number(r.revealSetupEp) < Number(r.brokenEp))) out.push(`worldRules ${r.id}: broken in E${pad2(r.brokenEp)} — a rule only bends as a set-up exception (kind exception, revealSetupEp earlier)`);
      }
    }
    const cd = isObject(o.countdown) ? o.countdown : null;
    if (!waived.has('countdown') && cd) {
      const log = asList(cd.log).sort((a, b) => Number(a.ep) - Number(b.ep));
      for (let i = 1; i < log.length; i++) if (Number(log[i].value) > Number(log[i - 1].value)) { out.push(`科幻: the countdown goes up in E${pad2(log[i].ep)} — it only counts down`); break; }
      const early = outlineEpisodes(project).filter((e) => ['golden', 'escalation'].includes(phaseOfEp(project, e.ep))).length;
      if (early && log.filter((l) => ['golden', 'escalation'].includes(phaseOfEp(project, Number(l.ep)))).length < 0.6 * early) out.push('科幻: the countdown is on screen in fewer than 60 % of the episodes before the climax — it is the spine and the free cliffhanger');
    } else if (!waived.has('countdown') && novum?.category === '末世') out.push('科幻: a 末世 drama runs on a countdown — outline.countdown { label, zeroEp, log: [{ ep, value }] }');
    if (!waived.has('loops')) {
      const loops = asList(o.loops).sort((a, b) => Number(a.ep) - Number(b.ep));
      for (const l of loops) if (!String(l.newInfo || '').trim()) out.push(`科幻: loop ${l.n ?? ''} in E${pad2(l.ep)} brings nothing new (newInfo) — each iteration adds information, skill or cost`);
      for (let i = 1; i < loops.length; i++) if (loops[i].changed === false && loops[i - 1].changed === false) { out.push(`科幻: two loops in a row (E${pad2(loops[i - 1].ep)}, E${pad2(loops[i].ep)}) where the hero changes nothing`); break; }
    }
    if (!waived.has('foreknowledge')) for (const f of asList(o.foreknowledge)) if (!(Number(f.payoffEp) - Number(f.plantedEp) <= span(params, 10, 0.3) && Number(f.payoffEp) >= Number(f.plantedEp))) out.push(`科幻: foreknowledge "${f.event}" pays off ${Number(f.payoffEp) - Number(f.plantedEp)} units after it is planted — within ${span(params, 10, 0.3)}`);
    if (!waived.has('midpoint-turn') && runsAtLeast(params, 20)) {
      const lo = Math.ceil(0.4 * N), hi = Math.floor(0.6 * N);
      const inBand = (ep) => Number(ep) >= lo && Number(ep) <= hi;
      const turned = rules.some((r) => ['exception', 'trigger'].includes(r.kind) && inBand(r.shownEp)) || (cd && inBand(cd.zeroEp));
      const hooked = outlineEpisodes(project).some((e) => inBand(e.ep) && ['反转', '危机'].includes(e.hookType));
      if (!turned || !hooked) out.push(`科幻: no midpoint turn between E${pad2(lo)} and E${pad2(hi)} — the countdown reaches zero or a rule turns out incomplete (an exception or a trigger), on a 反转 / 危机 hook`);
    }
    return out;
  }),
  gate('story-horror', 'outline', '恐怖/灵异: a scare nearly every episode, false alarms rationed, the threat felt in E1 and shown late, rules shown before they kill, the rule-horror anatomy, and on the mainland a rational explanation planted with clues', ({ project, params }) => {
    if (!storyOf(params).includes('horror')) return [];
    const out = [];
    const waived = storyWaived(project);
    const N = Number(params.episodes) || 0;
    const eps = outlineEpisodes(project);
    const h = isObject(project.outline?.horror) ? project.outline.horror : {};
    const threat = isObject(h.threat) ? h.threat : {};
    const real = (e) => asList(e.scares).some((x) => ['惊吓', '揭示', '规则惩罚'].includes(x));
    for (const e of eps) for (const x of asList(e.scares)) if (!SCARE_TYPES.includes(x)) out.push(`E${pad2(e.ep)}: scare "${x}" is not one of ${SCARE_TYPES.join(' / ')}`);
    if (!waived.has('scare-cadence') && eps.length && eps.filter(real).length < 0.8 * eps.length) out.push(`恐怖: ${eps.filter(real).length} of ${eps.length} episodes have a real scare (惊吓 / 揭示 / 规则惩罚 in episodes[].scares) — at least 80 %`);
    if (!waived.has('false-alarms')) {
      eps.forEach((e, i) => {
        if (!asList(e.scares).includes('假警报')) return;
        if (!real(e)) out.push(`E${pad2(e.ep)}: a false alarm with no real scare after it — the cat scare exists to set up the real one`);
        if (i > 0 && asList(eps[i - 1].scares).includes('假警报')) out.push(`E${pad2(e.ep)}: false alarms two episodes running`);
      });
    }
    if (!waived.has('early-threat') && Number(threat.firstSignEp) !== 1) out.push('恐怖: the first sign of the threat is in E01 (outline.horror.threat.firstSignEp) — within the first seconds');
    // A horde breaks out early (the outbreak is the premise); the dread is who is bitten next, not what it looks like.
    if (!waived.has('hide-the-monster') && runsAtLeast(params, 10) && threat.kind !== 'horde') {
      if (!(Number(threat.revealEp) >= Math.ceil(0.5 * N))) out.push(`恐怖: the threat is fully shown in E${pad2(threat.revealEp)} — hold it past the half (E${pad2(Math.ceil(0.5 * N))}); the unseen is scarier`);
      if (asList(threat.glimpseEps).filter((e) => Number(e) < Number(threat.revealEp)).length < 2) out.push('恐怖: fewer than two glimpses before the reveal (threat.glimpseEps)');
    }
    const rules = asList(project.outline?.horrorRules);
    if (!waived.has('fair-rules')) for (const r of rules) if (r.brokenEp && !(Number(r.shownEp) < Number(r.brokenEp))) out.push(`恐怖: rule "${r.text}" kills in E${pad2(r.brokenEp)} before the audience has seen it — every rule is shown before anyone is punished by it`);
    if (!waived.has('rule-horror') && h.subgenre === '规则怪谈') {
      if (rules.length < 5) out.push(`规则怪谈: ${rules.length} rules — at least five`);
      if (!rules.some((r) => Number(r.shownEp) <= span(params, 2, 0.1))) out.push(`规则怪谈: the first rule is shown by E${pad2(span(params, 2, 0.1))} — the rulebook is the setting`);
      if (!rules.some((r) => r.isTrue === false && (N < 10 || Number(r.shownEp) <= Math.floor(0.6 * N)))) out.push('规则怪谈: no false or contradicting rule (isTrue: false) by the midpoint — telling true rules from contaminated ones is the game');
    }
    if (!waived.has('mainland-explanation') && params.market === 'mainland') {
      const ex = isObject(threat.explanation) ? threat.explanation : {};
      if (!RATIONAL_EXPLANATIONS.includes(ex.type)) out.push(`恐怖 (mainland): the threat is explained by ${RATIONAL_EXPLANATIONS.join(' / ')} (threat.explanation.type) — ghosts confirmed real, fortune-telling that comes true and 封建迷信 are red lines; set params.market overseas for a supernatural drama`);
      else {
        if (runsAtLeast(params, 10) && !(Number(ex.revealEp) >= Math.ceil(0.8 * N))) out.push(`恐怖 (mainland): the explanation lands in E${pad2(ex.revealEp)} — keep the dread until the climax (E${pad2(Math.ceil(0.8 * N))} on)`);
        if (asList(ex.clueEps).filter((e) => Number(e) <= Number(ex.revealEp) - 2).length < 2) out.push('恐怖 (mainland): the rational explanation needs at least two clues planted two or more episodes before it (explanation.clueEps) — an unplanted "it was a dream" cheats');
      }
    }
    return out;
  }),
  gate('story-advice', 'outline', 'genre craft notes: hook variety, identity layers, public sugar, suspects, twist fatigue, exposition, compliance per genre and market (advisory)', ({ project, params }) => {
    const story = storyOf(params);
    if (!story.length) return [];
    const out = [];
    const N = Number(params.episodes) || 0;
    const eps = outlineEpisodes(project);
    if (eps.length >= 6) {
      const counts = new Map();
      for (const e of eps) counts.set(e.hookType, (counts.get(e.hookType) || 0) + 1);
      for (const [t, n] of counts) if (n / eps.length > 0.4) out.push(`hookType ${t} ends ${Math.round((n / eps.length) * 100)} % of episodes — vary the cliffs (≤ 40 %)`);
      let streak = 1;
      for (let i = 1; i < eps.length; i++) { streak = eps[i].hookType === eps[i - 1].hookType ? streak + 1 : 1; if (streak > 3) { out.push(`E${pad2(eps[i].ep)}: the same hookType four episodes running`); break; } }
    }
    const text = (e) => `${e.synopsis || ''} ${e.satisfaction?.action || ''} ${e.hook || ''}`;
    if (story.includes('revenge')) {
      if (/隐藏身份|隐藏|身份|战神|戰神|赘婿|贅婿|真千金|大佬/.test(`${project.outline?.brief?.logline || ''} ${project.outline?.brief?.satisfactionEngine || ''}`) && N >= 20 && eps.filter((e) => e.satisfaction?.type === '身份揭露').length < 3) out.push('复仇: a hidden-identity premise reveals in layers — plan at least three 身份揭露 episodes, the full one in the climax');
      const bad = eps.filter((e) => /私刑|以暴制暴|灭门|滅門|虐杀|虐殺/.test(text(e)));
      if (bad.length) out.push(`复仇: ${bad.map((e) => `E${pad2(e.ep)}`).join(', ')} read as extra-legal violence (私刑 / 以暴制暴) — regulators target it; land the payback through exposure, law or wits`);
    }
    if (story.includes('sweet')) {
      const rom = asList(project.outline?.romance);
      const climax = (project.outline?.structure || []).find((x) => x.phase === 'climax');
      if (climax && N >= 10 && !rom.some((m) => m.milestone === 'public' && Number(m.ep) >= Number(climax.episodes[0]))) out.push('甜宠: no public milestone in the climax — 被偏爱 escalates from private to public (公开 / 官宣 / 婚礼)');
      const money = eps.filter((e) => e.satisfaction?.type === '强宠' && /黑卡|买下|買下|豪车|豪車|包下|一掷千金|一擲千金/.test(text(e)));
      const pets = eps.filter((e) => e.satisfaction?.type === '强宠');
      if (pets.length >= 5 && money.length / pets.length > 0.2) out.push('甜宠: more than 20 % of the 强宠 payoffs are money — regulators target 炫富; show care, not a card');
    }
    const flag = (re, why) => { const hit = eps.filter((e) => re.test(text(e))); if (hit.length) out.push(`${hit.map((e) => `E${pad2(e.ep)}`).join(', ')}: ${why}`); };
    if (story.includes('palace')) flag(/堕胎|酷刑|房中术|房中術/, 'abortion detail, torture or 房中术 on screen — keep it off screen (NRTA on 宫斗)');
    if (story.includes('cultivation') && params.market === 'mainland') flag(/招魂|鬼上身|养小鬼|養小鬼|冥婚|风水改运|風水改運|符咒治病/, 'reads as 封建迷信 presented as real — keep 修仙 in an invented world; in a modern city never show talismans or feng-shui working');
    if (story.includes('horror') && params.market === 'mainland') flag(/鬼魂|冤魂|算命|灵验|靈驗|报应|報應/, 'a ghost, a fortune or karma presented as real — mainland horror resolves it rationally');
    if (story.includes('angst')) flag(/挖肾|取肾|流血|血腥|强吻|強吻/, 'organ harvesting, blood close-ups or forced kisses — dated and restricted; imply, never show');
    if (story.includes('scifi')) flag(/众所周知|你知道的|原理是/, 'a lecture line in the synopsis — show the rule through a consequence, one rule a scene');
    if (story.includes('mystery')) {
      const suspects = (project.characters || []).filter((c) => ['suspect', 'culprit', 'unreliable-ally'].includes(c.mysteryRole));
      if ((project.outline?.mysteryMode || 'whodunit') === 'whodunit' && N >= 10 && (suspects.length < 3 || suspects.length > 5)) out.push(`悬疑: ${suspects.length} viable suspects — a whodunit plays best with 3–5`);
      if (eps.length >= 6 && eps.filter((e) => e.hookType === '反转').length / eps.length > 0.35) out.push('悬疑: more than 35 % of cliffs are 反转 — twist fatigue; open questions instead');
    }
    return out;
  }, { advisory: true }),
  // ── art ───────────────────────────────────────────────────────────────
  gate('scene-design', 'art', 'scenes: intent, 3–5 anchors, ≥1 lighting state in params.imagePromptLang (in the cinematography preset)', ({ project, params }) => {
    const out = [];
    const kit = imagePromptKit(params);
    // The cinematography presets carry an English framePhrase only, so a Chinese
    // image prompt (imagePromptLang zh) has nothing to match — skip the check there.
    const look = kit.zh ? null : cinematographyOf(params);
    for (const s of project.scenes || []) {
      if (!String(s.summary || '').trim()) out.push(`${s.id}: summary (design intent) is empty`);
      out.push(...assetConditionFailures(s, sceneConditionTexts(s)));
      const anchors = s.anchors || [];
      if (anchors.length < 3 || anchors.length > 5) out.push(`${s.id}: ${anchors.length} anchors, need 3–5`);
      for (const a of anchors) if (!a.name || !a.desc) out.push(`${s.id}: every anchor needs name + desc`);
      const lighting = s.lighting || [];
      if (!lighting.length) out.push(`${s.id}: at least one lighting state is required`);
      for (const l of lighting) {
        if (!l.state || !l.prompt) out.push(`${s.id}: every lighting state needs state + prompt`);
        else if (!kit.inLang(l.prompt)) out.push(`${s.id}: lighting "${l.state}" prompt must be ${kit.label}`);
        else if (look && !l.prompt.toLowerCase().includes(look.framePhrase)) out.push(`${s.id}: lighting "${l.state}" prompt must contain "${look.framePhrase}" and name the practical sources that light the space (params.cinematography ${params.cinematography})`);
      }
      const views = asList(s.views);
      for (const v of views) if (!SCENE_VIEWS.includes(v)) out.push(`${s.id}: views may hold ${SCENE_VIEWS.join(' / ')}, not "${v}"`);
      if (new Set(views).size !== views.length) out.push(`${s.id}: views lists a view twice`);
      if (s.variantOf) {
        if (!sceneById(project, s.variantOf)) out.push(`${s.id}: variantOf ${s.variantOf} does not exist`);
        if (!String(s.changes || '').trim()) out.push(`${s.id}: variantOf needs changes (what differs from the parent)`);
      }
    }
    return out;
  }),
  gate('scene-prompts', 'art', 'scene prompts in params.imagePromptLang, empty of people, no names, style-consistent', ({ project, params }) => {
    const out = [];
    const names = forbiddenNames(project);
    const kit = imagePromptKit(params);
    for (const s of project.scenes || []) {
      const img = s.image || {};
      for (const key of ['prompt', 'negativePrompt', 'sheet']) {
        const text = String(img[key] || '');
        if (!text.trim()) { out.push(`${s.id}: image.${key} is empty`); continue; }
        if (!kit.inLang(text)) out.push(`${s.id}: image.${key} must be ${kit.label}`);
        for (const n of names) if (containsName(text, n)) out.push(`${s.id}: image.${key} contains the character name "${n}"`);
      }
      const neg = String(img.negativePrompt || '');
      if (neg && !kit.bansPeople(neg)) out.push(`${s.id}: negativePrompt must ban people — environments are a separate asset layer`);
      if (img.prompt && !kit.saysEmpty(img.prompt)) out.push(`${s.id}: image.prompt must say the scene is empty (${kit.zh ? '空场景，没有人' : 'no people'})`);
      if (img.sheet && !kit.hasRender(img.sheet)) out.push(`${s.id}: image.sheet must contain the ${params.style} render phrase "${kit.renderKey}…"`);
    }
    return out;
  }),
  gate('prop-design', 'art', 'props: scale phrase, 3–5 anchors, ≥1 state, white background, no hands', ({ project, params }) => {
    const out = [];
    const names = forbiddenNames(project);
    const kit = imagePromptKit(params);
    for (const p of project.props || []) {
      if (!PROP_SCALES[p.scale]) out.push(`${p.id}: scale must be one of ${Object.keys(PROP_SCALES).join(' / ')}`);
      if (p.scaleRef != null && !PROP_SCALE_REFS.includes(p.scaleRef)) out.push(`${p.id}: scaleRef must be one of ${PROP_SCALE_REFS.join(' / ')}`);
      if (p.scaleRef === 'object' && !String(p.scaleObject || '').trim()) out.push(`${p.id}: scaleRef object needs scaleObject — a familiar object of known size to stand beside it (a coffee mug, a smartphone, an A4 sheet)`);
      if (!String(p.summary || '').trim()) out.push(`${p.id}: summary (dramatic function) is empty`);
      out.push(...assetConditionFailures(p, propConditionTexts(p)));
      const anchors = p.anchors || [];
      if (anchors.length < 3 || anchors.length > 5) out.push(`${p.id}: ${anchors.length} anchors, need 3–5`);
      const states = p.states || [];
      if (!states.length) out.push(`${p.id}: at least one state is required`);
      for (const st of states) {
        if (!st.state || !st.prompt) out.push(`${p.id}: every state needs state + prompt`);
        else if (!kit.inLang(st.prompt)) out.push(`${p.id}: state "${st.state}" prompt must be ${kit.label}`);
      }
      for (const id of p.relatedScenes || []) if (!sceneById(project, id)) out.push(`${p.id}: relatedScenes references unknown scene ${id}`);
      const img = p.image || {};
      for (const key of ['prompt', 'negativePrompt', 'sheet']) {
        const text = String(img[key] || '');
        if (!text.trim()) { out.push(`${p.id}: image.${key} is empty`); continue; }
        if (!kit.inLang(text)) out.push(`${p.id}: image.${key} must be ${kit.label}`);
        for (const n of names) if (containsName(text, n)) out.push(`${p.id}: image.${key} contains the character name "${n}"`);
      }
      const phrase = kit.scalePhrase(p.scale);
      if (phrase) {
        for (const key of ['prompt', 'sheet']) if (img[key] && !kit.has(img[key], phrase)) out.push(`${p.id}: image.${key} must contain "${phrase}"`);
      }
      const neg = String(img.negativePrompt || '');
      if (neg && !kit.bansHands(neg)) out.push(`${p.id}: negativePrompt must ban hands — a hand holding the prop is the usual contamination`);
      if (neg && !(kit.zh ? kit.bansPeople(neg) : /(people|person|figure|human)/.test(neg.toLowerCase()))) out.push(`${p.id}: negativePrompt must ban people`);
      for (const key of ['prompt', 'sheet']) if (img[key] && !kit.whiteBackground(img[key])) out.push(`${p.id}: image.${key} must specify a pure white background${kit.zh ? '（纯白背景）' : ''}`);
    }
    return out;
  }),
  gate('art-scale-views', 'art', 'small props state their real size and get a scale picture; a scene shot from its other side or from above gets that view', (ctx) => {
    const out = [];
    const { project } = ctx;
    for (const p of project.props || []) {
      if (scaleRefOf(p) === 'none') continue;
      if (scaleRefOf(p) === 'object' && !String(p.scaleObject || '').trim()) out.push(`${p.id}: a ${p.scale} prop is scaled against a familiar object by default — set scaleObject (a coffee mug, a smartphone, an A4 sheet), or scaleRef hand / none`);
      if (!String(p.size || '').trim()) out.push(`${p.id}: a ${p.scale} prop with no size — state its real size ("about 9 cm long, fits in a palm") so the scale picture and the clips paint it that big`);
      if (p.wji?.assets?.sheet && !p.wji?.assets?.scale) out.push(`${p.id}: no scale picture yet — prompt image ${p.id} --asset scale (${scaleRefOf(p) === 'hand' ? 'the prop in one plain hand' : `beside ${p.scaleObject || 'a familiar object'}`}), --from the sheet`);
    }
    // What the storyboard actually shoots: reverse shot pairs and high / top cuts, per scene.
    const need = new Map();
    for (const [, e] of ctx.episodes || []) for (const seg of e.storyboard?.segments || []) {
      const sid = ((e.scenes || [])[Number(seg.sceneIndex) - 1] || {}).sceneId;
      if (!sid) continue;
      const n = need.get(sid) || { reverse: [], high: [] };
      const axis = isObject(seg.axis) ? seg.axis : null;
      if (axis?.screenLeft && axis?.screenRight && (seg.cuts || []).length >= 2) n.reverse.push(seg.id);
      if ((seg.cuts || []).some((c) => c.height === 'high' || c.height === 'top')) n.high.push(seg.id);
      need.set(sid, n);
    }
    for (const s of project.scenes || []) {
      const n = need.get(s.id);
      if (!n) continue;
      const views = asList(s.views);
      if (n.reverse.length && !views.includes('reverse')) out.push(`${s.id}: ${n.reverse.slice(0, 3).join(', ')}${n.reverse.length > 3 ? '…' : ''} cut between two people facing each other — the reverse shots look at the side of the room the sheet never shows; add views: ["reverse"] and give those cuts view: reverse`);
      if (n.high.length && !views.includes('high')) out.push(`${s.id}: ${n.high.slice(0, 3).join(', ')}${n.high.length > 3 ? '…' : ''} shoot from high / top — add views: ["high"] so the floor and furniture seen from above are the designed ones`);
    }
    return out;
  }, { advisory: true }),

  // ── script (per episode) ──────────────────────────────────────────────
  gate('script-shape', 'script', 'episode file shape and upstream references', (ctx) => {
    const { project } = ctx;
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      if (Number(e.ep) !== Number(ep)) out.push(`E${pad2(ep)}: ep field is ${e.ep}`);
      if (!(Number(e.targetSeconds) > 0)) out.push(`E${pad2(ep)}: targetSeconds missing (run seed script)`);
      if (!String(e.hook || '').trim()) out.push(`E${pad2(ep)}: hook is empty — describe the opening image (seed leaves it for you; the outline's hook is the cliff)`);
      if (!String(e.cliff || '').trim()) out.push(`E${pad2(ep)}: cliff is empty`);
      if (!Array.isArray(e.beatsClaimed)) out.push(`E${pad2(ep)}: beatsClaimed must be an array`);
      if (!Array.isArray(e.scenes) || !e.scenes.length) { out.push(`E${pad2(ep)}: scenes is empty`); continue; }
      e.scenes.forEach((sc, i) => {
        const scene = sceneById(project, sc.sceneId);
        const where = `E${pad2(ep)} scene ${i + 1}`;
        if (!scene) out.push(`${where}: unknown scene ${sc.sceneId}`);
        else if (sc.lighting && !(scene.lighting || []).some((l) => l.state === sc.lighting)) out.push(`${where}: lighting "${sc.lighting}" is not a state of ${sc.sceneId} — add it to the scene first`);
        for (const id of sc.characters || []) if (!characterById(project, id)) out.push(`${where}: unknown character ${id}`);
        for (const id of sc.props || []) if (!propById(project, id)) out.push(`${where}: unknown prop ${id}`);
        if (!Array.isArray(sc.flow) || !sc.flow.length) out.push(`${where}: flow is empty`);
      });
    }
    return out;
  }),
  gate('beat-flow', 'script', 'beats: action ⇄ line, one kind each, no quotes in actions, speakers legal, line ≤ N chars, no names in a delivery the video prompt carries', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const names = forbiddenNames(project);
    const promptLang = videoModel(params).promptLang;
    for (const [ep, e] of ctx.episodes) {
      (e.scenes || []).forEach((sc, i) => {
        const where = `E${pad2(ep)} scene ${i + 1}`;
        let actions = 0;
        (sc.flow || []).forEach((b, k) => {
          const isAction = b.action !== undefined;
          const isLine = b.line !== undefined || b.speaker !== undefined;
          if (isAction && isLine) out.push(`${where} beat ${k + 1}: a beat is either an action or a line, not both`);
          if (!isAction && !isLine) out.push(`${where} beat ${k + 1}: empty beat`);
          if (isAction) {
            actions += 1;
            if (!String(b.action).trim()) out.push(`${where} beat ${k + 1}: action is empty`);
            if (QUOTE_RE.test(b.action)) out.push(`${where} beat ${k + 1}: action contains dialogue quotes — make it a line beat`);
          }
          if (isLine) {
            if (!String(b.line || '').trim()) out.push(`${where} beat ${k + 1}: line is empty`);
            if (nonWhitespace(b.line) > params.maxLineChars) out.push(`${where} beat ${k + 1}: line has ${nonWhitespace(b.line)} chars, max ${params.maxLineChars}`);
            if (b.speaker !== 'VO' && !(sc.characters || []).includes(b.speaker)) out.push(`${where} beat ${k + 1}: speaker ${b.speaker} is not in this scene (or VO)`);
            // speechDirection pastes the delivery beside the line in a Chinese (wan) prompt, and an English
            // delivery into any prompt — where a name fails the storyboard's no-names check much later.
            const delivery = String(b.delivery || '');
            if (delivery && beatDelivery(delivery, promptLang)) {
              const nm = names.find((n) => containsName(delivery, n));
              if (nm) out.push(`${where} beat ${k + 1}: delivery names "${nm}" — it goes into the video prompt beside the line; say 她 / 他 / 对方 or describe them`);
            }
          }
        });
        if ((sc.flow || []).length && actions === 0) out.push(`${where}: no action beat — a scene of pure dialogue is a radio play`);
      });
    }
    return out;
  }),
  gate('story-script', 'script', 'genre markers in the script: mystery clues planted on screen in their episode; comedy gags per episode, a setup before every punchline, short punchlines', (ctx) => {
    const { project, params } = ctx;
    const story = storyOf(params);
    if (!story.includes('mystery') && !story.includes('comedy')) return [];
    const out = [];
    const waived = storyWaived(project);
    const runningIds = new Set(asList(project.outline?.runningGags).map((g) => g.id));
    const firstRun = new Map(asList(project.outline?.runningGags).map((g) => [g.id, Math.min(...asList(g.eps).map(Number))]));
    for (const [ep, e] of ctx.episodes) {
      const beats = scriptBeats(e);
      if (story.includes('mystery') && !waived.has('clue-on-screen')) {
        for (const c of asList(project.outline?.clues).filter((x) => Number(x.plantEp) === Number(ep))) {
          if (!beats.some(({ b }) => asList(b.clue).includes(c.id))) out.push(`E${pad2(ep)}: clue ${c.id} (${c.what}) is planted in this episode but no beat shows it — mark the beat that puts it on screen clue: "${c.id}"`);
        }
      }
      if (story.includes('comedy')) {
        for (const { b, si, bi } of beats) if (b.gag !== undefined && !GAG_KINDS.includes(b.gag)) out.push(`E${pad2(ep)} scene ${si} beat ${bi}: gag must be one of ${GAG_KINDS.join(' / ')}`);
        const punches = beats.filter(({ b }) => b.gag === 'punchline');
        const style = params.comedy;
        const dense = ['slapstick', 'deadpan'].includes(style);
        // Short: 2–3 an episode; longer units by the minute (≈ 0.8 / 0.5 a minute), never fewer than that.
        const need = (params.format || 'short') === 'short'
          ? Math.min(dense ? 3 : 2, Number(params.minutesPerEpisode) < 1.5 ? 2 : 3)
          : Math.max(dense ? 3 : 2, Math.round(Number(params.minutesPerEpisode || 5) * (dense ? 0.8 : 0.5)));
        if (!waived.has('gag-density') && punches.length < need) out.push(`E${pad2(ep)}: ${punches.length} punchline beat(s) — a comedy episode lands at least ${need} (mark them gag: punchline)`);
        punches.forEach(({ b, si, bi }) => {
          const where = `E${pad2(ep)} scene ${si} beat ${bi}`;
          const at = beats.findIndex((x) => x.b === b);
          const setupBefore = beats.slice(0, at).some(({ b: x }) => x.gag === 'setup');
          const callback = b.runningGag && runningIds.has(b.runningGag) && firstRun.get(b.runningGag) < Number(ep);
          if (b.runningGag && !runningIds.has(b.runningGag)) out.push(`${where}: runningGag ${b.runningGag} is not in outline.runningGags`);
          if (!waived.has('gag-setup') && !setupBefore && !callback) out.push(`${where}: a punchline with no setup before it in the episode and no running gag it calls back — plant it (gag: setup) or point at the running gag`);
          if (!waived.has('punchline-brevity') && b.line) {
            const n = CJK_RE.test(b.line) ? nonWhitespace(b.line) : String(b.line).split(/\s+/).filter(Boolean).length;
            const max = CJK_RE.test(b.line) ? 20 : 12;
            if (n > max) out.push(`${where}: the punchline line runs ${n} ${CJK_RE.test(b.line) ? 'characters' : 'words'} — at most ${max}; the funny word goes last and nothing explains it after`);
          }
        });
      }
    }
    return out;
  }),
  gate('duration', 'script', 'episode duration within target ± tolerance', (ctx) => {
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      const est = episodeSeconds(e, ctx.params);
      const target = Number(e.targetSeconds) || 0;
      if (!target) continue;
      const lo = target * (1 - ctx.params.tolerance), hi = target * (1 + ctx.params.tolerance);
      if (est < lo || est > hi) out.push(`E${pad2(ep)}: estimated ${round2(est)} s, target ${target} s (allowed ${round2(lo)}–${round2(hi)})`);
    }
    return out;
  }),
  gate('hook-cliff', 'script', 'hook lands within the first N beats; last beat is the cliff', (ctx) => {
    const { params } = ctx;
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      const hb = e.hookBeat;
      if (!Array.isArray(hb) || hb.length !== 2) { out.push(`E${pad2(ep)}: hookBeat must be [sceneIndex, beatIndex]`); continue; }
      const [si, bi] = hb.map(Number);
      const scene = (e.scenes || [])[si - 1];
      if (!scene || !(scene.flow || [])[bi - 1]) { out.push(`E${pad2(ep)}: hookBeat [${si}, ${bi}] does not point at a beat`); continue; }
      let offset = 0;
      for (let i = 0; i < si - 1; i++) offset += ((e.scenes[i] || {}).flow || []).length;
      const position = offset + bi;
      if ((formatOf(params).hookEveryUnit || Number(ep) === 1) && position > params.hookWindow) out.push(`E${pad2(ep)}: hook lands at beat ${position}, must be within the first ${params.hookWindow} (cold open)`);
    }
    return out;
  }),
  gate('beats-claimed', 'script', 'claimed beats are exactly the outline beats of this episode', (ctx) => {
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      const expected = beatsOfEpisode(ctx.project, ep).map((b) => b.id).sort();
      const claimed = [...(e.beatsClaimed || [])].sort();
      const missing = expected.filter((id) => !claimed.includes(id));
      const extra = claimed.filter((id) => !expected.includes(id));
      if (missing.length) out.push(`E${pad2(ep)}: outline beats not claimed: ${missing.join(', ')}`);
      if (extra.length) out.push(`E${pad2(ep)}: beatsClaimed lists beats that are not in this episode: ${extra.join(', ')}`);
    }
    return out;
  }),

  gate('script-design', 'script', 'episode design carried into the script: function / task / change / hookType match the outline, 爽点 lands on an action', (ctx) => {
    const { project } = ctx;
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      const E = `E${pad2(ep)}`;
      const outlineEp = (project.outline?.episodes || []).find((x) => Number(x.ep) === Number(ep)) || {};
      const fns = asList(e.function).map(String), want = asList(outlineEp.function).map(String);
      if (!fns.length) out.push(`${E}: function is empty (seed script copies it from the outline)`);
      else if (want.length && fns.join('|') !== want.join('|')) out.push(`${E}: function [${fns.join(', ')}] differs from the outline's [${want.join(', ')}] — change the outline first`);
      if (e.hookType && outlineEp.hookType && e.hookType !== outlineEp.hookType) out.push(`${E}: hookType ${e.hookType} differs from the outline's ${outlineEp.hookType}`);
      if (!HOOK_TYPES.includes(e.hookType)) out.push(`${E}: hookType must be one of ${HOOK_TYPES.join(' / ')}`);
      const task = isObject(e.task) ? e.task : {};
      for (const key of ['goal', 'obstacle', 'stake']) if (!String(task[key] || '').trim()) out.push(`${E}: task.${key} is empty`);
      if (!String(e.change || '').trim()) out.push(`${E}: change is empty — what is different when this episode ends?`);
      const sat = e.satisfactionBeat;
      const beat = beatAt(e, sat);
      if (!beat) { out.push(`${E}: satisfactionBeat must point at a beat [sceneIndex, beatIndex] — the 爽点 has to be on screen`); continue; }
      if (beat.line !== undefined) {
        const [si, bi] = sat.map(Number);
        const flow = (e.scenes[si - 1] || {}).flow || [];
        const near = [flow[bi - 2], flow[bi]].some((b) => b && b.action !== undefined);
        if (!near) out.push(`${E}: satisfactionBeat [${si}, ${bi}] is a line with no action beat beside it — a 爽点 is done by a visible action`);
      }
    }
    return out;
  }),
  gate('rhythm', 'script', '节奏 (by format): hook by 15 / 30 / 60 s, a turn every 30 / 60 / 90 s, 爽点 between hook and cliff, lines in a row capped, action alongside dialogue', (ctx) => {
    const { params } = ctx;
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      const E = `E${pad2(ep)}`;
      const offsets = beatOffsets(e, params);
      if (!offsets.length) continue;
      const total = offsets[offsets.length - 1].end;
      const hook = offsets.find((o) => Array.isArray(e.hookBeat) && o.si === Number(e.hookBeat[0]) && o.bi === Number(e.hookBeat[1]));
      if (hook && (formatOf(params).hookEveryUnit || Number(ep) === 1) && hook.start > params.hookSeconds + 1e-9) out.push(`${E}: the hook image lands at ${round2(hook.start)} s, must be on screen by ${params.hookSeconds} s`);
      const points = turnPoints(e, params);
      for (let i = 1; i < points.length; i++) {
        const gap = points[i].at - points[i - 1].at;
        if (gap > params.turnSeconds + 1e-9) out.push(`${E}: ${round2(gap)} s from ${points[i - 1].what} (${round2(points[i - 1].at)} s) to ${points[i].what} (${round2(points[i].at)} s) with no turn — mark a beat that brings new information, an obstacle, a counter or a choice with \`turn: true\` (max ${params.turnSeconds} s)`);
      }
      const sat = offsets.find((o) => Array.isArray(e.satisfactionBeat) && o.si === Number(e.satisfactionBeat[0]) && o.bi === Number(e.satisfactionBeat[1]));
      if (sat) {
        if (hook && sat.start <= hook.start) out.push(`${E}: the 爽点 lands before or on the hook — the hook opens, the 爽点 pays`);
        if (sat.end >= total - 1e-9) out.push(`${E}: the 爽点 is the last beat — the last beat is the cliff`);
      }
      const ta = talkAndAction(e);
      if (ta.longestLineRun > params.maxConsecutiveLines) out.push(`${E}: ${ta.longestLineRun} line beats in a row — insert an action (谈话+行动) at least every ${params.maxConsecutiveLines} lines`);
      if (ta.lines >= 5 && ta.ratio < params.minActionRatio) out.push(`${E}: ${ta.actions} action beats to ${ta.lines} lines (${Math.round(ta.ratio * 100)} %) — dialogue needs visible action alongside it (≥ ${Math.round(params.minActionRatio * 100)} %)`);
    }
    return out;
  }),
  gate('filmable', 'script', '可拍摄: action beats carry no thoughts, memories or inferred states', (ctx) => {
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      (e.scenes || []).forEach((sc, i) => {
        (sc.flow || []).forEach((b, k) => {
          if (b.action === undefined) return;
          const where = `E${pad2(ep)} scene ${i + 1} beat ${k + 1}`;
          const text = String(b.action);
          const hits = NOVELISTIC_WORDS.filter((w) => text.includes(w));
          if (hits.length) out.push(`${where}: "${hits.join('、')}" is novel prose, not a picture — write what the camera sees`);
          const inferred = INFERENCE_WORDS.filter((w) => (CJK_RE.test(w) ? text.includes(w) : new RegExp(`\\b${w}\\b`, 'i').test(text)));
          if (inferred.length) out.push(`${where}: "${inferred.join(' / ')}" infers an inner state — replace it with a visible action`);
          const hands = CJK_RE.test(text) ? HAND_VERBS_ZH.filter((v) => text.includes(v)).length : (text.toLowerCase().match(/[a-z]+/g) || []).filter((w) => HAND_VERBS_EN.includes(w)).length;
          if (hands > 3) out.push(`${where}: ${hands} hand verbs in one beat — a video model performs one or two; split the beat or hand the change to an object`);
        });
      });
    }
    return out;
  }),
  gate('dialogue-register', 'script', '语体: lines match the drama’s register (advisory — a 穿越 character may break it on purpose)', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const names = forbiddenNames(project);
    for (const [ep, e] of ctx.episodes) {
      (e.scenes || []).forEach((sc, i) => {
        let cantonese = 0, total = 0;
        const calls = new Map();
        (sc.flow || []).forEach((b, k) => {
          if (b.line === undefined) return;
          const where = `E${pad2(ep)} scene ${i + 1} beat ${k + 1}`;
          const ch = characterById(project, b.speaker);
          const register = normalizeRegister(ch?.bible?.speech?.register || params.register);
          const line = String(b.line);
          total += 1;
          const marks = CANTONESE_MARKERS.filter((m) => line.includes(m));
          if (marks.length) cantonese += 1;
          if (register && register !== '粤语' && marks.length) out.push(`${where}: "${truncateLine(line)}" has Cantonese ${marks.join('')} in a ${register} drama`);
          if (['古装', '年代'].includes(register)) {
            const modern = MODERN_WORDS.filter((w) => line.includes(w));
            if (modern.length) out.push(`${where}: "${modern.join('、')}" is modern speech in a ${register} line`);
          }
          if (['古装', '年代', '大陆普通话', '台湾国语', '港式普通话'].includes(register)) {
            const slang = NETSLANG.filter((w) => line.toLowerCase().includes(w.toLowerCase()));
            const age = parseAge(ch?.profile?.ageRange);
            if (slang.length && (register === '古装' || register === '年代' || (age != null && age >= 40))) out.push(`${where}: 网络用语 "${slang.join('、')}" on ${ch?.name || b.speaker}${age != null ? ` (${age})` : ''} in ${register}`);
          }
          if (isEnglishRegister(register)) {
            const words = wordCount(line);
            if (words > params.maxLineWords) out.push(`${where}: ${words} words — English screen lines run 7–12, over ${params.maxLineWords} needs a reason`);
            if (/\b(I am|do not|cannot|going to|it is|you are|we are|they are|did not|is not|are not|will not)\b/.test(line)) out.push(`${where}: uncontracted "${line.match(/\b(I am|do not|cannot|going to|it is|you are|we are|they are|did not|is not|are not|will not)\b/)[0]}" — contractions are the default; leave it only for emphasis or threat`);
            for (const nm of names) if (nm !== ch?.name && containsName(line, nm)) calls.set(nm, (calls.get(nm) || 0) + 1);
          }
          const delivery = String(b.delivery || '').trim();
          if (delivery && EMOTION_ONLY.includes(delivery)) out.push(`${where}: delivery "${delivery}" is an emotion, not a playable action — 逼 / 哄 / 避 / 试探 / 压着嗓子`);
        });
        const register = normalizeRegister(params.register);
        if (register === '粤语' && total >= 4 && cantonese * 2 < total) out.push(`E${pad2(ep)} scene ${i + 1}: only ${cantonese} of ${total} lines read as Cantonese — 书面中文硬转 (written Chinese with a few 啦 is not 粤语)`);
        for (const [nm, count] of calls) if (count > params.maxNameCallsPerScene) out.push(`E${pad2(ep)} scene ${i + 1}: "${nm}" is addressed by name ${count} times — in English a name is a heavy word; ${params.maxNameCallsPerScene} per scene`);
      });
    }
    return out;
  }, { advisory: true }),
  gate('dialogue-review', 'script', '对白校对: every line reviewed against its 语体 guide (w-film-dialogue-editor) — diagnosis, a row per line, the revision applied, playable director notes, the guide’s 自检', (ctx) => {
    const { params } = ctx;
    if (params.dialogueReview === 'off') return [];
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      const E = `E${pad2(ep)}`;
      const lines = lineBeats(e);
      if (!lines.length) continue;
      const rv = e.dialogueReview;
      if (!isObject(rv)) { out.push(`${E}: no dialogueReview — run \`seed <project> dialogue --ep ${ep}\`, read the 语体 guide, fill every row, then \`apply <project> dialogue --ep ${ep}\``); continue; }
      if (!DIALOGUE_LEVELS.includes(rv.level)) out.push(`${E}: dialogueReview.level must be ${DIALOGUE_LEVELS.join(' / ')}`);
      for (const [k, label] of Object.entries(DIALOGUE_DIAGNOSIS)) if (!String(rv.diagnosis?.[k] || '').trim()) out.push(`${E}: dialogueReview.diagnosis.${k} (${label}) is empty — diagnose the scene before touching a line`);
      const want = new Set(dialogueRefs(ctx.project, e, { skillDir: null }).speakers.map((x) => DIALOGUE_GUIDES[x.register]?.guide).filter(Boolean));
      const read = new Set(asList(rv.guides).map((g) => basename(String(g))));
      for (const g of want) if (!read.has(g)) out.push(`${E}: dialogueReview.guides is missing ${g} — a speaker in this episode speaks that 语体`);
      const rows = asList(rv.rows);
      const byPos = new Map();
      for (const r of rows) {
        const key = `${r.scene}:${r.beat}`;
        if (byPos.has(key)) out.push(`${E} scene ${r.scene} beat ${r.beat}: reviewed twice`);
        byPos.set(key, r);
      }
      const isLine = new Set(lines.map((l) => `${l.scene}:${l.beat}`));
      for (const r of rows) if (!isLine.has(`${r.scene}:${r.beat}`)) out.push(`${E} scene ${r.scene} beat ${r.beat}: a review row for a beat that is no longer a line — re-seed the review`);
      for (const l of lines) {
        const where = `${E} scene ${l.scene} beat ${l.beat}`;
        const r = byPos.get(`${l.scene}:${l.beat}`);
        if (!r) { out.push(`${where}: "${truncateLine(l.line)}" has no review row — re-seed the review (filled rows are kept)`); continue; }
        if (r.speaker !== l.speaker) out.push(`${where}: the row is for ${r.speaker}, the line is ${l.speaker}'s — re-seed the review`);
        if (String(r.revised ?? '') !== l.line) { out.push(`${where}: the script line differs from the reviewed one ("${truncateLine(String(r.revised ?? ''))}") — \`apply <project> dialogue --ep ${ep}\`, or re-seed after an edit so the new line is reviewed`); continue; }
        if (!String(r.original || '').trim()) out.push(`${where}: original is empty`);
        if (!String(r.issue || '').trim()) out.push(`${where}: issue is empty — name the problem, or 无 when the line stands`);
        if (r.revised !== r.original && !String(r.reason || '').trim()) out.push(`${where}: changed without a reason`);
        const note = String(r.note || '').trim();
        if (!note) out.push(`${where}: no 导演／演员提示 — a playable action (逼 / 哄 / 避 / 试探 / 停半拍…)`);
        else if (EMOTION_ONLY.includes(note) || VAGUE_NOTES.some((w) => note.toLowerCase().includes(w.toLowerCase()))) out.push(`${where}: note "${note}" is a mood, not an action — say what the line does to the other person`);
      }
      const checks = asList(rv.selfCheck);
      if (checks.length < 3) out.push(`${E}: dialogueReview.selfCheck needs the guide's 自检清单 (at least 3 items), each { item, ok, note }`);
      for (const c of checks) if (!c.ok && !String(c.note || '').trim()) out.push(`${E}: 自检 "${truncateLine(String(c.item || ''))}" failed with no note — fix the lines or say why it stands`);
    }
    return out;
  }),

  // ── storyboard (per episode) ──────────────────────────────────────────
  gate('segments', 'storyboard', 'segments: ids sequential, one scene each, cuts claim every beat once in order', (ctx) => {
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      if (!segs.length) { out.push(`E${pad2(ep)}: no segments`); continue; }
      const claims = new Map(); // sceneIndex -> [[from,to]...]
      segs.forEach((seg, i) => {
        const expectId = `E${pad2(ep)}-${pad2(i + 1)}`;
        if (seg.id !== expectId) out.push(`segment ${seg.id || '?'}: expected id ${expectId} (sequential in file order)`);
        const si = Number(seg.sceneIndex);
        const scene = (e.scenes || [])[si - 1];
        if (!scene) { out.push(`${seg.id}: sceneIndex ${seg.sceneIndex} does not exist`); return; }
        if (!Array.isArray(seg.cuts) || !seg.cuts.length) { out.push(`${seg.id}: cuts is empty`); return; }
        for (const c of seg.cuts) {
          if (!Array.isArray(c.beats) || c.beats.length !== 2) { out.push(`${seg.id}: every cut needs beats [from, to]`); continue; }
          if (!claims.has(si)) claims.set(si, []);
          claims.get(si).push([Number(c.beats[0]), Number(c.beats[1])]);
        }
      });
      (e.scenes || []).forEach((sc, i) => {
        const n = (sc.flow || []).length;
        const ranges = claims.get(i + 1) || [];
        let expect = 1;
        for (const [from, to] of ranges) {
          if (from !== expect) { out.push(`E${pad2(ep)} scene ${i + 1}: beat ${expect} is ${from > expect ? 'unclaimed' : 'claimed twice'} (cut claims [${from}, ${to}])`); }
          if (to < from) out.push(`E${pad2(ep)} scene ${i + 1}: cut range [${from}, ${to}] is reversed`);
          expect = Math.max(expect, to + 1);
        }
        if (expect - 1 < n) out.push(`E${pad2(ep)} scene ${i + 1}: beats ${expect}–${n} are unclaimed`);
        if (expect - 1 > n) out.push(`E${pad2(ep)} scene ${i + 1}: claims run past the last beat (${n})`);
      });
    }
    return out;
  }),
  gate('timing', 'storyboard', 'cut 2–5 s (horror holds to 10 s), dialogue fits, segment inside the model\u2019s duration range, reference caps, episode within target ± tolerance', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      let total = 0;
      for (const seg of e.storyboard?.segments || []) {
        const scene = (e.scenes || [])[Number(seg.sceneIndex) - 1];
        let segSeconds = 0;
        (seg.cuts || []).forEach((c, k) => {
          const s = Number(c.seconds);
          const maxCut = maxCutFor(seg, params);
          if (!(s >= params.minCutSeconds && s <= maxCut)) out.push(`${seg.id} cut ${k + 1}: ${c.seconds} s, must be ${params.minCutSeconds}–${maxCut}${maxCut > params.maxCutSeconds ? ' (a horror hold)' : ''}`);
          segSeconds += s || 0;
          if (scene && Array.isArray(c.beats)) {
            const talk = dialogueSeconds(scene, c.beats, params);
            // A line needs a beat to open the mouth before it and lands after it; the lead is charged here.
            const lead = talk ? Number(params.speechLeadSeconds) || 0 : 0;
            if (talk + lead > s + 1e-9) out.push(`${seg.id} cut ${k + 1}: ${round2(talk)} s of dialogue plus a ${lead} s lead-in does not fit in ${s} s`);
          }
        });
        const mode = videoModel(params);
        // The model's duration range is what a segment must fit — this is the rule that decides where the plot is cut.
        if (!(segSeconds >= params.minSegmentSeconds && segSeconds <= params.maxSegmentSeconds)) out.push(`${seg.id}: ${round2(segSeconds)} s total, must be ${params.minSegmentSeconds}–${params.maxSegmentSeconds} s (${mode.model})`);
        if (params.videoDuration === 'fixed' && !Number.isInteger(round2(segSeconds))) out.push(`${seg.id}: ${round2(segSeconds)} s \u2014 ${mode.model} only takes whole seconds; make the cuts sum to an integer`);
        if (params.references === 'keyframes' && (seg.cuts || []).length > mode.maxRefs) out.push(`${seg.id}: ${(seg.cuts || []).length} keyframes, but ${mode.model} takes at most ${mode.maxRefs} references`);
        // Voices are audio references and have their own, much smaller cap.
        const voices = audioReferences(project, e, seg).length;
        if (voices > params.maxAudioRefs) out.push(`${seg.id}: ${voices} people speak, so ${voices} voice references, but ${mode.model} takes at most ${params.maxAudioRefs} — split the segment or drop a speaker from it`);
        const clips = videoReferences(project, e, seg).length;
        if (clips > params.maxVideoRefs) out.push(`${seg.id}: ${clips} clip references, but ${mode.model} takes at most ${params.maxVideoRefs}`);
        // A reference video has its own length limit, and the previous segment is a whole clip.
        if (clips && params.videoReferences === 'previous') {
          const all = e.storyboard?.segments || [];
          const prev = all[all.findIndex((x) => x.id === seg.id) - 1];
          const prevSeconds = (prev?.cuts || []).reduce((sum, c) => sum + (Number(c.seconds) || 0), 0);
          if (prevSeconds > mode.maxRefVideoSeconds) out.push(`${seg.id}: ${prev.id} runs ${round2(prevSeconds)} s but ${mode.model} takes reference videos of at most ${mode.maxRefVideoSeconds} s — set params.videoReferences = none, or shorten ${prev.id}`);
        }
        total += segSeconds;
      }
      const target = Number(e.targetSeconds) || 0;
      if (target && (e.storyboard?.segments || []).length) {
        const lo = target * (1 - params.tolerance), hi = target * (1 + params.tolerance);
        if (total < lo || total > hi) out.push(`E${pad2(ep)}: storyboard totals ${round2(total)} s, target ${target} s (allowed ${round2(lo)}–${round2(hi)})`);
      }
    }
    return out;
  }),
  gate('cut-content', 'storyboard', 'cuts: size + camera vocab, on-screen cap, people/props ⊆ scene, style phrase, no names', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const names = forbiddenNames(project);
    const preset = STYLE_PRESETS[params.style] || STYLE_PRESETS.realistic;
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const scene = (e.scenes || [])[Number(seg.sceneIndex) - 1] || {};
        (seg.cuts || []).forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          if (!SIZES[c.size]) out.push(`${where}: size must be one of ${Object.keys(SIZES).join(' / ')}`);
          if (!CAMERAS.includes(c.camera)) out.push(`${where}: camera "${c.camera}" is not in the vocabulary`);
          const chars = c.characters || [];
          for (const id of chars) if (!(scene.characters || []).includes(id)) out.push(`${where}: ${id} is not in this scene`);
          for (const id of c.props || []) if (!(scene.props || []).includes(id)) out.push(`${where}: prop ${id} is not in this scene`);
          if (chars.length > params.maxOnScreen && !String(c.note || '').trim()) out.push(`${where}: ${chars.length} people on screen — add a note on how they are staged`);
          const frame = String(c.frame || '');
          if (!frame.trim()) { out.push(`${where}: frame prompt is empty`); return; }
          if (!isEnglish(frame)) out.push(`${where}: frame prompt must be English`);
          if (SIZES[c.size] && !frame.toLowerCase().includes(SIZES[c.size])) out.push(`${where}: frame prompt must contain "${SIZES[c.size]}"`);
          if (params.references === 'keyframes' && !frame.toLowerCase().includes(preset.framePhrase)) out.push(`${where}: frame prompt must contain "${preset.framePhrase}" (style ${params.style})`);
          for (const n of names) if (containsName(frame, n)) out.push(`${where}: frame prompt contains the name "${n}"`);
        });
      }
    }
    return out;
  }),
  gate('photography', 'storyboard', 'every cut names its lens and stop, its key-light direction and its foreground (or a clean frame); the cinematography preset (named source, preferred light, wide open)', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const kit = params.camera || DEFAULT_PARAMS.camera;
    const look = cinematographyOf(params);
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const cuts = seg.cuts || [];
        let withPeople = 0, shaped = 0, withBokeh = 0, wides = 0;
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const frame = String(c.frame || '');
          // Lens and stop: the shot's own focal, or the one its size implies, plus the package's body.
          const focal = focalOf(c);
          if (!focal) out.push(`${where}: no focal length — set cut.focal, or a size that implies one`);
          const stop = String(c.aperture || kit.aperture || '').trim();
          if (!stop) out.push(`${where}: no aperture — set cut.aperture or params.camera.aperture`);
          if (frame.trim()) {
            for (const token of [kit.body, focal, stop].filter(Boolean)) {
              if (!frame.includes(token)) out.push(`${where}: frame prompt must name "${token}" — paste the whole phrase: ${cameraPhrase(c, params)}`);
            }
          }
          // Key light, named relative to the camera, and what it does over the cut.
          const dir = c.light?.direction;
          if (!dir) out.push(`${where}: light.direction is required — one of ${Object.keys(LIGHT_DIRECTIONS).join(' / ')} (relative to the camera, not the room)`);
          else if (!LIGHT_DIRECTIONS[dir]) out.push(`${where}: light.direction "${dir}" is not in the vocabulary (${Object.keys(LIGHT_DIRECTIONS).join(' / ')})`);
          if (!String(c.light?.note || '').trim()) out.push(`${where}: light.note is required — say what the light does over the cut (what it rims, what fills the shadow side, how it changes as the camera or subject moves)`);
          if (frame.trim() && dir && LIGHT_DIRECTIONS[dir] && !frame.includes(LIGHT_DIRECTIONS[dir])) out.push(`${where}: frame prompt must contain "${LIGHT_DIRECTIONS[dir]}"`);
          // Foreground.
          const fg = String(c.foreground || '').trim();
          if (fg) {
            if (frame.trim() && !frame.includes(fg)) out.push(`${where}: frame prompt must name the foreground "${fg}"`);
            if (frame.trim() && !/out of focus|foreground blur|defocus|bokeh|soft foreground/i.test(frame)) out.push(`${where}: the foreground is named but never said to be out of focus`);
          }
          if (c.foreground === undefined) out.push(`${where}: foreground is required — name what sits between the lens and the subject, or "" for a deliberately clean frame`);
          if (!look) return;
          // The cinematography preset: a named source, no banned light on a person, shot wide open.
          if (frame.trim() && !frame.toLowerCase().includes(look.framePhrase)) out.push(`${where}: frame prompt must contain "${look.framePhrase}" (params.cinematography ${params.cinematography})`);
          const source = String(c.light?.source || '').trim();
          if (!source) out.push(`${where}: light.source is required — ${look.sourceHint}`);
          else if (look.anachronisms && look.anachronisms.test(source)) out.push(`${where}: light.source "${source}" ${look.anachronismWhy || 'does not exist in this era'} (params.cinematography ${params.cinematography}) — ${look.sourceHint}`);
          else if (frame.trim() && !frame.includes(source)) out.push(`${where}: frame prompt must name the light source "${source}"`);
          const refused = look.refusedWords && frame.match(look.refusedWords);
          if (refused) out.push(`${where}: frame says "${refused[0]}" — it ${look.refusedWhy} (params.cinematography ${params.cinematography})`);
          if (look.localLight && look.localLight.test(source) && frame.trim() && !look.localLightMust.test(frame)) out.push(`${where}: light.source "${source}" is a supernatural light — keep it small and local: say what it "lights only" (a hand, the edge of a face, a few feet of floor), never the whole set (params.cinematography ${params.cinematography})`);
          const people = (c.characters || []).length > 0;
          if (people) {
            withPeople += 1;
            if (look.preferredLight.includes(dir)) shaped += 1;
            if (look.bannedLight.includes(dir)) out.push(`${where}: light.direction "${dir}" ${look.bannedWhy}: ${look.preferredLight.join(' / ')}`);
          }
          const n = stopNumber(stop);
          if (stop && !(n <= look.maxStop)) out.push(`${where}: aperture ${stop} is too slow — shoot wide open, T${look.maxStop} or faster`);
          if (/bokeh/i.test(frame)) withBokeh += 1;
          if (isWide(c)) {
            wides += 1;
            if (look.widePerSegment && frame.trim() && !/negative space/i.test(frame)) out.push(`${where}: a ${SIZES[c.size]} in ${params.cinematography} is built on negative space — say where it is ("negative space")`);
          }
          // On 9:16 a medium-wide or medium that leaves the space does the stepping back.
          else if (stepsBack(c, params) && /negative space/i.test(frame)) wides += 1;
        });
        if (look && look.bokehShare && cuts.length && withBokeh < look.bokehShare * cuts.length) out.push(`${seg.id}: only ${withBokeh} of ${cuts.length} frames name their bokeh — at least ${Math.round(look.bokehShare * 100)} % must say what melts into bokeh behind or in front of the subject (params.cinematography ${params.cinematography})`);
        if (look && look.widePerSegment && cuts.length && wides < look.widePerSegment) out.push(isVerticalRatio(params.ratio)
          ? `${seg.id}: no cut steps back — ${params.cinematography} needs at least ${look.widePerSegment} per segment: on ${params.ratio} a medium-wide or medium whose frame leaves vast negative space, or a wide / extreme-wide when the story needs the scale`
          : `${seg.id}: no wide or extreme-wide cut — ${params.cinematography} needs at least ${look.widePerSegment} per segment, a 远景 / 大远景 with vast negative space`);
        if (look && withPeople && shaped < look.preferredShare * withPeople) out.push(`${seg.id}: only ${shaped} of ${withPeople} cuts with people are ${look.preferredWhat} (${look.preferredLight.join(' / ')}) — at least ${Math.round(look.preferredShare * 100)} % must (params.cinematography ${params.cinematography}); re-stage the person against the source or move the camera`);
      }
    }
    return out;
  }),
  gate('video-prompt', 'storyboard', 'video prompt matches the storyboard (H3 alignment / Seedance keyframes / Wan legend), dialogue points at its @audioN', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const names = forbiddenNames(project);
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const scene = (e.scenes || [])[Number(seg.sceneIndex) - 1];
        if (!scene || !(seg.cuts || []).length) continue;
        const prompt = String(seg.prompt || '');
        if (!prompt.trim()) { out.push(`${seg.id}: prompt is empty (run \`prompt segment ${seg.id}\` for the skeleton)`); continue; }
        const lines = claimedLines(scene, seg.cuts);
        const family = videoModel(params).family;
        const refs = segmentReferences(project, e, seg);
        const sheetCount = refs.filter((r) => r.kind === 'image').length;
        if (family === 'h3') out.push(...checkH3Prompt(seg, prompt, lines, project, names, params, sheetCount, refs));
        else if (family === 'wan') out.push(...checkWanPrompt(seg, prompt, lines, names, params, project, refs));
        else out.push(...checkSeedancePrompt(seg, prompt, lines, names, params, sheetCount, project, refs));
        const accent = String(params.speechAccent || '').trim();
        if (accent && params.video !== 'wan' && lines.length && !prompt.toLowerCase().includes(accent.toLowerCase())) out.push(`${seg.id}: prompt must name the accent "${accent}" (params.speechAccent) — the model speaks the lines`);
        // `lookPhrase` is English; a Chinese prompt carries `lookPhraseZh` instead, when there is one.
        const look = String(videoModel(params).promptLang === 'zh' ? params.lookPhraseZh || '' : params.lookPhrase || '').trim();
        if (look && !prompt.toLowerCase().includes(look.toLowerCase())) out.push(`${seg.id}: prompt must carry the look phrase "${look}" (params.${videoModel(params).promptLang === 'zh' ? 'lookPhraseZh' : 'lookPhrase'})`);
        const cine = cinematographyOf(params);
        if (cine && sheetsLike(params)) {
          const phrase = videoModel(params).promptLang === 'zh' ? cine.videoPhraseZh : cine.videoPhrase;
          if (!prompt.toLowerCase().includes(phrase.toLowerCase())) out.push(`${seg.id}: prompt must carry the cinematography phrase "${phrase}" (params.cinematography ${params.cinematography})`);
        }
        if (sheetsLike(params) && params.video !== 'wan') {
          const preset = STYLE_PRESETS[params.style] || STYLE_PRESETS.realistic;
          if (!prompt.toLowerCase().includes(preset.videoPhrase)) out.push(`${seg.id}: prompt must contain "${preset.videoPhrase}" (style ${params.style}) — there are no keyframes to carry the style`);
        }
      }
    }
    return out;
  }),

  // ── shot language (per episode) ───────────────────────────────────────
  gate('shot-purpose', 'storyboard', '镜头职责: every cut says what it changes; adjacent cuts differ; a turn / 爽点 is a reveal-class cut or is followed by a reaction; the cliff cut leaves the audience hanging', (ctx) => {
    const out = [];
    for (const [, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      const lastScene = (e.scenes || []).length;
      const lastBeat = ((e.scenes || [])[lastScene - 1]?.flow || []).length;
      for (const seg of segs) {
        const scene = (e.scenes || [])[Number(seg.sceneIndex) - 1];
        const cuts = seg.cuts || [];
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const pk = c.purpose?.kind;
          if (!PURPOSE_KINDS.includes(pk)) out.push(`${where}: purpose.kind must be one of ${PURPOSE_KINDS.join(' / ')}`);
          if (!String(c.purpose?.change || '').trim()) out.push(`${where}: purpose.change is empty — what does the audience know, or who holds power, when this cut ends?`);
          if (k > 0) {
            const p = cuts[k - 1];
            const same = p.size === c.size && p.angle === c.angle && [...(p.characters || [])].sort().join() === [...(c.characters || [])].sort().join();
            if (same) out.push(`${where}: same size, angle and people as cut ${k} — a cut has to change at least one of them, or merge the two`);
          }
          // A turn or the 爽点 lands as a reveal-class cut, or the next cut reads the reaction to it.
          const turnBeats = cutBeats(scene, c).filter(({ bi, beat }) => beat.turn === true || cutClaims(seg, c, e.satisfactionBeat) && Number(e.satisfactionBeat[1]) === bi);
          if (turnBeats.length && !TURN_KINDS.includes(pk)) {
            const next = cuts[k + 1];
            const speakers = turnBeats.map(({ beat }) => beat.speaker).filter(Boolean);
            const reacts = next && next.purpose?.kind === 'reaction' && (next.characters || []).some((id) => !speakers.includes(id));
            if (!reacts) out.push(`${where}: claims a turn / 爽点 (beat ${turnBeats.map((t) => t.bi).join(', ')}) but is "${pk || '?'}" — make it reveal / evidence / decision / consequence, or follow it with a reaction cut on someone who did not speak it`);
          }
          if (Number(seg.sceneIndex) === lastScene && Array.isArray(c.beats) && Number(c.beats[1]) === lastBeat && lastBeat > 0 && !CLIFF_KINDS.includes(pk)) out.push(`${where}: holds the episode's last beat (the cliff) but is "${pk || '?'}" — the cliff cut is ${CLIFF_KINDS.join(' / ')}`);
        });
      }
    }
    return out;
  }),
  gate('boundary-contrast', 'storyboard', '跨场边界: last K cuts of scene N must not match first K of scene N+1 in size+angle+people (params.boundaryContrastCuts, default 2); note "match-cut" to exempt', (ctx) => {
    const out = [];
    const Kraw = Number(ctx.params.boundaryContrastCuts);
    const K = Number.isFinite(Kraw) && Kraw >= 1 ? Math.min(3, Math.floor(Kraw)) : 2;
    const isMatchCut = (c) => /match[\s-]?cut/i.test(String(c?.note || ''));
    const signature = (c) => `${c?.size || ''}|${c?.angle || ''}|${[...(c?.characters || [])].map(String).sort().join(',')}`;
    for (const [, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      const byScene = new Map();
      for (const seg of segs) {
        const si = Number(seg.sceneIndex);
        if (!Number.isFinite(si)) continue;
        if (!byScene.has(si)) byScene.set(si, []);
        byScene.get(si).push(seg);
      }
      const sceneIds = [...byScene.keys()].sort((a, b) => a - b);
      for (let i = 0; i < sceneIds.length - 1; i++) {
        const aSegs = byScene.get(sceneIds[i]);
        const bSegs = byScene.get(sceneIds[i + 1]);
        const lastSeg = aSegs[aSegs.length - 1];
        const firstSeg = bSegs[0];
        const aCuts = lastSeg.cuts || [];
        const bCuts = firstSeg.cuts || [];
        if (!aCuts.length || !bCuts.length) continue;
        const tail = aCuts.slice(-K);
        const head = bCuts.slice(0, K);
        tail.forEach((tc, ti) => {
          head.forEach((hc, hi) => {
            if (isMatchCut(tc) || isMatchCut(hc)) return;
            if (signature(tc) !== signature(hc)) return;
            const aIdx = aCuts.length - tail.length + ti + 1;
            out.push(`${firstSeg.id} cut ${hi + 1}: same size, angle and people as ${lastSeg.id} cut ${aIdx} across the scene ${sceneIds[i]}→${sceneIds[i + 1]} boundary — change at least one, or mark note "match-cut" if intentional`);
          });
        });
      }
    }
    return out;
  }),
  gate('boundary-contrast-episode', 'storyboard', '跨集边界 (advisory): last K cuts of episode E should not match first K of E+1 in size+angle+people', (ctx) => {
    const out = [];
    const Kraw = Number(ctx.params.boundaryContrastCuts);
    const K = Number.isFinite(Kraw) && Kraw >= 1 ? Math.min(3, Math.floor(Kraw)) : 2;
    const isMatchCut = (c) => /match[\s-]?cut/i.test(String(c?.note || ''));
    const signature = (c) => `${c?.size || ''}|${c?.angle || ''}|${[...(c?.characters || [])].map(String).sort().join(',')}`;
    const eps = [...ctx.episodes.entries()].sort((a, b) => Number(a[0]) - Number(b[0]));
    for (let i = 0; i < eps.length - 1; i++) {
      const [epA, eA] = eps[i];
      const [epB, eB] = eps[i + 1];
      const segsA = eA.storyboard?.segments || [];
      const segsB = eB.storyboard?.segments || [];
      if (!segsA.length || !segsB.length) continue;
      const lastSeg = segsA[segsA.length - 1];
      const firstSeg = segsB[0];
      const aCuts = lastSeg.cuts || [];
      const bCuts = firstSeg.cuts || [];
      if (!aCuts.length || !bCuts.length) continue;
      const tail = aCuts.slice(-K);
      const head = bCuts.slice(0, K);
      tail.forEach((tc, ti) => {
        head.forEach((hc, hi) => {
          if (isMatchCut(tc) || isMatchCut(hc)) return;
          if (signature(tc) !== signature(hc)) return;
          const aIdx = aCuts.length - tail.length + ti + 1;
          out.push(`${firstSeg.id} cut ${hi + 1}: same size, angle and people as ${lastSeg.id} cut ${aIdx} across episode E${String(epA).padStart(2, '0')}→E${String(epB).padStart(2, '0')} — change at least one for a fresher open, or mark note "match-cut" if the echo is intentional`);
        });
      });
    }
    return out;
  }, { advisory: true }),
  gate('framing-axis', 'storyboard', '角度 / 机位高度 / 轴线: three separate fields; a two-person segment declares its axis; reverse shots face opposite ways', (ctx) => {
    const out = [];
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const scene = (e.scenes || [])[Number(seg.sceneIndex) - 1] || {};
        const cuts = seg.cuts || [];
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          if (!ANGLES.includes(c.angle)) out.push(`${where}: angle must be one of ${ANGLES.join(' / ')} (horizontal — how much face the audience reads)`);
          if (!HEIGHTS.includes(c.height)) out.push(`${where}: height must be one of ${HEIGHTS.join(' / ')} (eye is a choice, not an unset field)`);
          if (!AXIS_SIDES.includes(c.axisSide)) out.push(`${where}: axisSide must be one of ${AXIS_SIDES.join(' / ')}`);
          if (c.view != null) {
            if (!SCENE_VIEWS.includes(c.view)) out.push(`${where}: view must be one of ${SCENE_VIEWS.join(' / ')}`);
            else if (!asList(sceneById(ctx.project, scene.sceneId)?.views).includes(c.view)) out.push(`${where}: view ${c.view} — add "${c.view}" to ${scene.sceneId}.views so the art stage makes that view`);
          }
          if (c.axisSide === 'cross' && !String(c.note || '').trim()) out.push(`${where}: crossing the axis needs a note — the neutral shot, the in-shot crossing or the re-established geography`);
        });
        const people = segmentCharacters(seg);
        const axis = isObject(seg.axis) ? seg.axis : null;
        if (people.length >= 2) {
          if (!axis) { out.push(`${seg.id}: ${people.length} people appear — declare axis { between: [a, b], workingSide, screenLeft, screenRight }`); continue; }
          const between = asList(axis.between);
          if (between.length !== 2 || between.some((id) => !(scene.characters || []).includes(id))) out.push(`${seg.id}: axis.between must name two characters of this scene`);
          if (!String(axis.workingSide || '').trim()) out.push(`${seg.id}: axis.workingSide is empty — where the camera lives (e.g. "the counter side, camera toward the aisle")`);
          if (!between.includes(axis.screenLeft) || !between.includes(axis.screenRight) || axis.screenLeft === axis.screenRight) out.push(`${seg.id}: axis.screenLeft / screenRight must be the two axis characters, one each`);
          // Reverse shots: a single on A then a single on B must face opposite screen directions.
          for (let k = 1; k < cuts.length; k++) {
            const a = cuts[k - 1], b = cuts[k];
            if ((a.characters || []).length !== 1 || (b.characters || []).length !== 1) continue;
            const ca = a.characters[0], cb = b.characters[0];
            if (ca === cb || !between.includes(ca) || !between.includes(cb)) continue;
            if (a.axisSide === 'cross' || b.axisSide === 'cross') continue;
            // A person who entered on this cut has no start facing; their end facing stands in.
            const facingOf = (cut, idx, id) => boundaryOf(cutStart(seg, idx)).facing?.[id] ?? boundaryOf(cut.end).facing?.[id];
            const fa = facingOf(a, k - 1, ca), fb = facingOf(b, k, cb);
            const lr = ['screen-left', 'screen-right'];
            if (lr.includes(fa) && lr.includes(fb) && fa === fb) out.push(`${seg.id} cuts ${k}–${k + 1}: reverse shots on ${ca} and ${cb} both face ${fa} — two people looking the same way read as looking at a third party; one faces screen-left, the other screen-right`);
          }
        }
      }
    }
    return out;
  }),
  gate('continuity', 'storyboard', '起点 → 终点: boundaries per on-screen person, end feeds the next start, props change hands only on an action, the frame is one frozen instant', (ctx) => {
    const { project } = ctx;
    const out = [];
    for (const [, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      segs.forEach((seg, si) => {
        const scene = (e.scenes || [])[Number(seg.sceneIndex) - 1];
        const cuts = seg.cuts || [];
        const checkBoundary = (b, c, where, label) => {
          const bo = boundaryOf(b);
          for (const id of c.characters || []) {
            for (const f of BOUNDARY_FIELDS) {
              const v = bo[f]?.[id];
              if (f === 'heldProps' ? !Array.isArray(v) : !String(v || '').trim()) out.push(`${where}: ${label}.${f}.${id} is missing — every person on screen has a position, a facing, hands and held props at both ends`);
            }
            if (bo.facing?.[id] && !FACINGS.includes(bo.facing[id])) out.push(`${where}: ${label}.facing.${id} must be one of ${FACINGS.join(' / ')} (screen terms)`);
            for (const pid of asList(bo.heldProps?.[id])) if (!(scene?.props || []).includes(pid)) out.push(`${where}: ${label}.heldProps.${id} names ${pid}, which is not a prop of this scene`);
          }
        };
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          if (k === 0) {
            if (!isObject(c.start)) out.push(`${where}: start boundary is required on a segment's first cut`);
            else checkBoundary(c.start, c, where, 'start');
          } else if (c.start !== undefined) out.push(`${where}: only the first cut of a segment carries a start — later cuts begin where the previous cut ended`);
          if (!isObject(c.end)) { out.push(`${where}: end boundary is required`); return; }
          checkBoundary(c.end, c, where, 'end');
          // A prop changing hands is an action; it cannot happen between two lines.
          const start = cutStart(seg, k);
          for (const id of c.characters || []) {
            if (start.heldProps?.[id] === undefined) continue;   // entered this cut: no prior state to compare
            const a = heldOf(start, id), b = heldOf(c.end, id);
            if (a.join() !== b.join() && !cutBeats(scene, c).some(({ beat }) => beat.action !== undefined)) out.push(`${where}: ${id} holds [${a.join(', ')}] at the start and [${b.join(', ')}] at the end, but the cut claims no action beat — a hand-over is an action`);
          }
          // Keyframe drift: the frame freezes the start; a state that only exists at the end may not be in it.
          const frame = String(c.frame || '');
          const startStates = asList(start.state).map(String);
          for (const st of asList(c.end?.state).map(String)) if (st && !startStates.includes(st) && frame.includes(st)) out.push(`${where}: frame names "${st}", a state that only exists at the end of the cut — the frame is the start instant`);
          // Static test: a frame holds one instant, never a sequence.
          const seq = [...SEQUENCE_WORDS_EN.filter((w) => (w.endsWith(',') ? new RegExp(`\\b${w}`, 'i') : new RegExp(`\\b${w}\\b`, 'i')).test(frame)), ...SEQUENCE_WORDS_ZH.filter((w) => frame.includes(w))];
          if (seq.length) out.push(`${where}: frame contains "${seq.join(' / ')}" — a keyframe is one freezeable instant; ordered action belongs in motion`);
        });
        // Segment k+1 in the same scene starts where segment k ended.
        const prev = segs[si - 1];
        if (prev && Number(prev.sceneIndex) === Number(seg.sceneIndex) && cuts.length && (prev.cuts || []).length) {
          const a = boundaryOf(prev.cuts[prev.cuts.length - 1].end), b = boundaryOf(cuts[0].start);
          for (const id of cuts[0].characters || []) {
            if (!(prev.cuts[prev.cuts.length - 1].characters || []).includes(id)) continue;
            if (String(a.positions?.[id] || '') !== String(b.positions?.[id] || '')) out.push(`${seg.id} cut 1: ${id} starts at "${b.positions?.[id]}" but ${prev.id} left them at "${a.positions?.[id]}" — same scene, the boundary carries over`);
            if (heldOf(a, id).join() !== heldOf(b, id).join()) out.push(`${seg.id} cut 1: ${id} starts holding [${heldOf(b, id).join(', ')}] but ${prev.id} ended with [${heldOf(a, id).join(', ')}]`);
          }
        }
      });
    }
    return out;
  }),
  gate('motion', 'storyboard', '唯一动作: trigger → action → result per cut; the camera says why it moves and where it ends, or what still moves while it holds', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const names = forbiddenNames(project);
    const zh = videoModel(params).promptLang === 'zh';
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        (seg.cuts || []).forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const m = isObject(c.motion) ? c.motion : {};
          for (const key of ['trigger', 'action', 'result']) {
            const v = String(m[key] || '').trim();
            if (!v) out.push(`${where}: motion.${key} is empty (起点 → 唯一动作 → 终点: what cues it, the one visible state chain, where it lands — or "hold")`);
            else if (!zh && !isEnglish(v)) out.push(`${where}: motion.${key} must be English — it goes into the video prompt`);
          }
          const action = String(m.action || '');
          for (const nm of names) if (containsName(action, nm)) out.push(`${where}: motion.action contains the name "${nm}" — use the identity or the reference label`);
          const inferred = INFERENCE_WORDS.filter((w) => (CJK_RE.test(w) ? action.includes(w) : new RegExp(`\\b${w}\\b`, 'i').test(action)));
          if (inferred.length) out.push(`${where}: motion.action infers an inner state ("${inferred.join(' / ')}") — write the visible action`);
          const hands = CJK_RE.test(action) ? HAND_VERBS_ZH.filter((v) => action.includes(v)).length : (action.toLowerCase().match(/[a-z]+/g) || []).filter((w) => HAND_VERBS_EN.includes(w)).length;
          if (hands > 3) out.push(`${where}: motion.action has ${hands} hand verbs — choreography a video model will not perform; hand the change to an object, split the cut, or end on a hold`);
          const cn = isObject(c.cameraNote) ? c.cameraNote : {};
          if (c.camera && c.camera !== 'Static Shot') {
            if (!CAMERA_MOTIVATIONS.includes(cn.motivation)) out.push(`${where}: ${c.camera} needs cameraNote.motivation (${CAMERA_MOTIVATIONS.join(' / ')}) — a move without a reason is decoration`);
            if (!String(cn.endFraming || '').trim()) out.push(`${where}: ${c.camera} needs cameraNote.endFraming — where the move stops`);
          } else if (!String(cn.hold || '').trim()) out.push(`${where}: a Static Shot needs cameraNote.hold — what still moves in the frame while the camera does not (an empty camera line is read as "free to drift")`);
        });
      }
    }
    return out;
  }),
  gate('sound', 'storyboard', '声音时间线: ambience per segment, chained across a scene; sfx pinned to a cut; music declared', (ctx) => {
    const out = [];
    for (const [, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      segs.forEach((seg, i) => {
        const sd = isObject(seg.sound) ? seg.sound : null;
        if (!sd) { out.push(`${seg.id}: sound { ambience, sfx: [{cut, event}], music } is required — a same-pass model fills silence with sound of its own`); return; }
        if (!String(sd.ambience || '').trim()) out.push(`${seg.id}: sound.ambience is empty`);
        asList(sd.sfx).forEach((x, j) => {
          const cut = Number(x?.cut);
          if (!(cut >= 1 && cut <= (seg.cuts || []).length)) out.push(`${seg.id}: sound.sfx[${j}].cut must be a cut number of this segment`);
          if (!String(x?.event || '').trim()) out.push(`${seg.id}: sound.sfx[${j}].event is empty`);
        });
        const mu = sd.music;
        if (isObject(mu)) {
          if (!String(mu.intent || '').trim()) out.push(`${seg.id}: sound.music.intent is empty`);
          asList(mu.cues).forEach((c, j) => {
            if (!MUSIC_CUES.includes(c?.do)) out.push(`${seg.id}: sound.music.cues[${j}].do must be one of ${MUSIC_CUES.join(' / ')}`);
            const at = cueSeconds(c?.at, seg.cuts);
            const total = (seg.cuts || []).reduce((sum, x) => sum + (Number(x.seconds) || 0), 0);
            if (at == null || at < 0 || at > total + 1e-9) out.push(`${seg.id}: sound.music.cues[${j}].at must be a cut number or "12.5s" inside the segment`);
          });
        } else if (!String(mu || '').trim()) out.push(`${seg.id}: sound.music must be "N/A", the music's intent, or { intent, cues: [{ at, do }] }`);
        const prev = segs[i - 1];
        if (prev && Number(prev.sceneIndex) === Number(seg.sceneIndex) && isObject(prev.sound) && String(prev.sound.ambience || '').trim() && String(sd.ambience || '').trim() && prev.sound.ambience !== sd.ambience) out.push(`${seg.id}: ambience differs from ${prev.id} in the same scene — separately generated clips each invent their own room tone; keep the string identical across the scene`);
      });
    }
    return out;
  }),
  gate('visual-plan', 'storyboard', '场次视觉计划 for the key scenes (the 爽点 scene and the cliff scene)', (ctx) => {
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      const key = keyScenes(e);
      const plans = asList(e.storyboard?.visualPlans);
      for (const si of key) {
        const plan = plans.find((pl) => Number(pl?.sceneIndex) === si);
        if (!plan) { out.push(`E${pad2(ep)} scene ${si}: no visual plan — it carries the ${Array.isArray(e.satisfactionBeat) && Number(e.satisfactionBeat[0]) === si ? '爽点' : 'cliff'}; answer 戏剧转向 / 观众立场 / 空间压力 / 视觉推进 / 摄影节奏 / 反应落点 / 声音策略 before cutting it`); continue; }
        for (const key of ['turn', 'alignment', 'pressure', 'progression', 'rhythm', 'landing', 'sound']) {
          const v = String(plan[key] || '').trim();
          if (!v) out.push(`E${pad2(ep)} scene ${si}: visualPlan.${key} is empty`);
          else if (QUOTE_RE.test(v)) out.push(`E${pad2(ep)} scene ${si}: visualPlan.${key} contains dialogue quotes`);
        }
      }
    }
    return out;
  }),
  gate('text-policy', 'storyboard', 'on-screen text: a readable prop’s text is exact in every frame that shows it; symbolic / blank props carry none', (ctx) => {
    const { project } = ctx;
    const out = [];
    const policies = new Map();
    for (const p of project.props || []) {
      if (!isObject(p.textPolicy)) continue;
      const tp = p.textPolicy;
      if (!['readable', 'symbolic', 'blank'].includes(tp.mode)) out.push(`${p.id}: textPolicy.mode must be readable / symbolic / blank`);
      if (tp.mode === 'readable' && !String(tp.text || '').trim()) out.push(`${p.id}: textPolicy.mode readable needs the exact text`);
      policies.set(p.id, tp);
    }
    if (!policies.size) return out;
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const shown = new Set();
        (seg.cuts || []).forEach((c, k) => {
          const frame = String(c.frame || '');
          for (const pid of c.props || []) {
            const tp = policies.get(pid);
            if (!tp) continue;
            shown.add(pid);
            const where = `${seg.id} cut ${k + 1}`;
            if (tp.mode === 'readable') {
              if (!frame.includes(String(tp.text))) out.push(`${where}: shows ${pid}, whose text "${tp.text}" must be in the frame verbatim`);
              if (/\bno text\b/i.test(frame)) out.push(`${where}: says "no text" while showing readable ${pid} — the global no-text overrides the evidence`);
            } else if (QUOTED_LINE_RE.test(frame)) out.push(`${where}: ${pid} is ${tp.mode}, but the frame quotes text on it`);
          }
        });
        for (const pid of shown) {
          const tp = policies.get(pid);
          if (tp.mode === 'readable' && String(seg.prompt || '').trim() && !String(seg.prompt).includes(String(tp.text))) out.push(`${seg.id}: prompt must carry the readable text "${tp.text}" of ${pid}`);
        }
      }
    }
    return out;
  }),
  gate('prompt-hygiene', 'storyboard', 'delivery text: filled, no ids / paths / notes, subtitles off, every on-screen person bound in their own shot, the non-speaker’s lips closed (H3)', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const mode = videoModel(params);
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const prompt = String(seg.prompt || '');
        if (!prompt.trim()) continue;
        const scene = (e.scenes || [])[Number(seg.sceneIndex) - 1];
        if (/…|…/.test(prompt)) out.push(`${seg.id}: prompt still has an unfilled "…" from the skeleton`);
        const ids = uniq([...prompt.matchAll(/\b([CSPB]\d{2,}|E\d{2}-\d{2})\b/g)].map((m) => m[1]));
        if (ids.length) out.push(`${seg.id}: prompt contains ids (${ids.join(', ')}) — the model renders them as text; describe, or use the @image label`);
        if (/\.(png|jpe?g|webp|mp4|mov|wav|mp3)\b/i.test(prompt)) out.push(`${seg.id}: prompt contains a file name — delivery text carries only what is to be filmed`);
        if (/\bTODO\b|\bnote:/i.test(prompt)) out.push(`${seg.id}: prompt contains a workflow note (TODO / note:) — keep it outside the prompt`);
        if (!params.subtitles) {
          const need = NO_SUBTITLES[mode.promptLang === 'zh' ? 'zh' : 'en'];
          if (!prompt.toLowerCase().includes(need.toLowerCase())) out.push(`${seg.id}: prompt must say "${need}" — same-pass models add captions unless told not to (params.subtitles: true to allow)`);
        }
        const texts = shotTexts(prompt, mode.family, params.references);
        const refs = segmentReferences(project, e, seg);
        const sheetOf = sheetsLike(params)
          ? (() => {
              const m = new Map();
              for (const r of refs.filter((x) => x.kind === 'image')) {
                const who = r.faceOf || (r.asset === 'sheet' || r.asset === 'headshot' ? r.entity : null);
                if (who && !m.has(who)) m.set(who, r.label);
              }
              // Prefer explicit headshot / faceOf over later body sheets
              for (const r of refs.filter((x) => x.kind === 'image' && (x.asset === 'headshot' || x.faceOf))) {
                const who = r.faceOf || r.entity;
                m.set(who, r.label);
              }
              return m;
            })()
          : null;
        (seg.cuts || []).forEach((c, k) => {
          const text = texts.get(k + 1);
          if (!text) return;   // the dialect gate reports the missing shot
          const lines = claimedLines(scene, [c]);
          if (mode.family === 'h3' && lines.length && (c.characters || []).length >= 2 && !c.ots && !/does not speak|lips remain completely closed/.test(text)) out.push(`${seg.id} [Shot ${k + 1}]: two people on screen while one speaks — say the other "does not speak; ${LIPS_CLOSED}" or the lip-sync lands on the more visible face (measured 3/3 vs 2/3)`);
          if (sheetOf) for (const id of c.characters || []) {
            const label = sheetOf.get(id);
            if (label && !text.includes(label)) out.push(`${seg.id} shot ${k + 1}: ${characterById(project, id)?.identityEn || id} is on screen but the shot never binds ${label} — a person bound in one shot and unbound in the next becomes two people`);
          }
        });
        if (mode.family === 'h3') for (const m of prompt.matchAll(/<d>\[[^\]]+\]\s*([^<]*)<\/d>/g)) if (/[()（）]/.test(m[1])) out.push(`${seg.id}: <d> holds only the line — "${truncateLine(m[1])}" carries a parenthetical; put the direction outside <d>`);
      }
    }
    return out;
  }),
  gate('ref-binding', 'storyboard', '参考图绑定: every picture says in the legend WHAT it is (and what not to copy from it), everyone and everything on screen is bound by its @imageK inside that shot, and no connected picture goes unused', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    if (!sheetsLike(params)) return out;
    const mode = videoModel(params);
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const prompt = String(seg.prompt || '').trim();
        if (!prompt) continue;
        const refs = segmentReferences(project, e, seg);
        const images = refs.filter((r) => r.kind === 'image');
        if (!images.length) continue;
        if (images.length > mode.maxRefs) out.push(`${seg.id}: ${images.length} picture references, but ${mode.model} takes at most ${mode.maxRefs} — split the segment, or drop a picture that earns nothing`);
        const shotStart = prompt.search(/(?:^|\n)\s*(?:\[Shot\s*1\]|镜头\s*1|Shot\s*1)\b/);
        const head = shotStart < 0 ? prompt : prompt.slice(0, shotStart);
        // 1. one legend line per picture, and it says what the picture IS
        const legendLines = head.split('\n').filter((l) => /^@image\d+\b/.test(l.trim()));
        for (const r of images) {
          const mine = legendLines.filter((l) => l.trim().startsWith(r.label));
          if (!mine.length) out.push(`${seg.id}: ${r.label} (${r.why}) is connected but the legend never gives it a line — the model cannot know the picture exists`);
          else if (mine.length > 1) out.push(`${seg.id}: ${r.label} gets ${mine.length} legend lines — one line per picture, or the model reads them as different things`);
          if (mine.length && /^(@image\d+ is\s*)?a reference image/i.test(mine[0].trim().replace(/^@image\d+ is\s*/, ''))) out.push(`${seg.id}: ${r.label} says only "a reference image" — say whether it is the place, a person, the prop, or a light / moment to copy`);
        }
        // 2. a picture that is not a person must say what NOT to copy from it
        for (const r of images) {
          if (/^C\d/.test(String(r.entity))) continue;
          const span = legendSpanOf(head, r.label);
          if (span && !NEGATIVE_REF.test(span)) out.push(`${seg.id}: ${r.label} (${r.role || 'not a person'}) never says what NOT to take from it — a light or moment reference must say "only its light ratios / not its composition or people", or the model copies its faces`);
        }
        // 3. two people must not read the same in the legend
        const chars = uniq((seg.cuts || []).flatMap((c) => c.characters || [])).filter((id) => id !== 'VO');
        const byEntity = new Map(images.map((r) => [r.entity, r]));
        const seenSpans = new Map();
        for (const id of chars) {
          const r = byEntity.get(id);
          if (!r) { out.push(`${seg.id}: ${characterById(project, id)?.name || id} is on screen, but no picture supplies them`); continue; }
          const span = legendSpanOf(head, r.label).toLowerCase();
          const key = span.replace(/\s+/g, ' ').trim();
          if (key && seenSpans.has(key)) out.push(`${seg.id}: ${r.label} and ${seenSpans.get(key)} read exactly the same in the legend — two people described in the same words are two people the model swaps`);
          else if (key) seenSpans.set(key, r.label);
          const hits = [...identityTokens(characterById(project, id))].filter((t) => span.includes(t)).length;
          if (span && hits < 2) out.push(`${seg.id}: ${r.label} never says WHICH person it is (no age / hair / clothes from the character bible) — "@image2, @image3 are character sheets" is how faces get swapped`);
        }
        // 4. what is in shot is bound inside that shot
        const texts = referenceShotTexts(prompt, mode, params);
        const labels = sheetLabelsOf(images);
        (seg.cuts || []).forEach((c, k) => {
          const text = texts.get(k + 1) || '';
          if (!text) return;
          for (const id of c.props || []) {
            const label = labels.get(id);
            if (label && !text.includes(label)) out.push(`${seg.id} shot ${k + 1}: ${propById(project, id)?.name || id} is in shot but the shot never binds ${label} — the prop is invented on screen`);
          }
        });
        // 5. a picture connected but never used outside the legend earns nothing
        const body = shotStart < 0 ? prompt : prompt.slice(shotStart);
        for (const r of images) {
          if (r.role === 'environment' || r.role === 'lighting' || r.role === 'scale') continue;
          if (!body.includes(r.label)) out.push(`${seg.id}: ${r.label} (${r.why}) is connected but used in no shot — that is a picture the model will not look at`);
        }
      }
    }
    return out;
  }),
  gate('two-person-framing', 'storyboard', 'sheets mode, two-person segments: a single names only its person, every look has a screen direction toward the other, the sides are locked, over-the-shoulder is said', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    if (!sheetsLike(params)) return out;
    const lang = videoModel(params).promptLang === 'zh' ? 'zh' : 'en';
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const people = segmentCharacters(seg);
        if (people.length < 2) continue;
        const cuts = seg.cuts || [];
        const axis = isObject(seg.axis) ? seg.axis : null;
        const labels = characterLabels(segmentReferences(project, e, seg));
        const whoOf = (id) => labels.get(id) || identityOf(characterById(project, id));
        const prompt = String(seg.prompt || '');
        const texts = prompt.trim() ? shotTexts(prompt, videoModel(params).family, params.references) : new Map();
        if (prompt.trim() && axis?.screenLeft && axis?.screenRight && !cuts.some((c) => c.axisSide === 'cross')) {
          const line = sidesLine(axis, whoOf, lang);
          if (!prompt.includes(line)) out.push(`${seg.id}: the prompt must lock the sides — add "${line}"`);
        }
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const chars = c.characters || [];
          const text = texts.get(k + 1);
          if (c.ots) {
            if (!chars.includes(c.ots) || chars.length !== 2) out.push(`${where}: ots must be one of exactly two people on screen — the one whose shoulder is near the lens`);
            else if (text && !text.includes(overShoulderPhrase(whoOf(c.ots), axis?.screenLeft === c.ots ? 'left' : 'right', lang))) out.push(`${where}: the shot must say the over-the-shoulder — paste "${overShoulderPhrase(whoOf(c.ots), axis?.screenLeft === c.ots ? 'left' : 'right', lang)}"`);
          } else if (chars.length === 1 && text) {
            const phrase = onlyInFramePhrase(whoOf(chars[0]), lang);
            if (!text.includes(phrase)) out.push(`${where}: a single must open with "${phrase}"`);
            for (const other of people.filter((id) => id !== chars[0])) {
              const label = labels.get(other);
              const identity = String(characterById(project, other)?.identityEn || '').trim();
              if ((label && new RegExp(`${label}(?!\\d)`).test(text)) || (identity && text.includes(identity))) out.push(`${where}: a single on ${chars[0]} must not describe ${other} — whoever a shot names ends up on screen`);
            }
          }
          for (const id of chars) {
            if (id === c.ots) continue;
            const value = c.eyeline?.[id];
            if (!value) { out.push(`${where}: eyeline.${id} is required — "screen-left|screen-right level|up|down", "away screen-left" or "task"`); continue; }
            if (!eyelineValid(value)) { out.push(`${where}: eyeline.${id} "${value}" is not valid — "screen-left|screen-right level|up|down", "away screen-left" or "task"`); continue; }
            const look = parseEyeline(value);
            if (axis && !look.task && !look.away && c.axisSide !== 'cross' && (id === axis.screenLeft || id === axis.screenRight)) {
              const toward = id === axis.screenLeft ? 'screen-right' : 'screen-left';
              if (look.to !== toward) out.push(`${where}: ${id} stands on ${id === axis.screenLeft ? 'screen left' : 'screen right'}, so looking at the other person is ${toward}, not ${look.to} — or say "away ${look.to}"`);
            }
            if (text && !text.includes(eyelinePhrase(value, whoOf(id), lang))) out.push(`${where}: the shot must state the eyeline — paste "${eyelinePhrase(value, whoOf(id), lang)}"`);
          }
        });
      }
    }
    return out;
  }),
  gate('headcount', 'storyboard', 'a shot of two or more people puts each one on a place in the frame (placement) and the shot text counts them; three or more in a wide carry a staging note', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const family = videoModel(params).family;
    const lang = videoModel(params).promptLang === 'zh' ? 'zh' : 'en';
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const cuts = seg.cuts || [];
        const axis = isObject(seg.axis) ? seg.axis : null;
        const labels = sheetsLike(params) ? characterLabels(segmentReferences(project, e, seg)) : new Map();
        const whoOf = (id) => labels.get(id) || identityOf(characterById(project, id));
        const prompt = String(seg.prompt || '');
        const texts = prompt.trim() ? shotTexts(prompt, family, params.references) : new Map();
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const chars = c.characters || [];
          if (isWide(c) && chars.length >= 3 && !String(c.note || '').trim()) out.push(`${where}: ${chars.length} people in a ${c.size} — small figures are the ones a model drops; stage them (who is where, in depth) in note, or step in to a medium-wide`);
          for (const id of Object.keys(isObject(c.placement) ? c.placement : {})) if (!chars.includes(id)) out.push(`${where}: placement.${id} names someone who is not in characters`);
          if (chars.length < 2 || c.ots) return;
          let complete = true;
          for (const id of chars) {
            const v = c.placement?.[id];
            if (!v) { out.push(`${where}: placement.${id} is required — with ${chars.length} people in frame, say where each one is: "left|center|right" plus "near|far" when not mid-ground`); complete = false; }
            else if (!placementValid(v)) { out.push(`${where}: placement.${id} "${v}" is not valid — "left|center|right", optionally followed by "near" or "far"`); complete = false; }
          }
          if (!complete) return;
          if (axis && c.axisSide !== 'cross') {
            for (const [id, side, other] of [[axis.screenLeft, 'left', 'right'], [axis.screenRight, 'right', 'left']]) {
              if (id && chars.includes(id) && parsePlacement(c.placement[id]).side === other) out.push(`${where}: ${id} holds screen ${side} on this axis, but placement puts them ${other} — fix the placement or mark the cut axisSide "cross"`);
            }
          }
          const text = texts.get(k + 1);
          const phrase = rosterPhrase(c, whoOf, lang, cutInstant(cuts, k));
          if (text && !text.includes(phrase)) out.push(`${where}: the shot must count who is in frame — paste "${phrase}"`);
        });
      }
    }
    return out;
  }),
  gate('video-extend', 'storyboard', 'Seedance 2.5 extend (params.videoExtend on): a segment continuing the previous one in the same scene or sequence is prompted as a forward extension of that clip', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    if (params.videoExtend !== 'on') return out;
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        if (seg.extend !== undefined && typeof seg.extend !== 'boolean') out.push(`${seg.id}: extend must be true or false`);
        const from = extendSource(project, e, seg);
        if (!from) continue;
        const prompt = String(seg.prompt || '');
        if (!prompt.trim()) continue;
        const label = segmentReferences(project, e, seg).find((r) => r.role === 'extend')?.label;
        const { open, close } = extendLines(label);
        if (!prompt.includes(open)) out.push(`${seg.id}: extends ${from.id} — the prompt must carry verbatim "${open}"`);
        if (!prompt.includes(close)) out.push(`${seg.id}: extends ${from.id} — the prompt must carry verbatim "${close}"`);
        if (!prompt.includes(`${label} is the source video to extend forward`)) out.push(`${seg.id}: the legend must say ${label} is the source video to extend forward`);
      }
    }
    return out;
  }),
  gate('storyboard-panels', 'storyboard', 'storyboard mode: one sketch grid per segment, at most 12 panels, and every shot names the panel it is composed from', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    if (params.references !== 'storyboard') return out;
    const lang = videoModel(params).promptLang === 'zh' ? 'zh' : 'en';
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const cuts = seg.cuts || [];
        if (cuts.length > STORYBOARD_MAX_PANELS) out.push(`${seg.id}: ${cuts.length} cuts, but one storyboard grid holds at most ${STORYBOARD_MAX_PANELS} readable panels — split the segment`);
        const prompt = String(seg.prompt || '');
        const label = segmentReferences(project, e, seg).find((r) => r.asset === 'storyboard')?.label;
        if (!prompt.trim() || !label) continue;
        const texts = shotTexts(prompt, videoModel(params).family, params.references);
        cuts.forEach((c, k) => {
          const phrase = storyboardPanelPhrase(k + 1, label, lang);
          const text = texts.get(k + 1);
          if (text && !text.includes(phrase)) out.push(`${seg.id} cut ${k + 1}: the shot must name its storyboard panel — paste "${phrase}"`);
        });
      }
    }
    return out;
  }),
  gate('top-view', 'storyboard', 'top-view plan (params.topView on): every person marked and facing, a camera mark per cut that sees everyone in the cut on the side placement says, cameras on one side of the axis across the scene, positions carried between segments, each shot names its camera', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    if (params.topView !== 'on' || !sheetsLike(params)) return out;
    const lang = videoModel(params).promptLang === 'zh' ? 'zh' : 'en';
    const near = (a, b) => Math.abs(a[0] - b[0]) <= 0.02 && Math.abs(a[1] - b[1]) <= 0.02;
    for (const [, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      segs.forEach((seg, si) => {
        const tv = seg.topView;
        const cuts = seg.cuts || [];
        if (!isObject(tv)) { out.push(`${seg.id}: topView { positions, cameras } is required while params.topView is on — mark everyone on the scene's top-view sheet and a camera for every cut`); return; }
        const positions = isObject(tv.positions) ? tv.positions : {};
        for (const id of topViewPeople(seg)) {
          const pt = positions[id];
          if (!isObject(pt)) { out.push(`${seg.id}: topView.positions.${id} is missing — everyone in the segment's cuts is marked`); continue; }
          if (!isPoint(pt.at)) out.push(`${seg.id}: topView.positions.${id}.at must be [x, y], fractions 0–1 of the top-view sheet (origin top left)`);
          if (!(typeof pt.facing === 'number' && Number.isFinite(pt.facing))) out.push(`${seg.id}: topView.positions.${id}.facing must be degrees (0 = image right, 90 = image down)`);
        }
        const cams = asList(tv.cameras);
        const sides = [];
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const cam = cams.find((x) => Number(x?.cut) === k + 1);
          if (!cam) { out.push(`${where}: no camera in topView.cameras (cut: ${k + 1}, at: [x, y], aim: [x, y] or a person id)`); return; }
          if (!isPoint(cam.at, TOP_VIEW_MARGIN)) { out.push(`${where}: camera at must be [x, y] within ${TOP_VIEW_MARGIN} of the sheet`); return; }
          if (cam.to !== undefined && !isPoint(cam.to, TOP_VIEW_MARGIN)) out.push(`${where}: camera to (where a move ends) must be [x, y]`);
          const seen = topViewSees(tv, cam, focalOf(c));
          if (!seen) { out.push(`${where}: camera aim must be [x, y] or the id of a marked person`); return; }
          for (const id of c.characters || []) {
            if (!seen[id] || id === c.ots) continue;
            if (!seen[id].inFrame) out.push(`${where}: ${id} is outside camera ${k + 1}'s view on the top view (${focalOf(c) || '35mm'}) — move the camera, aim it, or take ${id} out of the cut`);
            const want = isObject(c.placement) && c.placement[id] ? parsePlacement(c.placement[id]).side : null;
            if (want && want !== 'center' && seen[id].side !== 'center' && want !== seen[id].side) out.push(`${where}: placement puts ${id} ${want}, but from camera ${k + 1} they are screen ${seen[id].side} — fix the mark or the placement`);
          }
          const axis = isObject(seg.axis) ? asList(seg.axis.between) : [];
          if (axis.length === 2 && c.axisSide !== 'cross') { const side = topViewAxisSide(tv, axis, cam.at); if (side) sides.push([k + 1, side, axis.join('-')]); }
        });
        // One side of the axis inside the segment …
        if (sides.length && sides.some((x) => x[1] !== sides[0][1])) out.push(`${seg.id}: cameras ${sides.filter((x) => x[1] !== sides[0][1]).map((x) => x[0]).join(', ')} stand on the other side of the ${sides[0][2]} axis from camera ${sides[0][0]} — mark the cut axisSide "cross" with a note, or move the camera`);
        // … and across the scene: the previous segment's cameras and marks carry over.
        const prev = segs[si - 1];
        if (prev && Number(prev.sceneIndex) === Number(seg.sceneIndex) && isObject(prev.topView)) {
          const moved = asList(tv.moved);
          for (const [id, pt] of Object.entries(positions)) {
            const was = prev.topView.positions?.[id]?.at;
            if (isPoint(was) && isPoint(pt?.at) && !near(was, pt.at) && !moved.includes(id)) out.push(`${seg.id}: ${id} is marked at [${pt.at}] but ${prev.id} left them at [${was}] — same scene, the mark carries over (list them in topView.moved when the script moves them)`);
          }
          const axis = isObject(seg.axis) ? asList(seg.axis.between) : [];
          if (axis.length === 2 && sides.length && !cuts.some((c) => c.axisSide === 'cross')) {
            const prevSide = asList(prev.topView.cameras).map((cam) => topViewAxisSide(prev.topView, axis, cam?.at)).find(Boolean);
            if (prevSide && prevSide !== sides[0][1]) out.push(`${seg.id}: its cameras stand on the other side of the ${axis.join('-')} axis from ${prev.id}'s — screen left and right flip between the clips; keep the side or cross on purpose (axisSide "cross" with a note)`);
          }
        }
        // The prompt names each camera mark.
        const prompt = String(seg.prompt || '');
        const label = segmentReferences(project, e, seg).find((r) => r.asset === 'topview' && r.role === 'layout')?.label;
        if (prompt.trim() && label) {
          const texts = shotTexts(prompt, videoModel(params).family, params.references);
          cuts.forEach((c, k) => {
            const phrase = topViewCameraPhrase(k + 1, label, lang);
            const text = texts.get(k + 1);
            if (text && !text.includes(phrase)) out.push(`${seg.id} cut ${k + 1}: the shot must name its camera mark — paste "${phrase}"`);
          });
        }
      });
    }
    return out;
  }),
  gate('idle-motion', 'storyboard', 'sheets mode: in a cut with two or more visible faces, everyone but the one carrying the action has a small motion of their own, written into the shot', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    if (!sheetsLike(params)) return out;
    const lang = videoModel(params).promptLang === 'zh' ? 'zh' : 'en';
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const labels = characterLabels(segmentReferences(project, e, seg));
        const whoOf = (id) => labels.get(id) || identityOf(characterById(project, id));
        const prompt = String(seg.prompt || '');
        const texts = prompt.trim() ? shotTexts(prompt, videoModel(params).family, params.references) : new Map();
        (seg.cuts || []).forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const visible = (c.characters || []).filter((id) => id !== c.ots);
          for (const [id, idle] of Object.entries(isObject(c.idle) ? c.idle : {})) {
            if (!(c.characters || []).includes(id)) out.push(`${where}: idle.${id} — that person is not on screen`);
            const text = String(idle || '').trim();
            if (text.length > IDLE_MAX_CHARS) out.push(`${where}: idle.${id} is ${text.length} chars, max ${IDLE_MAX_CHARS} — one small motion`);
            if (IDLE_TOO_BIG.test(text)) out.push(`${where}: idle.${id} "${text}" is too big for an idle — a line, a moving mouth or a change of place is a cut's action`);
            const phrase = idlePhrase(idle, whoOf(id), lang);
            const shot = texts.get(k + 1);
            if (shot && !shot.includes(phrase)) out.push(`${where}: the shot must carry the idle — paste "${phrase}"`);
          }
          if (visible.length < 2) return;
          const idled = visible.filter((id) => String(c.idle?.[id] || '').trim());
          if (idled.length < visible.length - 1) {
            const missing = visible.filter((id) => !idled.includes(id));
            out.push(`${where}: ${visible.length} people are visible but only ${idled.length} have an idle — give all but the one carrying the action a small motion in cut.idle (${missing.join(', ')}), or "${IDLE_STILL}" when keeping still is the performance`);
          }
          if (/^\s*(only|nothing but)\b|只有|只剩/i.test(String(c.cameraNote?.hold || ''))) out.push(`${where}: cameraNote.hold says only "${c.cameraNote.hold}" moves, but the people in frame move too — drop "only"`);
        });
      }
    }
    return out;
  }),
  gate('audio-track', 'storyboard', 'Seed Audio node per segment: the derived prompt fits the model (≤ 360 s, ≤ 10000 chars, ≤ 6 voices in full mode)', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    if (NO_SEGMENT_TRACK.includes(params.audioTrack)) return out;
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        if (!(seg.cuts || []).length || !isObject(seg.sound)) continue;
        const a = audioPrompt(project, e, seg);
        if (a.seconds > AUDIO_MAX_SECONDS) out.push(`${seg.id}: ${round2(a.seconds)} s, but ${AUDIO_MODEL} generates at most ${AUDIO_MAX_SECONDS} s`);
        if (a.prompt.length > AUDIO_MAX_CHARS) out.push(`${seg.id}: the audio prompt is ${a.prompt.length} chars, max ${AUDIO_MAX_CHARS} — shorten sound.ambience / sfx / music.intent`);
        if (a.mode === 'full' && a.references.length > AUDIO_MAX_REFS) out.push(`${seg.id}: ${a.references.length} speakers, but ${AUDIO_MODEL} takes at most ${AUDIO_MAX_REFS} reference voices — set params.audioTrack = bed or split the segment`);
      }
    }
    return out;
  }),
  gate('storyboard-advice', 'storyboard', 'shot craft advice: foreground share past params.foregroundLevel, 9:16 wides need depth, size jumps, a segment that only tightens, long frames, negative-form motion (advisory)', (ctx) => {
    const { params } = ctx;
    const out = [];
    const vertical = isVerticalRatio(params.ratio);
    for (const [epId, e] of ctx.episodes) {
      // Foreground share: a ceiling, never a quota — below the level is fine, so only "too many" is said.
      const allCuts = (e.storyboard?.segments || []).flatMap((seg) => seg.cuts || []);
      const withFg = allCuts.filter((c) => String(c.foreground || '').trim() || c.ots).length;
      const band = foregroundBand(params.foregroundLevel, allCuts.length);
      if (band && withFg > band.max) out.push(`E${pad2(epId)}: ${withFg} of ${allCuts.length} cuts have a foreground — more than the ~${Math.round(FOREGROUND_LEVELS[params.foregroundLevel].max * 100)} % params.foregroundLevel ${params.foregroundLevel} aims for. Keep the ones the shot gives a reason for and shoot the rest clean`);
      for (const seg of e.storyboard?.segments || []) {
        const cuts = seg.cuts || [];
        let ups = 0, downs = 0;
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          if (vertical && isWide(c) && (c.characters || []).length >= 2 && !String(c.note || '').trim()) out.push(`${where}: ${(c.characters || []).length} people in a ${c.size} on ${params.ratio} are small side by side — the usual way one goes missing; a medium-wide keeps everyone readable, or say in note why the wide is needed`);
          if (vertical && ['wide', 'extreme-wide'].includes(c.size) && !String(c.background || '').trim() && !String(c.note || '').trim()) out.push(`${where}: a ${c.size} on ${params.ratio} has a third of the width — a medium-wide or medium usually makes the room; keep the wide only when the story needs the scale or it opens a new place, and then carry the geography in depth (background) or say why (note)`);
          if (k > 0) {
            const d = sizeIndex(c.size) - sizeIndex(cuts[k - 1].size);
            if (Math.abs(d) > 2 && !String(c.note || '').trim()) out.push(`${where}: jumps ${Math.abs(d)} size steps from cut ${k} — the ladder moves a step or two; a bigger jump needs an attention reason (say it in note)`);
            if (d > 0) ups += 1; else if (d < 0) downs += 1;
          }
          if (String(c.frame || '').length > params.maxFrameChars) out.push(`${where}: frame is ${c.frame.length} chars — past ~${params.maxFrameChars} the rest is padding the model pays for; delete any sentence whose absence changes nothing`);
          const action = String(c.motion?.action || '');
          if (/\b(does not|doesn't|never)\b/i.test(action) || /没有|不去|不[看说动]/.test(action)) out.push(`${where}: motion.action is phrased as what does not happen — a model cannot film an absence; write the action that happens instead (a hold, a hand that stays)`);
        });
        const scene = (e.scenes || [])[Number(seg.sceneIndex) - 1];
        const twoFaceLines = scene ? cuts.filter((c) => (c.characters || []).length >= 2 && !c.ots && claimedLines(scene, [c]).length).length : 0;
        if (twoFaceLines >= 2) out.push(`${seg.id}: ${twoFaceLines} lines are played with both faces in frame — try the pattern in craft-shots.md: a two-shot once, over-the-shoulder for the exchange, a clean single for the punchline`);
        if (cuts.length >= 4 && ups >= 2 && downs === 0) out.push(`${seg.id}: every cut tightens — by mid-segment there is nowhere left to go; step back out once or hold the working size`);
      }
    }
    return out;
  }, { advisory: true }),
  // ── action (fight segments) ─────────────────────────────────────────────
  gate('action', 'storyboard', 'fight segments: open on a wide, one move per cut, a reaction after every impact, no provider-refused gore, blood only when allowed, the style in the prompt (waivable per segment when the user asks)', (ctx) => {
    const { params } = ctx;
    const out = [];
    const style = actionOf(params);
    for (const [, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      const openedScenes = new Set();
      for (const seg of segs) {
        if (!grammarsOf(seg, params).includes('action') || !style) continue;
        const waived = waivedRules(seg);
        const cuts = seg.cuts || [];
        // open-wide: the first fight segment of a scene opens on the geography; later ones reset to it once.
        if (!waived.has('open-wide') && cuts.length) {
          const first = !openedScenes.has(seg.sceneIndex);
          const geo = (c) => stepsBack(c, params, { medium: false });
          const opener = isVerticalRatio(params.ratio) ? 'a wide, extreme-wide or (on a vertical ratio) a medium-wide' : 'a wide or extreme-wide';
          if (first && !geo(cuts[0])) out.push(`${seg.id}: a fight opens on ${opener} — show where everyone is before the first blow (or waive open-wide on the user's request)`);
          if (!first && !cuts.some(geo)) out.push(`${seg.id}: a fight segment with no ${opener} — reset the geography once (or waive open-wide on the user's request)`);
        }
        openedScenes.add(seg.sceneIndex);
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const kind = c.move?.kind;
          if (c.move !== undefined && !ACTION_MOVE_KINDS.includes(kind)) out.push(`${where}: move.kind must be one of ${ACTION_MOVE_KINDS.join(' / ')}`);
          // one-move: one blow, shot, throw or manoeuvre per cut.
          if (!waived.has('one-move')) {
            const action = String(c.motion?.action || '');
            const moves = CJK_RE.test(action) ? MOVE_VERBS_ZH.filter((v) => action.includes(v)).length : (action.toLowerCase().match(/[a-z]+/g) || []).filter((w) => MOVE_VERBS_EN.includes(w)).length;
            if (moves > 1) out.push(`${where}: ${moves} fight moves in one cut — a video model performs one; give each blow its own cut (or waive one-move on the user's request)`);
            if (CHAIN_RE.test(action)) out.push(`${where}: motion.action chains moves ("then", "接着"…) — one move per cut, the next move is the next cut`);
          }
          // impact-reaction: the blow lands, then we see what it did.
          if (!waived.has('impact-reaction') && c.move?.impact && c.purpose?.kind !== 'consequence') {
            const next = cuts[k + 1];
            if (!next) out.push(`${where}: an impact ends the segment — the next segment's first cut must show what it did (make it a reaction / consequence), or show the result here (purpose.kind consequence)`);
            else if (!['reaction', 'consequence'].includes(next.purpose?.kind)) out.push(`${where}: an impact is followed by cut ${k + 2} (${next.purpose?.kind || 'no purpose'}) — follow a blow with a reaction or consequence cut (or waive impact-reaction on the user's request)`);
          }
          const text = `${c.frame || ''} ${c.motion?.action || ''} ${c.motion?.result || ''}`;
          if (!waived.has('no-graphic') && GRAPHIC_RE.test(text)) out.push(`${where}: dismemberment / decapitation / organs — providers refuse these even with blood allowed; show the blow and the reaction instead`);
          if (params.violence === 'implied' && BLOOD_RE.test(text)) out.push(`${where}: blood or wounds on screen but params.violence is implied — show the impact through the reaction and the sound`);
        });
        const prompt = String(seg.prompt || '');
        if (prompt.trim()) {
          if (!waived.has('no-graphic') && GRAPHIC_RE.test(prompt)) out.push(`${seg.id}: prompt describes dismemberment / decapitation / organs — providers refuse it`);
          if (params.violence === 'implied' && BLOOD_RE.test(prompt)) out.push(`${seg.id}: prompt shows blood but params.violence is implied`);
        }
      }
    }
    return out;
  }),
  gate('action-advice', 'storyboard', 'fight rhythm and coverage for the action style: average cut length, the signature shots (advisory)', (ctx) => {
    const { params } = ctx;
    const style = actionOf(params);
    if (!style) return [];
    const out = [];
    for (const [ep, e] of ctx.episodes) {
      const fights = (e.storyboard?.segments || []).filter((s) => grammarsOf(s, params).includes('action'));
      if (!fights.length) continue;
      for (const seg of fights) {
        const cuts = seg.cuts || [];
        if (!cuts.length) continue;
        const avg = cuts.reduce((a, c) => a + (Number(c.seconds) || 0), 0) / cuts.length;
        const [lo, hi] = style.cutSeconds;
        if (avg < lo || avg > hi) out.push(`${seg.id}: cuts average ${round2(avg)} s — ${params.action} reads at ${lo}–${hi} s`);
      }
      const all = fights.flatMap((s) => s.cuts || []);
      for (const n of style.needs) if (!all.some(n.test)) out.push(`E${pad2(ep)}: no ${n.what} in the fight segments — a signature of ${params.action}`);
    }
    return out;
  }, { advisory: true }),
  gate('grammar', 'storyboard', 'segment grammars: known, their style chosen, exceptions carry the user’s reason, each grammar’s phrase in the prompt', (ctx) => {
    const { params } = ctx;
    const out = [];
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const gs = grammarsOf(seg, params);
        for (const g of gs) if (!GRAMMARS.includes(g)) out.push(`${seg.id}: grammar "${g}" is not one of ${GRAMMARS.join(' / ')}`);
        if (gs.includes('action') && !actionOf(params)) out.push(`${seg.id}: cut as action but params.action is none — pick the drama's action style (ACTION_STYLES)`);
        if (gs.includes('comedy') && !comedyOf(params)) out.push(`${seg.id}: cut as comedy but params.comedy is none — pick the drama's comedy style (COMEDY_STYLES)`);
        for (const x of [...asList(seg.exceptions), ...asList(seg.actionExceptions)]) {
          if (!GRAMMAR_RULES.includes(x?.rule)) out.push(`${seg.id}: exception rule "${x?.rule}" is not one of ${GRAMMAR_RULES.join(' / ')}`);
          else if (!String(x.reason || '').trim()) out.push(`${seg.id}: exception ${x.rule} needs a reason — the user's request it answers`);
        }
        (seg.cuts || []).forEach((c, k) => {
          if (c.gag !== undefined && !GAG_KINDS.includes(c.gag)) out.push(`${seg.id} cut ${k + 1}: gag must be one of ${GAG_KINDS.join(' / ')}`);
        });
        const prompt = String(seg.prompt || '');
        if (!prompt.trim()) continue;
        const lang = videoModel(params).promptLang === 'zh' ? 'zh' : 'en';
        for (const line of grammarLines(seg, params, lang)) {
          const phrase = line.replace(/^[^:：]+[:：]\s*/, '').replace(/[.。]$/, '');
          if (!prompt.toLowerCase().includes(phrase.toLowerCase())) out.push(`${seg.id}: prompt must carry "${line}" — the ${gs.join(' + ')} grammar${gs.length > 1 ? 's' : ''} (prompt segment writes it)`);
        }
      }
    }
    return out;
  }),
  gate('faceslap', 'storyboard', '打脸 segments: the proof on screen (reveal / evidence cut), then a cascade of at least two reactions (waivable per segment when the user asks)', (ctx) => {
    const { params } = ctx;
    const out = [];
    for (const [, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      segs.forEach((seg, i) => {
        if (!grammarsOf(seg, params).includes('faceslap')) return;
        const waived = waivedRules(seg);
        const cuts = seg.cuts || [];
        const at = cuts.findIndex((c) => ['reveal', 'evidence'].includes(c.purpose?.kind));
        if (at < 0) {
          if (!waived.has('reveal-insert')) out.push(`${seg.id}: a 打脸 segment shows the proof — a reveal or evidence cut (the document, the card, the badge, the identity) (or waive reveal-insert on the user's request)`);
          return;
        }
        if (waived.has('reaction-chain')) return;
        // The cascade may run on into the next segment of the same scene.
        const next = segs[i + 1] && segs[i + 1].sceneIndex === seg.sceneIndex ? segs[i + 1].cuts || [] : [];
        const reactions = [...cuts.slice(at + 1), ...next].filter((c) => c.purpose?.kind === 'reaction').length;
        if (reactions < FACESLAP.minReactions) out.push(`${seg.id}: the reveal is answered by ${reactions} reaction cut${reactions === 1 ? '' : 's'} — a 打脸 needs at least ${FACESLAP.minReactions} (the villain, the crowd, the one who doubted) (or waive reaction-chain on the user's request)`);
      });
    }
    return out;
  }),
  gate('comedy', 'storyboard', 'comedy segments: every punchline has a setup before it and a laugh held after it (waivable per segment when the user asks)', (ctx) => {
    const { params } = ctx;
    const style = comedyOf(params);
    if (!style) return [];
    const out = [];
    for (const [, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      segs.forEach((seg, i) => {
        if (!grammarsOf(seg, params).includes('comedy')) return;
        const waived = waivedRules(seg);
        const cuts = seg.cuts || [];
        const prev = segs[i - 1] && segs[i - 1].sceneIndex === seg.sceneIndex ? segs[i - 1].cuts || [] : [];
        cuts.forEach((c, k) => {
          if (c.gag !== 'punchline') return;
          const where = `${seg.id} cut ${k + 1}`;
          if (!waived.has('setup-first') && ![...prev, ...cuts.slice(0, k)].some((x) => x.gag === 'setup')) out.push(`${where}: a punchline with no setup before it in the scene — mark the cut that plants the joke gag: setup (or waive setup-first on the user's request)`);
          if (waived.has('punchline-reaction')) return;
          const next = cuts[k + 1];
          const heldReaction = next && next.purpose?.kind === 'reaction' && Number(next.seconds) >= style.hold;
          const heldItself = Number(c.seconds) >= style.hold + 1 && c.camera === 'Static Shot';
          if (!heldReaction && !heldItself) out.push(`${where}: the punchline gets no laugh room — follow it with a reaction cut of ${style.hold} s or more, or hold the punchline itself (Static Shot, ${style.hold + 1} s or more) (params.comedy ${params.comedy}; or waive punchline-reaction on the user's request)`);
        });
      });
    }
    return out;
  }),
  gate('grammar-advice', 'storyboard', '打脸 and comedy craft: pressure before the reveal, the hero from below, the music hit, the 爽点 cut as 打脸; comedy rhythm, a punchline per comedy segment, signature shots, faces that read; art-first holds and steadiness (advisory)', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const style = comedyOf(params);
    const dark = ['low-key', 'costume-dark', 'horror', 'costume-horror'].includes(params.cinematography);
    for (const [ep, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      // The 爽点 of a 打脸-type episode is cut as a 打脸.
      const satType = (project.outline?.episodes || []).find((x) => Number(x.ep) === Number(ep))?.satisfaction?.type;
      if (FACESLAP_SATISFACTION.includes(satType) && Array.isArray(e.satisfactionBeat)) {
        const seg = segs.find((s) => (s.cuts || []).some((c) => cutClaims(s, c, e.satisfactionBeat)));
        if (seg && !grammarsOf(seg, params).includes('faceslap')) out.push(`${seg.id}: carries the E${pad2(ep)} 爽点 (${satType}) — cut it as grammar faceslap`);
      }
      segs.forEach((seg, i) => {
        const gs = grammarsOf(seg, params);
        const cuts = seg.cuts || [];
        if (gs.includes('faceslap')) {
          const at = cuts.findIndex((c) => ['reveal', 'evidence'].includes(c.purpose?.kind));
          const before = [...segs.slice(0, i).filter((s) => s.sceneIndex === seg.sceneIndex).flatMap((s) => s.cuts || []), ...cuts.slice(0, Math.max(at, 0))];
          if (!before.some((c) => c.purpose?.kind === 'pressure')) out.push(`${seg.id}: no pressure cut before the reveal — the 打脸 lands as hard as the arrogance before it`);
          if (!cuts.some((c) => c.height === 'low' || c.height === 'ground')) out.push(`${seg.id}: the hero is never framed from below — the 打脸 moment is a low angle`);
          const cues = isObject(seg.sound?.music) ? asList(seg.sound.music.cues).map((c) => c?.do) : [];
          if (!cues.some((d) => d === 'swell' || d === 'enter')) out.push(`${seg.id}: no music hit (enter / swell) on the reveal — the 打脸 is scored`);
          const faces = uniq(cuts.slice(Math.max(at, 0) + 1).filter((c) => c.purpose?.kind === 'reaction').flatMap((c) => c.characters || []));
          if (at >= 0 && faces.length < 2) out.push(`${seg.id}: the reactions after the reveal show ${faces.length} person — the cascade is different faces (the villain, the crowd, the doubter)`);
        }
        if (gs.includes('comedy') && style) {
          if (cuts.length && !cuts.some((c) => c.gag === 'punchline')) out.push(`${seg.id}: a comedy segment with no punchline (gag: punchline) — if the scene is straight, set grammar: drama on it`);
          const avg = cuts.length ? cuts.reduce((a, c) => a + (Number(c.seconds) || 0), 0) / cuts.length : 0;
          const [lo, hi] = style.cutSeconds;
          if (cuts.length && (avg < lo || avg > hi)) out.push(`${seg.id}: cuts average ${round2(avg)} s — ${params.comedy} comedy reads at ${lo}–${hi} s`);
          if (dark && params.comedy !== 'deadpan' && cuts.some((c) => c.gag === 'punchline' && ['side-left', 'side-right', 'back-left', 'back-right', 'backlight'].includes(c.light?.direction))) out.push(`${seg.id}: a punchline keyed from the side or behind in a ${params.cinematography} drama — a laugh needs the face; let the practical reach it on the punchline`);
        }
      });
      for (const seg of segs) {
        const art = compositionOf(seg, params);
        const cuts = seg.cuts || [];
        if (!art || !cuts.length) continue;
        const avg = cuts.reduce((a, c) => a + (Number(c.seconds) || 0), 0) / cuts.length;
        const fight = grammarsOf(seg, params).includes('action') || grammarsOf(seg, params).includes('comedy');
        if (!fight && avg < art.cutSeconds[0]) out.push(`${seg.id}: art-first cuts average ${round2(avg)} s — a composed frame needs ${art.cutSeconds[0]} s or more to be seen`);
        if (!fight && cuts.some((c) => c.camera === 'Shake Slightly' || c.camera === 'Shake Strongly')) out.push(`${seg.id}: a handheld cut in an art-first segment — the composition needs a steady frame`);
      }
      if (style) {
        const comic = segs.filter((s) => grammarsOf(s, params).includes('comedy')).flatMap((s) => s.cuts || []);
        if (comic.length) for (const n of style.needs) if (!comic.some(n.test)) out.push(`E${pad2(ep)}: no ${n.what} in the comedy segments — a signature of ${params.comedy}`);
      }
    }
    return out;
  }, { advisory: true }),
  gate('composition', 'storyboard', 'art-first framing: every cut names its composition devices and the frame carries them; half the cuts use negative space, symmetry or monumental scale; a wide in every segment (waivable per segment when the user asks)', (ctx) => {
    const { params } = ctx;
    const out = [];
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        if (seg.composition !== undefined && !Object.hasOwn(COMPOSITION_STYLES, seg.composition)) { out.push(`${seg.id}: composition "${seg.composition}" is not one of ${Object.keys(COMPOSITION_STYLES).join(' / ')}`); continue; }
        const art = compositionOf(seg, params);
        if (!art) continue;
        const waived = waivedRules(seg);
        const cuts = seg.cuts || [];
        let signed = 0;
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const devices = asList(c.composition);
          if (devices.some((d) => art.signature.includes(d))) signed += 1;
          if (waived.has('composition-device')) return;
          if (!devices.length) { out.push(`${where}: composition is required in an art-first segment — name its devices (${Object.keys(COMPOSITION_DEVICES).join(' / ')})`); return; }
          const frame = String(c.frame || '').toLowerCase();
          for (const d of devices) {
            if (!COMPOSITION_DEVICES[d]) out.push(`${where}: composition "${d}" is not one of ${Object.keys(COMPOSITION_DEVICES).join(' / ')}`);
            else if (frame.trim() && !frame.includes(COMPOSITION_DEVICES[d].toLowerCase())) out.push(`${where}: frame prompt must contain "${COMPOSITION_DEVICES[d]}" (composition ${d})`);
          }
        });
        if (cuts.length && !waived.has('signature-share') && signed < art.signatureShare * cuts.length) out.push(`${seg.id}: only ${signed} of ${cuts.length} cuts use ${art.signature.join(' / ')} — art-first needs at least ${Math.round(art.signatureShare * 100)} % (or waive signature-share on the user's request)`);
        if (cuts.length && !waived.has('art-wide') && cuts.filter((c) => stepsBack(c, params)).length < art.widePerSegment) out.push(isVerticalRatio(params.ratio)
          ? `${seg.id}: no cut steps back — an art-first segment shows the whole composition at least once: on ${params.ratio} a medium-wide or medium is enough, a wide when the story needs the scale (or waive art-wide on the user's request)`
          : `${seg.id}: no wide or extreme-wide — an art-first segment steps back to the whole composition at least once (or waive art-wide on the user's request)`);
      }
    }
    return out;
  }),
  gate('horror', 'storyboard', '恐怖 segments: a hold of 4 s or more before every scare, the camera still on a reveal, dread averaging 4 s a cut, scares rationed (about one per 20 s, a false alarm only with a real scare), the threat up the reveal ladder and shown in full once, late and briefly (waivable per segment when the user asks)', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const threat = project.outline?.horror?.threat || {};
    const revealEp = Number(threat.revealEp) || 0;
    const style = horrorStyleOf(params);
    const horde = threat.kind === 'horde';
    if (threat.kind !== undefined && !THREAT_KINDS.includes(threat.kind)) out.push(`outline.horror.threat.kind must be one of ${THREAT_KINDS.join(' / ')}`);
    // A horde is held back until it breaks out; after that it is on screen as the story needs.
    const brokenOut = (ep) => horde && revealEp && Number(ep) > revealEp;
    let hordeSeen = false;
    const glimpsedBefore = (ep) => asList(threat.glimpseEps).some((x) => Number(x) < ep);
    for (const [ep, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      const total = segs.reduce((a, s) => a + (s.cuts || []).reduce((b, c) => b + (Number(c.seconds) || 0), 0), 0);
      let t = 0, real = 0, falseAlarms = 0, fulls = 0, lowerSeen = glimpsedBefore(Number(ep));
      for (const seg of segs) {
        const cuts = seg.cuts || [];
        const gs = grammarsOf(seg, params);
        const horror = gs.includes('horror');
        const waived = waivedRules(seg);
        cuts.forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          const start = t;
          t += Number(c.seconds) || 0;
          if (c.scare !== undefined && !SCARE_CUTS.includes(c.scare)) { out.push(`${where}: scare must be one of ${SCARE_CUTS.join(' / ')}`); return; }
          if (c.threat !== undefined && !THREAT_RUNGS.includes(c.threat)) { out.push(`${where}: threat must be one of ${THREAT_RUNGS.join(' / ')} (the reveal ladder)`); return; }
          if (threat.character && (c.characters || []).includes(threat.character) && !['shape', 'part', 'full'].includes(c.threat)) out.push(`${where}: the threat (${threat.character}) is in frame — say how much of it is shown: threat shape (silhouette, shadow, out of focus) / part (a hand, hair, eyes) / full (or keep it off screen with sound / trace)`);
          if (c.threat && c.threat !== 'full') lowerSeen = true;
          if (c.scare === 'false-alarm') falseAlarms += 1;
          if (isRealScare(c)) {
            real += 1;
            if (!waived.has('scare-ration') && real > Math.max(1, Math.floor(total / style.secondsPerScare))) out.push(`${where}: real scare ${real} in a ${round2(total)} s episode — about one per ${style.secondsPerScare} s (horrorStyle ${params.horrorStyle || 'dread'}); every scare costs dread, cut this one to a build or a false alarm (or waive scare-ration on the user's request)`);
            if (horror && !waived.has('horror-hold') && !cuts.slice(0, k).some((x) => !isRealScare(x) && Number(x.seconds) >= HORROR.holdSeconds)) out.push(`${where}: a scare with no hold of ${HORROR.holdSeconds} s or more before it in this segment — the scare lands after a quiet the viewer has searched (or waive horror-hold on the user's request)`);
            if (horror && !waived.has('still-reveal') && !HORROR.stillCameras.includes(c.camera)) out.push(`${where}: the camera moves (${c.camera}) on the scare — a move into a reveal tells the viewer it is coming; hold still (Static Shot), jolt (Shake Slightly / Shake Strongly) or stay in the character's POV (or waive still-reveal on the user's request)`);
          }
          if (c.threat === 'full') {
            fulls += 1;
            if (waived.has('reveal-ladder')) return;
            // After the outbreak (or after its first full sighting) a horde is simply there.
            if (brokenOut(ep) || (horde && hordeSeen)) return;
            if (revealEp && Number(ep) < revealEp) out.push(`${where}: the threat is shown in full in E${pad2(ep)}, before outline.horror.threat.revealEp E${pad2(revealEp)} — show a shape or a part (or waive reveal-ladder on the user's request)`);
            if (!revealEp && !horde && style.fullLate && total && start < (2 / 3) * total) out.push(`${where}: the full reveal starts at ${round2(start)} s of ${round2(total)} s — it belongs in the last third (or set outline.horror.threat.revealEp, or waive reveal-ladder on the user's request)`);
            if (!lowerSeen) out.push(`${where}: the threat is shown in full before any lower rung of the ladder (sound, trace, shape, part) — build up to it (or waive reveal-ladder on the user's request)`);
            if (Number(c.seconds) > style.fullMaxSeconds) out.push(`${where}: the full reveal runs ${c.seconds} s — keep it to ${style.fullMaxSeconds} s or less, then cut away (or waive reveal-ladder on the user's request)`);
            if (!horde && !style.fullOnce && !isRealScare(c)) out.push(`${where}: in a jump-scare drama the threat flashes in full only on the scare itself — mark the cut scare / reveal, or show a shape or a part (or waive reveal-ladder on the user's request)`);
            if (!horde && style.fullOnce && fulls > 1) out.push(`${where}: a second full reveal in E${pad2(ep)} — the full reveal happens once (or waive reveal-ladder on the user's request)`);
            if (horde) hordeSeen = true;
          }
        });
        if (horror && !gs.includes('action') && seg.panic !== true && cuts.length && !waived.has('dread-pace')) {
          const secs = cuts.reduce((a, c) => a + (Number(c.seconds) || 0), 0);
          if (secs / cuts.length < HORROR.dreadCutSeconds) out.push(`${seg.id}: ${cuts.length} cuts in ${round2(secs)} s (average ${round2(secs / cuts.length)} s) — dread averages ${HORROR.dreadCutSeconds} s a cut or more (at most ${Math.max(1, Math.floor(secs / HORROR.dreadCutSeconds))} cuts here); fast cutting releases the tension. Mark the run after a scare panic: true if it is the panic (or waive dread-pace on the user's request)`);
        }
      }
      if (falseAlarms > style.falseAlarmsPerScare * real && segs.length) {
        const seg = segs.find((s) => (s.cuts || []).some((c) => c.scare === 'false-alarm'));
        if (!waivedRules(seg).has('scare-ration')) out.push(`E${pad2(ep)}: ${falseAlarms} false alarm${falseAlarms === 1 ? '' : 's'} and ${real} real scare${real === 1 ? '' : 's'} — at most ${style.falseAlarmsPerScare} false alarm${style.falseAlarmsPerScare === 1 ? '' : 's'} per real scare (horrorStyle ${params.horrorStyle || 'dread'}); the fake-out sets up the real one (or waive scare-ration on the user's request)`);
      }
    }
    return out;
  }),
  gate('horror-advice', 'storyboard', 'horror craft: the scares the outline promised, frames that say how much is black, handheld only for fear, no hero tracking, no symmetry by default, short prompts (advisory)', (ctx) => {
    const { project, params } = ctx;
    const out = [];
    const look = isHorrorLook(params);
    for (const [ep, e] of ctx.episodes) {
      const segs = e.storyboard?.segments || [];
      const horrorSegs = segs.filter((s) => grammarsOf(s, params).includes('horror'));
      if (!look && !horrorSegs.length) continue;
      const planned = asList((project.outline?.episodes || []).find((x) => Number(x.ep) === Number(ep))?.scares);
      const cuts = segs.flatMap((s) => s.cuts || []);
      if (planned.some((x) => ['惊吓', '揭示', '规则惩罚'].includes(x)) && !cuts.some(isRealScare)) out.push(`E${pad2(ep)}: the outline promises a real scare (${planned.join(' / ')}) but no cut is marked scare: scare / reveal`);
      if (look && params.composition === 'art-first') out.push(`E${pad2(ep)}: art-first symmetry reads as safe and beautiful — in horror use it only where something is too perfect (cinematography-horror.md §2)`);
      for (const seg of horrorSegs) {
        const fight = grammarsOf(seg, params).includes('action') || seg.panic === true;
        const prompt = String(seg.prompt || '');
        if (prompt.length > HORROR.maxPromptChars) out.push(`${seg.id}: prompt is ${prompt.length} characters — horror prompts over ${HORROR.maxPromptChars} average into a bland, bright frame; cut the legends and the devices per shot`);
        (seg.cuts || []).forEach((c, k) => {
          const where = `${seg.id} cut ${k + 1}`;
          if (!fight && !isRealScare(c) && c.camera === 'Shake Slightly' && !DV_RE.test(String(params.lookPhrase || ''))) out.push(`${where}: handheld drift on a dread cut — handheld is a character's fear, not a filter; lock it off and keep the shake for the scare`);
          if (!fight && c.camera === 'Tracking Shot') out.push(`${where}: a tracking shot alongside reads as confidence — shoot the walk from behind, from ahead backing away, or from the dark at the end of the corridor`);
          if (look && c.frame && !/dark|black|shadow|underexposed|unlit|night/i.test(c.frame)) out.push(`${where}: the frame never says what is dark — how much of it is black? (name the darkness: "the rest of the frame falls to black")`);
        });
      }
    }
    return out;
  }, { advisory: true }),
  gate('dv-consistency', 'storyboard', 'found footage / DV: a camcorder look is shot on the camcorder — no cinema package, no "cinematic film still"', (ctx) => {
    const { params } = ctx;
    if (!DV_RE.test(`${params.lookPhrase || ''} ${params.lookPhraseZh || ''}`)) return [];
    const out = [];
    const kit = params.camera || DEFAULT_PARAMS.camera;
    if (CINEMA_KIT_RE.test(`${kit.body} ${kit.lens}`)) out.push(`params.camera (${kit.body}, ${kit.lens}) is a cinema package but the look is found footage — the model averages the two toward clean cinema; set params.camera to the camcorder (${DV_KIT.body}, ${DV_KIT.lens}, ${DV_KIT.aperture}), as init --footage dv does`);
    // Keyframe mode needs the style's "film still" in every frame, so the check is for sheets mode.
    if (params.references !== 'keyframes') {
      for (const [, e] of ctx.episodes) {
        for (const seg of e.storyboard?.segments || []) {
          if (/cinematic film still/i.test(String(seg.prompt || ''))) out.push(`${seg.id}: prompt says "cinematic film still" in a found-footage drama — name the camcorder in the fiction instead`);
          (seg.cuts || []).forEach((c, k) => { if (/cinematic film still/i.test(String(c.frame || ''))) out.push(`${seg.id} cut ${k + 1}: frame says "cinematic film still" in a found-footage drama`); });
        }
      }
    }
    return out;
  }),
  gate('no-ip-names', 'storyboard', 'no film, franchise, character or performer names in frames or prompts', (ctx) => {
    const out = [];
    for (const [, e] of ctx.episodes) {
      for (const seg of e.storyboard?.segments || []) {
        const m = String(seg.prompt || '').match(IP_NAMES_RE);
        if (m) out.push(`${seg.id}: prompt names "${m[0]}" — the model pulls in that film's faces and look and filters flag it; describe the camera, rhythm and movement instead`);
        (seg.cuts || []).forEach((c, k) => {
          const f = String(c.frame || '').match(IP_NAMES_RE);
          if (f) out.push(`${seg.id} cut ${k + 1}: frame names "${f[0]}" — describe the look instead`);
        });
      }
    }
    return out;
  }),
];

export const STAGES = ['outline', 'characters', 'art', 'script', 'storyboard'];

// ── derived values ──────────────────────────────────────────────────────────

export function episodeSeconds(episode, params) {
  let total = 0;
  for (const sc of episode.scenes || []) for (const b of sc.flow || []) total += beatSeconds(b, params);
  return total;
}

export function beatSeconds(beat, params) {
  return beat.line !== undefined ? lineSeconds(beat.line, params) : params.actionSeconds;
}

export function dialogueSeconds(scene, [from, to], params) {
  let total = 0;
  for (let i = from - 1; i < to; i++) {
    const b = (scene.flow || [])[i];
    if (b && b.line !== undefined) total += lineSeconds(b.line, params);
  }
  return total;
}

/** Dialogue lines claimed by a segment, in order. */
export function claimedLines(scene, cuts) {
  const lines = [];
  for (const c of cuts) {
    const [from, to] = c.beats || [0, -1];
    for (let i = from - 1; i < to; i++) {
      const b = (scene.flow || [])[i];
      if (b && b.line !== undefined) lines.push({ speaker: b.speaker, line: String(b.line), delivery: b.delivery });
    }
  }
  return lines;
}

/** Cumulative start second of every cut. */
export function cutStarts(cuts) {
  const starts = [];
  let t = 0;
  for (const c of cuts) {
    starts.push(t);
    t += Number(c.seconds) || 0;
  }
  return starts;
}

export function timestamp(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${pad2(m)}:${s.toFixed(3).padStart(6, '0')}`;
}

export function h3AlignmentLine(cuts) {
  if (cuts.length === 1) {
    return 'For the target video, at 0.00 seconds into the target video, @image1 (from [Shot 1]) is fully referenced.';
  }
  const starts = cutStarts(cuts);
  const parts = cuts.map((_, i) => `@image${i + 1} (from Shot ${i + 1}) aligns with the ${starts[i].toFixed(2)}-second mark of the target video`);
  return `How the reference pictures align with the target video — ${parts.join('; ')}.`;
}

function checkH3Prompt(seg, prompt, lines, project, names, params = {}, sheetCount = 0, refs = []) {
  const out = [];
  const cuts = seg.cuts;
  const firstLine = prompt.split('\n')[0].trim();
  if (sheetsLike(params)) {
    // H3 ref addresses its references as "Image 1 / Image 2"; there are no keyframes to align.
    const imageNs = [...prompt.matchAll(/@image(\d+)/g)].map((m) => Number(m[1]));
    for (let k = 1; k <= sheetCount; k++) if (!imageNs.includes(k)) out.push(`${seg.id}: @image${k} (a sheet this segment references) is never mentioned — say what it is`);
    for (const r of uniq(refs)) if (r > sheetCount) out.push(`${seg.id}: @image${r} but the segment references ${sheetCount} sheet(s)`);
    if (/aligns with the|is fully referenced/.test(prompt)) out.push(`${seg.id}: keyframe alignment wording found — in sheets mode the references are sheets, not shots`);
  } else {
    const expected = h3AlignmentLine(cuts);
    if (firstLine !== expected) out.push(`${seg.id}: first line must be the alignment line derived from the cuts:\n      ${expected}`);
  }
  const idx = ['integrated_multimodal_description:', 'overall_soundscape:', 'non_diegetic_music:'].map((f) => prompt.indexOf(f));
  if (idx.some((i) => i < 0)) out.push(`${seg.id}: prompt needs integrated_multimodal_description:, overall_soundscape:, non_diegetic_music:`);
  else if (!(idx[0] < idx[1] && idx[1] < idx[2])) out.push(`${seg.id}: the three fields must be in order`);
  const starts = cutStarts(cuts);
  const paragraphs = shotParagraphs(prompt);
  cuts.forEach((c, k) => {
    const para = paragraphs.get(k + 1);
    if (!para) { out.push(`${seg.id}: missing [Shot ${k + 1}] paragraph`); return; }
    if (k > 0) {
      const at = `At ${timestamp(starts[k])},`;
      if (!para.startsWith(at)) out.push(`${seg.id}: [Shot ${k + 1}] must start with "${at}" (cumulative cut seconds)`);
    }
    if (c.camera && !para.toLowerCase().includes(String(c.camera).toLowerCase())) out.push(`${seg.id}: [Shot ${k + 1}] must mention its camera move "${c.camera}"`);
    // Keyframe k belongs to shot k: the alignment line says so, and the paragraph has to use it.
    if (!sheetsLike(params) && !para.includes(`@image${k + 1}`)) out.push(`${seg.id}: [Shot ${k + 1}] must anchor on @image${k + 1} — that is the keyframe aligned to it`);
  });
  const tag = langTag(project.lang);
  for (const l of lines) {
    if (!prompt.includes(`<d>[${tag}] ${l.line}</d>`)) out.push(`${seg.id}: dialogue must appear verbatim as <d>[${tag}] ${l.line}</d>`);
  }
  out.push(...checkSpeechDirections(seg, prompt, lines, project, 'en', refs));
  const outside = prompt.replace(/<d>[\s\S]*?<\/d>/g, '');
  for (const n of names) if (containsName(outside, n)) out.push(`${seg.id}: prompt contains the name "${n}" outside <d> — use a generic identity`);
  if (!isEnglish(outside)) out.push(`${seg.id}: prompt must be English outside <d> blocks`);
  return out;
}

/**
 * Every character who speaks in this segment must have their delivery in the prompt: the video model
 * reads a line the way the prompt tells it to, and left alone it reads everyone the same. The
 * character bible already decided how this person sounds — the same words that built their voice
 * sample — so the clip inherits it instead of inventing a new reading per segment.
 */
/** How far before a line the prompt may name its voice reference — room for a sentence of action. */
const ATTRIBUTION_WINDOW = 400;

function truncateLine(text, max = 24) {
  const t = String(text);
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function checkSpeechDirections(seg, prompt, lines, project, lang, refs = []) {
  const out = [];
  const voiceOf = new Map(refs.filter((r) => r.kind === 'audio').map((r) => [r.entity, r.label]));
  const seen = new Set();
  for (const l of lines) {
    if (seen.has(l.speaker)) continue;
    seen.add(l.speaker);
    const ch = characterById(project, l.speaker);
    if (!ch) continue;
    const direction = speechDirection(ch, '', lang);
    if (direction && !prompt.includes(direction)) out.push(`${seg.id}: ${l.speaker} speaks here, so the prompt must carry their delivery verbatim: "${direction}"`);
  }
  // Every single line has to be attributed to its voice reference, not just mentioned once: the model
  // decides per line which voice to read in, and an unattributed line is read in a default voice.
  for (const l of lines) {
    const voice = voiceOf.get(l.speaker);
    if (!voice) continue;
    const at = prompt.indexOf(l.line);
    if (at < 0) continue;   // the verbatim check reports a missing line
    const lead = prompt.slice(Math.max(0, at - ATTRIBUTION_WINDOW), at);
    if (!lead.includes(voice)) out.push(`${seg.id}: the line "${truncateLine(l.line)}" is not attributed to ${voice} — every line this character speaks must name their voice reference (\`${voice} says: …\`), not only the legend`);
  }
  const audio = refs.filter((r) => r.kind === 'audio');
  for (const r of audio) {
    if (!prompt.includes(r.label)) out.push(`${seg.id}: ${r.label} (${r.why}) is connected to the node but never mentioned`);
  }
  const used = uniq([...prompt.matchAll(/@audio(\d+)/g)].map((m) => Number(m[1])));
  for (const k of used) if (k > audio.length) out.push(`${seg.id}: @audio${k} but only ${audio.length} voice reference(s) are connected`);
  // Same rule for the clip references: connected means used, and used means connected.
  const clips = refs.filter((r) => r.kind === 'video');
  for (const r of clips) {
    if (!prompt.includes(r.label)) out.push(`${seg.id}: ${r.label} (${r.why}) is connected to the node but never mentioned — say what to carry over from it`);
  }
  const usedVideo = uniq([...prompt.matchAll(/@video(\d+)/g)].map((m) => Number(m[1])));
  for (const k of usedVideo) if (k > clips.length) out.push(`${seg.id}: @video${k} but only ${clips.length} clip reference(s) are connected`);
  return out;
}

/** Which image reference carries each person's face in a segment. */
export function characterLabels(refs) {
  const images = refs.filter((r) => r.kind === 'image');
  const labels = new Map();
  for (const r of images) {
    const who = r.faceOf || (r.asset === 'sheet' || r.asset === 'headshot' ? r.entity : null);
    if (who && !labels.has(who)) labels.set(who, r.label);
  }
  for (const r of images.filter((x) => x.asset === 'headshot' || x.faceOf)) labels.set(r.faceOf || r.entity, r.label);
  return labels;
}

function shotParagraphs(prompt) {
  const map = new Map();
  const re = /\[Shot (\d+)\]\s*([\s\S]*?)(?=\n\[Shot \d+\]|\n\s*\n|$)/g;
  let m;
  // The soundscape line also says "at [Shot 1]": the shot's own paragraph comes first and is the one kept.
  while ((m = re.exec(prompt))) if (!map.has(Number(m[1]))) map.set(Number(m[1]), m[2].trim());
  return map;
}

export function seedanceAnchors(n) {
  const lines = [];
  if (n >= 2) lines.push(`Use @image1 through @image${n} as keyframes in that order.`);
  lines.push('Use @image1 as the first frame.');
  if (n >= 2) lines.push(`Use @image${n} as the last frame.`);
  return lines;
}

/** Wan 3.0 Ref is prompted in Chinese, but its references keep WJI's own @image1… labels. */
/** Sheets mode: the references are sheets, not keyframes, so the legend says what each one is. */
export function wanSheetLegendLine(refs) {
  const parts = refs.map((r) => `${r.label}=${r.zh || r.use}`);
  return `\u53c2\u8003\u56fe\u8bf4\u660e\uff1a${parts.join('\uff1b')}\u3002\u4e25\u683c\u6309\u53c2\u8003\u56fe\u8fd8\u539f\u573a\u666f\u3001\u4eba\u7269\u4e0e\u9053\u5177\u3002`;
}

export function wanLegendLine(cuts, refs = []) {
  const parts = cuts.map((_, i) => `@image${i + 1}=\u955c\u5934${i + 1}\u5173\u952e\u5e27`);
  // The voices are their own @audioN series, appended to the same legend.
  for (const r of refs.filter((x) => x.kind !== 'image')) parts.push(`${r.label}=${r.zh || r.use}`);
  return `\u53c2\u8003\u56fe\u8bf4\u660e\uff1a${parts.join('\uff1b')}\u3002\u6309\u987a\u5e8f\u8fd8\u539f\u6bcf\u4e2a\u955c\u5934\u7684\u6784\u56fe\u3001\u4eba\u7269\u5916\u5f62\u4e0e\u573a\u666f\u3002`;
}

/** `镜头k（0.0–3.0秒，中景，推近）：` — every part derived from the cut, so it is checkable. */
export function wanShotHeader(cuts, k) {
  const starts = cutStarts(cuts);
  const c = cuts[k];
  const end = starts[k] + (Number(c.seconds) || 0);
  const size = SIZES_ZH[c.size] || c.size;
  const cam = CAMERAS_ZH[c.camera] || c.camera;
  return `\u955c\u5934${k + 1}\uff08${starts[k].toFixed(1)}\u2013${end.toFixed(1)}\u79d2\uff0c${size}\uff0c${cam}\uff09\uff1a`;
}

function checkWanPrompt(seg, prompt, lines, names, params, project, sheetRefs = []) {
  const out = [];
  const cuts = seg.cuts;
  const firstLine = prompt.split('\n')[0].trim();
  const expected = sheetsLike(params) ? wanSheetLegendLine(sheetRefs) : wanLegendLine(cuts, sheetRefs);
  if (firstLine !== expected) out.push(`${seg.id}: first line must be the reference legend derived from the ${sheetsLike(params) ? 'sheets' : 'cuts'}:\n      ${expected}`);
  cuts.forEach((c, k) => {
    const head = wanShotHeader(cuts, k);
    if (!prompt.includes(head)) out.push(`${seg.id}: prompt must contain verbatim "${head}"`);
  });
  if (lines.length && !prompt.includes('\u53f0\u8bcd')) out.push(`${seg.id}: spoken cuts need 台词（图k中的…）：「…」 blocks`);
  for (const l of lines) if (!prompt.includes(l.line)) out.push(`${seg.id}: dialogue "${l.line}" must appear verbatim`);
  if (!prompt.includes('\u97f3\u9891\uff1a')) out.push(`${seg.id}: prompt needs an 音频： line (Wan 3.0 generates the sound with the picture)`);
  const accent = String(params.speechAccent || '').trim();
  if (accent && !prompt.includes(accent)) out.push(`${seg.id}: 音频 line must name the accent "${accent}" (params.speechAccent)`);
  out.push(...checkSpeechDirections(seg, prompt, lines, project, 'zh', sheetRefs));
  const outside = lines.reduce((p, l) => p.split(l.line).join(''), prompt);
  for (const n of names) if (outside.includes(n)) out.push(`${seg.id}: prompt contains the name "${n}" outside dialogue — identify people by @imagek`);
  if (prompt.length > 20000) out.push(`${seg.id}: prompt is ${prompt.length} chars, max 20,000`);
  return out;
}

function checkSeedancePrompt(seg, prompt, lines, names, params = {}, sheetCount = 0, project = {}, refs = []) {
  const out = [];
  const sheets = sheetsLike(params);
  const n = sheets ? sheetCount : seg.cuts.length;
  const imageNs = [...prompt.matchAll(/@image(\d+)/g)].map((m) => Number(m[1]));
  if (sheets) {
    for (let k = 1; k <= n; k++) if (!imageNs.includes(k)) out.push(`${seg.id}: @image${k} (a sheet this segment references) is never mentioned — say what it is`);
    for (const r of uniq(imageNs)) if (r > n) out.push(`${seg.id}: @image${r} but the segment references ${n} sheet(s)`);
    for (const sentence of seedanceAnchors(seg.cuts.length)) if (prompt.includes(sentence)) out.push(`${seg.id}: "${sentence}" is a keyframe anchor — in sheets mode the references are sheets, not frames`);
  } else {
    for (const sentence of seedanceAnchors(n)) if (!prompt.includes(sentence)) out.push(`${seg.id}: prompt must contain verbatim "${sentence}"`);
    for (const r of uniq(imageNs)) if (r > n) out.push(`${seg.id}: @image${r} but the segment has ${n} keyframe(s)`);
    // The anchors only name the first and the last; every keyframe in between needs its own state.
    for (let k = 1; k <= n; k++) if (!imageNs.includes(k)) out.push(`${seg.id}: @image${k} (keyframe ${k}) is never mentioned — say what that frame defines`);
  }
  for (const c of seg.cuts) if (c.camera && !prompt.toLowerCase().includes(String(c.camera).toLowerCase())) out.push(`${seg.id}: prompt must mention the camera move "${c.camera}"`);
  for (const l of lines) if (!prompt.includes(l.line)) out.push(`${seg.id}: dialogue "${l.line}" must appear verbatim`);
  out.push(...checkSpeechDirections(seg, prompt, lines, project, 'en', refs));
  const outsideLines = lines.reduce((p, l) => p.split(l.line).join(''), prompt);
  for (const nm of names) if (containsName(outsideLines, nm)) out.push(`${seg.id}: prompt contains the name "${nm}" — use a generic identity`);
  if (!isEnglish(outsideLines)) out.push(`${seg.id}: prompt must be English apart from dialogue`);
  if (prompt.length > 10000) out.push(`${seg.id}: prompt is ${prompt.length} chars, max 10,000`);
  return out;
}

// ── validation driver ───────────────────────────────────────────────────────

export function parseEpRange(text) {
  if (!text) return null;
  const out = new Set();
  for (const part of String(text).split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new Error(`bad --ep "${text}" (use 1, 1-3 or 1,3)`);
    const a = Number(m[1]), b = Number(m[2] ?? m[1]);
    for (let i = a; i <= b; i++) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}

export function makeContext(project, episodes, opts = {}) {
  const params = paramsOf(project);
  const map = new Map();
  const wanted = opts.eps ? new Set(opts.eps) : null;
  for (const [ep, data] of Object.entries(episodes || {})) {
    if (!wanted || wanted.has(Number(ep))) map.set(Number(ep), data);
  }
  return { project, params, episodes: map };
}

export function runGates(ctx, opts = {}) {
  const stage = opts.stage;
  const stages = stage ? STAGES.slice(0, STAGES.indexOf(stage) + 1) : STAGES;
  const only = opts.only ? new Set(opts.only) : null;
  const results = [];
  for (const g of GATES) {
    if (!stages.includes(g.stage)) continue;
    if (only && !only.has(g.stage)) continue;
    if (['script', 'storyboard'].includes(g.stage) && !ctx.episodes.size) {
      results.push({ id: g.id, stage: g.stage, label: g.label, skipped: 'no episode files', failures: [] });
      continue;
    }
    let findings;
    try {
      findings = g.run(ctx);
    } catch (err) {
      findings = [`gate crashed: ${err.message}`];
    }
    if (g.advisory) results.push({ id: g.id, stage: g.stage, label: g.label, advisory: true, failures: [], warnings: findings });
    else results.push({ id: g.id, stage: g.stage, label: g.label, failures: findings });
  }
  return results;
}

// ── seed ────────────────────────────────────────────────────────────────────

export function seedScript(project, ep) {
  const params = paramsOf(project);
  const outlineEp = (project.outline?.episodes || []).find((e) => Number(e.ep) === Number(ep));
  if (!outlineEp) throw new Error(`outline has no episode ${ep}`);
  const beats = beatsOfEpisode(project, ep);
  const prev = (project.outline?.episodes || []).find((e) => Number(e.ep) === Number(ep) - 1);
  // Everyone in this episode, with the speech rules the bible set for them — the writer reads these
  // at the point of writing instead of paging back to the character datasets.
  const speech = {};
  for (const id of outlineEp.characterIds || []) {
    const c = characterById(project, id);
    const sp = c?.bible?.speech || {};
    if (c) speech[id] = { name: displayName(project, id, ep), rhythm: sp.rhythm || '', silence: sp.silence || '', catchphrase: sp.catchphrase || '', forbiddenWords: sp.forbiddenWords || [], register: sp.register || '', voice: c.voice?.pace || '' };
  }
  const seeded = {
    ep: Number(ep),
    targetSeconds: Math.round(Number(params.minutesPerEpisode) * 60),
    // The episode design from the outline's 分集目录 — gated against it in the script stage.
    function: asList(outlineEp.function),
    task: isObject(outlineEp.task) ? { ...outlineEp.task } : { goal: '', obstacle: '', stake: '' },
    change: outlineEp.change || '',
    hookType: outlineEp.hookType || '',
    hook: '',
    cliff: outlineEp.hook || '',
    beatsClaimed: beats.map((b) => b.id),
    hookBeat: [1, 1],
    satisfactionBeat: null,
    scenes: [],
    seedNote: {
      synopsis: outlineEp.synopsis || '',
      openingHook: `write \`hook\` yourself: the concrete image, in motion, that opens the episode (on screen within the first ${params.hookWindow} beats and by ${params.hookSeconds} s). \`cliff\` is seeded from the outline's hook — the question that makes them tap the next episode`,
      suspense: outlineEp.suspense || '',
      satisfaction: isObject(outlineEp.satisfaction) ? { ...outlineEp.satisfaction } : { type: '', action: '' },
      register: params.register,
      guidelinePriorities: asList(project.outline?.guideline?.priorities),
      guidelineForbidden: asList(project.outline?.guideline?.forbidden),
      speech,
      dialogue: null,
      rhythm: `hook image by ${params.hookSeconds} s · a turn (new information / obstacle / counter / choice, \`turn: true\`) at least every ${params.turnSeconds} s · 爽点 (satisfactionBeat) on a visible action after the hook and before the cliff · no more than ${params.maxConsecutiveLines} lines in a row`,
      sceneIds: outlineEp.sceneIds || [],
      characterIds: outlineEp.characterIds || [],
      propIds: outlineEp.propIds || [],
      crowdPlan: outlineEp.crowdPlan || '',
      warnings: outlineEp.warnings || [],
      beats: beats.map((b) => ({ id: b.id, type: b.type, weight: b.weight || 'minor', setup: b.setup, payoff: b.payoff })),
      previousCliff: prev?.hook || '',
      budget: `${Math.round(Number(params.minutesPerEpisode) * 60)} s ≈ ${Math.round((Number(params.minutesPerEpisode) * 60) / 3.3)} beats; lines at ${params.charsPerSecond} chars/s, actions ${params.actionSeconds} s each`,
    },
    storyboard: { segments: [] },
    wji: { screenplayDatasetId: '', canvasId: '', shotFolderId: '', displayNodes: {} },
  };
  // The dialogue skill for everyone who speaks here — read while writing, not only in the review.
  const pseudo = { ep: Number(ep), scenes: [{ characters: outlineEp.characterIds || [], flow: [] }] };
  seeded.seedNote.dialogue = dialogueRefs(project, pseudo);
  return seeded;
}

export function seedStoryboard(project, episode) {
  const params = paramsOf(project);
  const seedScenes = (episode.scenes || []).map((sc, i) => ({
    sceneIndex: i + 1,
    sceneId: sc.sceneId,
    lighting: sc.lighting || '',
    characters: sc.characters || [],
    props: sc.props || [],
    beats: (sc.flow || []).map((b, k) => ({
      n: k + 1,
      kind: b.line !== undefined ? 'line' : 'action',
      seconds: round2(beatSeconds(b, params)),
      speaker: b.speaker,
      text: b.line !== undefined ? b.line : b.action,
    })),
  }));
  // The key scenes (the 爽点 scene, the cliff scene) get a visual-plan worksheet; every scene an axis hint.
  const key = keyScenes(episode);
  const visualPlans = key.map((si) => ({ sceneIndex: si, turn: '', alignment: '', pressure: '', progression: '', rhythm: '', landing: '', sound: '' }));
  seedScenes.forEach((sc) => {
    const pairs = [];
    const chars = sc.characters || [];
    for (let i = 0; i < chars.length; i++) for (let j = i + 1; j < chars.length; j++) pairs.push([chars[i], chars[j]]);
    sc.axisHint = pairs.length ? `declare segment.axis for ${pairs.map((p) => p.join(' ↔ ')).join(', ')}: who is screen-left, who is screen-right, which side the camera lives on` : 'single person — no axis needed';
  });
  return {
    ...episode,
    storyboard: { plan: { ...segmentPlan(project, episode), foregroundLevel: paramsOf(project).foregroundLevel }, seedScenes, visualPlans, segments: [] },
  };
}

/**
 * How the episode has to be cut up for THIS model. A segment is one video generation, so its length is
 * the provider's duration range — 15 s on minimax-h3-ref and the Seedance 2.0 pair, 30 s on
 * seedance-2.5-ref and wan-3.0-ref. The same 90-second episode is therefore 3 segments on one model and
 * 7 on another, and the split has to follow the model rather than the writer's instinct.
 * A segment never spans two scenes, so each scene is divided on its own.
 */
export function segmentPlan(project, episode) {
  const params = paramsOf(project);
  const mode = videoModel(params);
  const lo = params.minSegmentSeconds, hi = params.maxSegmentSeconds;
  const scenes = (episode.scenes || []).map((sc, i) => {
    const seconds = round2((sc.flow || []).reduce((sum, b) => sum + beatSeconds(b, params), 0));
    // As few generations as the model allows, then spread the seconds evenly so no segment is under the floor.
    const count = Math.max(1, Math.ceil(seconds / hi));
    const each = seconds / count;
    return {
      sceneIndex: i + 1,
      sceneId: sc.sceneId,
      seconds,
      segments: count,
      secondsPerSegment: round2(each),
      note: each < lo ? `under ${mode.model}'s ${lo} s floor — merge this scene with the next or lengthen it` : '',
    };
  });
  return {
    model: mode.model,
    segmentSeconds: [lo, hi],
    wholeSecondsOnly: true,
    duration: params.videoDuration,
    maxReferences: mode.maxRefs,
    episodeSeconds: round2(scenes.reduce((sum, sc) => sum + sc.seconds, 0)),
    segments: scenes.reduce((sum, sc) => sum + sc.segments, 0),
    scenes,
  };
}

/**
 * The text sent to the voice model: a parenthetical acting direction followed by the quoted line —
 * the Seed Audio 1.5 form (delivery in parentheses, the full spoken text in quotes). The
 * parenthetical is obeyed, not spoken, so it costs nothing in the sample's length.
 */
/**
 * The full prompt of one image node on the characters / scenes / props canvas, in the project's
 * image-prompt language: the headshot (1:1), the sheet (16:9; a character's references its headshot
 * as @image1), a scene's lighting variant and a prop's state (both reference the sheet as @image1).
 * The Operator pastes `prompt` and `negative` as they are — no hand-assembled prefixes.
 */
export function imagePrompt(project, id, asset) {
  const params = paramsOf(project);
  const kit = imagePromptKit(params);
  const zh = kit.zh;
  const c = characterById(project, id), sc = sceneById(project, id), pr = propById(project, id);
  const entity = c || sc || pr;
  if (!entity) throw new Error(`no character / scene / prop ${id}`);
  const img = entity.image || {};
  // the fixed phrases follow the script the prompts are written in (繁體 or 简体)
  const hant = zh && isHant(`${img.prompt || ''}${img.sheet || ''}`);
  const t = (phrase) => (hant ? hantPhrase(phrase) : phrase);
  const out = (prompt, ratio, from) => ({ entity: id, asset, lang: params.imagePromptLang, prompt, negative: String(img.negativePrompt || ''), ratio, from });
  const kind = asset || 'sheet';
  if (c) {
    if (kind === 'headshot') return out(zh ? `${img.prompt}${t('，正面干净人像，纯色中性背景')}` : `${img.prompt}, clean front-facing portrait, plain neutral background`, '1:1', null);
    if (kind === 'sheet') return out(`${zh ? t('@image1 是必须完全一致的脸——五官与发型相同。') : '@image1 is the face to match exactly — same features, same hairstyle. '}${img.sheet}`, '16:9', 'headshot');
    throw new Error(`a character has --asset headshot | sheet, not ${kind}`);
  }
  if (kind === 'sheet') return out(String(img.sheet || ''), '16:9', null);
  // The top-view sheet (top-view-plan.md): the same set photographed from straight above, so the
  // segment overlays can mark seats and cameras on the real furniture rather than on a diagram.
  if (sc && kind === 'topview') {
    return out(zh
      ? `${t('@image1 是同一个空间。从正上方垂直俯拍整个场景，像建筑俯视照片，没有透视倾斜，所有家具都在 @image1 中的位置。场景：')}${img.sheet || ''}${t('。空场景，没有任何人，照片写实')}`
      : `@image1 is this exact space. Photograph the same set from directly overhead: a straight-down 90-degree top view of the whole room, like an architectural overhead photo, no perspective tilt, every piece of furniture where @image1 has it. The set: ${img.sheet || ''}. Empty scene, no people, photoreal`, '16:9', 'sheet');
  }
  // Extra views (SCENE_VIEWS): the same set from the other side, or from high in a corner, so a shot
  // that looks that way is filmed in the designed room instead of one the video model invents.
  if (sc && kind.startsWith('view:')) {
    const view = kind.slice('view:'.length);
    if (!SCENE_VIEWS.includes(view)) throw new Error(`a scene view is one of ${SCENE_VIEWS.join(' / ')}, not ${view}`);
    if (!asList(sc.views).includes(view)) throw new Error(`${id} does not list "${view}" in views (${asList(sc.views).join(' / ') || 'none'})`);
    const en = {
      reverse: 'Show the same set from the opposite side: the camera stands at the far side of the room in @image1 and looks back toward where @image1 was taken from, so the wall, doorway and furniture behind that viewpoint are seen; what @image1 shows keeps its place, size and look, and what it does not show is designed to belong to the same room',
      high: 'Show the same set from a high angle: the camera is high in one top corner of the room looking down at about 45 degrees, the whole floor visible with every piece of furniture where @image1 has it, the walls, doors and windows in their places',
    }[view];
    const zhText = {
      reverse: '从反方向看同一个空间：机位在 @image1 的房间对面，回头看向 @image1 拍摄的位置，拍出那个视角背后的墙、门和家具；@image1 里已有的东西位置、大小和样子不变，它没拍到的部分按同一个房间设计',
      high: '从高角度看同一个空间：机位在房间一个上角，约45度向下俯拍，整个地面可见，每件家具都在 @image1 中的位置，墙、门、窗位置不变',
    }[view];
    return out(zh
      ? `${t('@image1 是同一个空间；结构、材质、状态与光线完全一致。')}${t(zhText)}${t(`。空场景，没有任何人，${kit.framePhrase}`)}`
      : `@image1 is this exact space; keep structure, materials, condition and lighting identical. ${en}. Empty scene, no people, ${kit.framePhrase}`, '16:9', 'sheet');
  }
  if (sc && kind.startsWith('lighting:')) {
    const state = kind.slice('lighting:'.length);
    const l = (sc.lighting || []).find((x) => x.state === state);
    if (!l) throw new Error(`${id} has no lighting state "${state}" (${(sc.lighting || []).map((x) => x.state).join(' / ')})`);
    return out(zh
      ? `${t('@image1 是同一个空间；结构、材质与状态完全一致，只改变光线：')}${l.prompt}${t(`。空场景，没有任何人，${kit.framePhrase}`)}`
      : `@image1 is this exact space; keep structure, materials and condition identical; change only the lighting: ${l.prompt}. Empty scene, no people, ${kit.framePhrase}`, '16:9', 'sheet');
  }
  if (pr && kind.startsWith('state:')) {
    const state = kind.slice('state:'.length);
    const st = (pr.states || []).find((x) => x.state === state);
    if (!st) throw new Error(`${id} has no state "${state}" (${(pr.states || []).map((x) => x.state).join(' / ')})`);
    return out(zh
      ? `${t('@image1 是要完全还原的同一件道具。')}${st.prompt}${t('。纯白背景，没有人，没有手')}`
      : `@image1 is the prop to reproduce exactly. ${st.prompt}, pure white background, no people, no hands`, '16:9', 'sheet');
  }
  // The scale picture: the sheet's prop again, at its real size against a hand or a familiar object.
  if (pr && kind === 'scale') {
    const ref = scaleRefOf(pr);
    if (ref === 'none') throw new Error(`${id} has scaleRef none (${pr.scale}) — set scaleRef hand or object to make a scale picture`);
    if (ref === 'object' && !String(pr.scaleObject || '').trim()) throw new Error(`${id}: scaleRef object needs scaleObject (a familiar object of known size: a coffee mug, a smartphone, an A4 sheet)`);
    const size = String(pr.size || '').trim();
    const phrase = kit.scalePhrase(pr.scale);
    if (ref === 'hand') {
      // The one picture of the prop that shows a hand: lift the hand ban from its negative prompt.
      const sep = zh ? '，' : ', ';
      const negative = String(img.negativePrompt || '').split(/[,，、;；]/).map((x) => x.trim()).filter((x) => x && !/(hand|finger|手)/i.test(x)).join(sep);
      return { ...out(zh
        ? `${t('@image1 是要完全还原的同一件道具。同一件道具按实际大小')}${size ? `（${size}）` : ''}${t(`拿在一只普通成年人的手里，${phrase}，手在手腕处出画，看得出它和手掌的大小比例，纯白背景，没有脸，没有身体，没有其他物件`)}`
        : `@image1 is the prop to reproduce exactly. The same prop at its real size${size ? ` (${size})` : ''}, ${phrase}, held in one plain hand cropped at the wrist, so its size against the palm and fingers reads at a glance; pure white background, no face, no body, nothing else`, '16:9', 'sheet'), negative };
    }
    return out(zh
      ? `${t('@image1 是要完全还原的同一件道具。同一件道具按实际大小')}${size ? `（${size}）` : ''}${t(`放在${pr.scaleObject}旁边作比例参照，${phrase}，两者并排在同一平面、同一距离，纯白背景，没有人，没有手`)}`
      : `@image1 is the prop to reproduce exactly. The same prop at its real size${size ? ` (${size})` : ''}, ${phrase}, standing beside ${pr.scaleObject} for scale, both on the same surface at the same distance from the camera; pure white background, no people, no hands`, '16:9', 'sheet');
  }
  throw new Error(sc ? `a scene has --asset sheet | lighting:<state> | view:reverse | view:high | topview` : `a prop has --asset sheet | state:<state> | scale`);
}

export function voiceSamplePrompt(character, params = {}) {
  const v = character?.voice || {};
  const pf = character?.profile || {};
  const sample = v.sample || {};
  const line = String(sample.line || '').trim();
  const bits = [];
  const who = [pf.ageRange, pf.gender].filter(Boolean).join('');
  if (who) bits.push(who);
  if (pf.identity) bits.push(String(pf.identity));
  const personality = (pf.personality || []).filter(Boolean).join('\u3001');
  if (personality) bits.push(`\u6027\u683c${personality}`);
  for (const key of ['timbre', 'pitch', 'pace', 'accent', 'emotion']) {
    if (v[key]) bits.push(String(v[key]).trim());
  }
  // `voice.accent` is the drama-language wording and wins; speechAccent only fills a gap.
  const accent = String(params.speechAccent || '').trim();
  if (accent && !v.accent) bits.push(accent);
  if (sample.direction) bits.push(`\u6b64\u523b${String(sample.direction).trim()}`);
  // Seed Audio will happily add a room, music and sfx; a timbre reference has to be a dry voice.
  bits.push('\u5e72\u58f0\uff0c\u65e0\u914d\u4e50\u65e0\u97f3\u6548');
  // Quote marks inside the direction get read aloud; the parenthetical is an instruction, not text.
  const brief = bits.join('\uff1b').replace(QUOTE_RE_G, '');
  // Seed Audio 1.5 rejects speech without the full line, and reads only what is quoted.
  const spoken = line ? `\u201c${line.replace(QUOTE_RE_G, '')}\u201d` : '';
  return brief ? `\uff08${brief}\uff09${spoken}` : spoken;
}

/** How long the voice model will take over the sample line (its speech rate, not the reading rate). */
export function voiceSampleSeconds(character, params) {
  return nonWhitespace(character?.voice?.sample?.line) / (Number(params.speechCharsPerSecond) || 2.4);
}

/** Sheets a segment needs, in reference order: environment [+ lighting state], each person (first appearance), each prop. */
export function segmentReferences(project, episode, seg) {
  const scene = (episode.scenes || [])[Number(seg.sceneIndex) - 1] || {};
  const sceneEntity = sceneById(project, scene.sceneId) || {};
  const params = paramsOf(project);
  const refs = [];
  // Optional per-segment image ref plan (Director Strategy B etc.) — pictures only; voices/video still appended below.
  if (Array.isArray(seg.refOverride) && seg.refOverride.length) {
    for (const r of seg.refOverride) {
      const pinned = { entity: r.entity, asset: r.asset || 'sheet' };
      const notTake = r.notTake ? ` \u2014 take only what it is for, not ${r.notTake}` : '';
      refs.push({
        entity: r.entity,
        asset: r.asset || 'sheet',
        why: r.why || `${r.entity}:${r.asset || 'sheet'}`,
        use: r.use || r.take || `${sheetUse(pinned, project)}${notTake}`,
        zh: r.zh || r.takeZh || sheetZh(pinned, project),
        role: r.role || null,
        kind: 'image',
        faceOf: r.faceOf || null,
      });
    }
  } else {
    refs.push({ entity: scene.sceneId, asset: 'sheet', role: 'environment', why: `environment: ${sceneEntity.name || scene.sceneId}${scene.lighting ? ` (${scene.lighting})` : ''}`, use: sheetUse({ entity: scene.sceneId, asset: 'sheet' }, project), zh: sheetZh({ entity: scene.sceneId, asset: 'sheet' }, project) });
    if (scene.lighting && sceneEntity.wji?.assets?.lighting?.[scene.lighting]) refs.push({ entity: scene.sceneId, asset: `lighting:${scene.lighting}`, role: 'lighting', why: `lighting state ${scene.lighting}`, use: sheetUse({ entity: scene.sceneId, asset: `lighting:${scene.lighting}` }, project), zh: sheetZh({ entity: scene.sceneId, asset: `lighting:${scene.lighting}` }, project) });
    // An extra view of the room for the cuts that look that way (reverse) or down on it (high).
    const views = [];
    for (const c of seg.cuts || []) { const v = cutView(c, sceneEntity); if (v && !views.includes(v) && sceneEntity.wji?.assets?.views?.[v]) views.push(v); }
    for (const v of views) refs.push({ entity: scene.sceneId, asset: `view:${v}`, role: 'view', why: `${v} view of ${sceneEntity.name || scene.sceneId}`, use: sheetUse({ entity: scene.sceneId, asset: `view:${v}` }, project), zh: sheetZh({ entity: scene.sceneId, asset: `view:${v}` }, project) });
    const seen = new Set();
    if (params.humanReferences !== false) for (const c of seg.cuts || []) for (const id of c.characters || []) if (!seen.has(id)) { seen.add(id); refs.push({ entity: id, asset: 'sheet', role: 'character', why: `face and clothes of ${characterById(project, id)?.name || id}`, use: sheetUse({ entity: id, asset: 'sheet' }, project), zh: sheetZh({ entity: id, asset: 'sheet' }, project) }); }
    for (const c of seg.cuts || []) for (const id of c.props || []) if (!seen.has(id)) {
      seen.add(id);
      const pr = propById(project, id);
      refs.push({ entity: id, asset: 'sheet', role: 'prop', why: `prop ${pr?.name || id}`, use: sheetUse({ entity: id, asset: 'sheet' }, project), zh: sheetZh({ entity: id, asset: 'sheet' }, project) });
      // Its scale picture, once made: the sheet alone on white gives the clip no size to go by.
      if (pr && scaleRefOf(pr) !== 'none' && pr.wji?.assets?.scale) refs.push({ entity: id, asset: 'scale', role: 'scale', why: `real size of ${pr.name || id}`, use: sheetUse({ entity: id, asset: 'scale' }, project), zh: sheetZh({ entity: id, asset: 'scale' }, project) });
    }
    refs.forEach((r) => (r.kind = 'image'));
  }
  // The top-view overlay goes last among the pictures; its legend is written once the labels exist.
  if (params.topView === 'on' && sheetsLike(params) && isObject(seg.topView)) {
    refs.push({ entity: seg.id, asset: 'topview', role: 'layout', kind: 'image', why: `top-view plan of ${seg.id}` });
  }
  // Storyboard mode: one sketch grid per segment, after the sheets — it pins composition only.
  if (params.references === 'storyboard') {
    refs.push({ entity: seg.id, asset: 'storyboard', role: 'storyboard', kind: 'image', why: `storyboard grid of ${seg.id}` });
  }
  // The clip before this one, when the project asks for it: the cheapest continuity there is — the
  // model sees what the last generation actually produced, not a description of it.
  // Extend: the previous clip is the source this segment continues (and replaces `previous`).
  const extendFrom = extendSource(project, episode, seg);
  if (extendFrom) {
    refs.push({ entity: extendFrom.id, asset: 'video', kind: 'video', role: 'extend', why: `the clip this one extends (${extendFrom.id})` });
  } else if (params.videoReferences === 'previous') {
    const all = episode.storyboard?.segments || [];
    const at = all.findIndex((x) => x.id === seg.id);
    const prev = at > 0 ? all[at - 1] : null;
    if (prev) refs.push({ entity: prev.id, asset: 'video', kind: 'video', why: `the clip before this one (${prev.id})` });
  }
  // The voice of everyone who SPEAKS in this segment: an audio reference, so the clip is read in the
  // timbre the character bible fixed rather than whatever the video model invents per segment.
  if (params.voiceSamples !== false) {
    const speakers = [];
    for (const c of seg.cuts || []) {
      for (const l of claimedLines(scene, [c])) if (!speakers.includes(l.speaker)) speakers.push(l.speaker);
    }
    for (const id of speakers) {
      const ch = characterById(project, id);
      if (!ch) continue;
      refs.push({ entity: id, asset: 'voice', kind: 'audio', why: `voice of ${ch.name || id}` });
    }
  }
  // WJI numbers connected references PER TYPE, in connection order — @image1…, @video1…, @audio1…
  // (frontend referenceOrder.ts) — so the voices restart at 1 rather than continuing the images.
  const next = { image: 0, video: 0, audio: 0 };
  refs.forEach((r) => (r.label = `@${r.kind}${(next[r.kind] += 1)}`));
  // A voice is only useful if the prompt says WHOSE it is — by their sheet label when one is
  // connected, otherwise by their name-free identity.
  // Only in sheets mode do the @imageN labels belong to the sheets; in keyframes mode they are the
  // keyframes, so a voice must be tied to its person by description instead.
  const topRef = refs.find((r) => r.asset === 'topview' && r.role === 'layout');
  if (topRef) {
    const sheetLabel = new Map(refs.filter((r) => r.kind === 'image' && r.role === 'character').map((r) => [r.entity, r.label]));
    const dots = topViewPeople(seg).map((id, k) => ({ id, color: TOP_VIEW_COLORS[k % TOP_VIEW_COLORS.length] }));
    const whoEn = (id) => sheetLabel.get(id) || identityOf(characterById(project, id));
    const whoZh = (id) => (sheetLabel.get(id) ? `${sheetLabel.get(id)}中人物` : (characterById(project, id)?.profile?.identity || identityOf(characterById(project, id))));
    topRef.use = `a photo of this same room taken from directly above, with markers drawn on it, and it alone decides where everyone sits and where each camera stands: ${dots.map((d) => `the ${d.color.en} dot is ${whoEn(d.id)}`).join(', ')}; each dot's arrow is the way that person faces; each numbered black box is the camera for that shot and its white wedge is exactly what that camera sees. Follow it for every position and camera angle; never show the overhead view, its dots, arrows, labels or numbers`;
    topRef.zh = `同一个空间的正上方俯拍照片，上面画了标记，人物站位与机位只看它：${dots.map((d) => `${d.color.zh}点是${whoZh(d.id)}`).join('，')}；点上的箭头是此人面朝的方向；带编号的黑框是该镜头的机位，白色扇形就是那台机看到的范围。所有站位和机位都照它；画面里绝不出现这张俯视图、它的点、箭头、文字或编号`;
  }
  const boardRef = refs.find((r) => r.asset === 'storyboard' && r.role === 'storyboard');
  if (boardRef) {
    const g = storyboardGrid((seg.cuts || []).length, params.ratio);
    const n = g.panels;
    if (params.storyboardStyle === 'photo') {
      boardRef.use = n === 1
        ? `the storyboard frame of this shot — follow its framing, shot size, camera angle, where each person stands and faces, its light and its colour; faces, hair, clothes, the room and the props stay exactly as the other pictures show them, never as this frame redraws them`
        : `the storyboard of this segment, ${n} film frames in a ${g.cols} × ${g.rows} grid read left to right, top to bottom — panel k is Shot k: follow each panel's framing, shot size, camera angle, where each person stands and faces, its light and its colour; faces, hair, clothes, the room and the props stay exactly as the other pictures show them, never as a panel redraws them; never show the grid, its gutters or two frames at once — every shot is one full frame`;
      boardRef.zh = n === 1
        ? `这个镜头的分镜画面：照它的构图、景别、机位角度、人物站位朝向、光线和色调；面容、发型、服装、场景和道具都以其他参考图为准，不要照这张图的重画`
        : `本段的分镜，${n} 格电影画面，${g.cols} 列 × ${g.rows} 行，从左到右、从上到下读——第 k 格就是镜头k：照每格的构图、景别、机位角度、人物站位朝向、光线和色调；面容、发型、服装、场景和道具都以其他参考图为准，不要照格子里的重画；画面里绝不出现网格、格间白边或同时两个画面——每个镜头都是一个完整画面`;
    } else boardRef.use = n === 1
      ? `a rough pencil storyboard sketch of this shot — follow only its framing, shot size, camera angle and where each person stands and faces; take faces, hair, clothes, the room, the light and the props from the other pictures, never its sketch lines, grey tones, paper or border`
      : `a rough pencil storyboard of this segment, ${n} panels in a ${g.cols} × ${g.rows} grid read left to right, top to bottom — panel k is Shot k: follow only each panel's framing, shot size, camera angle and where each person stands and faces; take faces, hair, clothes, the room, the light and the props from the other pictures, never its sketch lines, grey tones, panel borders or the grid itself — every shot is one full frame`;
    if (params.storyboardStyle !== 'photo') boardRef.zh = n === 1
      ? `这个镜头的铅笔分镜草图：只照它的构图、景别、机位角度和人物站位朝向；面容、发型、服装、场景、光线和道具都看其他参考图，不要照它的线条、灰调、纸面或边框`
      : `本段的铅笔分镜，${n} 格，${g.cols} 列 × ${g.rows} 行，从左到右、从上到下读——第 k 格就是镜头k：只照每格的构图、景别、机位角度和人物站位朝向；面容、发型、服装、场景、光线和道具都看其他参考图，不要照它的线条、灰调、格子边框或网格本身——每个镜头都是一个完整画面`;
  }
  // Blocked faces: the grey box is a placeholder, not something to film.
  if (boardRef && params.storyboardFaces === 'block') {
    boardRef.use += `; every face in it is hidden under a grey box — that box is only a placeholder for the face in that person's character sheet; never show a grey box or a hidden face`;
    boardRef.zh += `；图中每张脸都被灰色方块遮住——方块只是占位，脸照该人物的三视图；画面里绝不出现灰色方块或被遮住的脸`;
  }
  for (const r of refs) {
    if (r.kind !== 'video') continue;
    if (r.role === 'extend') {
      r.use = 'the source video to extend forward — the clip right before this one in the same scene';
      r.zh = '要向后延长的源视频——同一场戏的上一段';
      continue;
    }
    r.use = `the clip immediately before this one — continue its look, wardrobe, lighting and camera language, and pick up where it left off; do not repeat its action`;
    r.zh = `\u4e0a\u4e00\u6bb5\u7684\u6210\u7247\uff0c\u5ef6\u7eed\u5b83\u7684\u8d28\u611f\u3001\u670d\u88c5\u3001\u5149\u7ebf\u4e0e\u955c\u5934\u8bed\u8a00\uff0c\u63a5\u7740\u5b83\u5f80\u4e0b\u6f14\uff0c\u4e0d\u8981\u91cd\u590d\u5b83\u7684\u52a8\u4f5c`;
  }
  const sheetOf = sheetsLike(params)
    ? (() => {
        const m = new Map();
        for (const r of refs.filter((x) => x.kind === 'image')) {
          const who = r.faceOf || (r.asset === 'sheet' || r.asset === 'headshot' ? r.entity : null);
          if (who && !m.has(who)) m.set(who, r.label);
        }
        // Prefer explicit headshot / faceOf over later body sheets
        for (const r of refs.filter((x) => x.kind === 'image' && (x.asset === 'headshot' || x.faceOf))) {
          const who = r.faceOf || r.entity;
          m.set(who, r.label);
        }
        return m;
      })()
    : new Map();
  for (const r of refs) {
    if (r.kind !== 'audio') continue;
    const ch = characterById(project, r.entity);
    const who = sheetOf.get(r.entity) ? `the person in ${sheetOf.get(r.entity)}` : identityOf(ch);
    // The Chinese legend uses the drama-language identity — an English phrase inside a wan prompt
    // is both ugly and one more thing for the content filter to chew on.
    const whoZh = sheetOf.get(r.entity) ? `${sheetOf.get(r.entity)}\u4e2d\u4eba\u7269` : (ch?.profile?.identity || identityOf(ch));
    r.use = `the voice of ${who} — speak their lines in it, matching its timbre, pitch, pace and accent`;
    r.zh = `${whoZh}\u7684\u58f0\u7ebf\uff0c\u53f0\u8bcd\u7528\u8fd9\u4e2a\u58f0\u97f3\u8bf4`;
  }
  return refs;
}

/** Just the picture references — what `@imageN` counts, whatever else is connected. */
export function imageReferences(project, episode, seg) {
  return segmentReferences(project, episode, seg).filter((r) => r.kind === 'image');
}

/** The voice references, in `@audioN` order. */
export function audioReferences(project, episode, seg) {
  return segmentReferences(project, episode, seg).filter((r) => r.kind === 'audio');
}

/** The clip references, in `@videoN` order. */
export function videoReferences(project, episode, seg) {
  return segmentReferences(project, episode, seg).filter((r) => r.kind === 'video');
}

// \u2500\u2500 prompt skeleton ─────────────────────────────────────────────────────────

export function promptSkeleton(project, episode, segmentId) {
  const params = paramsOf(project);
  const seg = (episode.storyboard?.segments || []).find((s) => s.id === segmentId);
  if (!seg) throw new Error(`no segment ${segmentId} in E${pad2(episode.ep)}`);
  const scene = (episode.scenes || [])[Number(seg.sceneIndex) - 1];
  if (!scene) throw new Error(`${segmentId}: sceneIndex ${seg.sceneIndex} does not exist`);
  const cuts = seg.cuts || [];
  const starts = cutStarts(cuts);
  const tag = langTag(project.lang);
  const total = cuts.reduce((s, c) => s + (Number(c.seconds) || 0), 0);

  // A prompt never carries a name: the speaker is their reference label (sheets mode) or their
  // short generic identity, and it carries the delivery the character bible set for that voice.
  const allRefs = segmentReferences(project, episode, seg);
  const sheetLabels = new Map(allRefs.filter((r) => r.kind === 'image' && r.asset === 'sheet').map((r) => [r.entity, r.label]));
  const voiceLabels = new Map(allRefs.filter((r) => r.kind === 'audio').map((r) => [r.entity, r.label]));
  const promptLang = videoModel(params).promptLang;
  const described = new Set();
  const dialogue = cuts.map((c, k) => claimedLines(scene, [c]).map((l) => {
    const ch = characterById(project, l.speaker);
    const voice = voiceLabels.get(l.speaker);
    const sheet = sheetsLike(params) ? sheetLabels.get(l.speaker) : undefined;
    // The full voice description goes on this character's FIRST line in the segment; after that the
    // @audioN label carries it, and only the beat's own delivery is added. Repeating 60 characters of
    // timbre on every line buys nothing and lengthens a prompt the content filter judges by length.
    const first = !described.has(l.speaker);
    described.add(l.speaker);
    // A line is attributed by the reference that carries the voice — that is what the model has to
    // read it in. The sheet label rides along so the picture and the voice are tied to one person.
    // VO has no character / no @audio: never fall through identityOf(null) → "the person in this shot"
    // (that wrongly lip-syncs the line onto whoever is on camera).
    const who = l.speaker === 'VO'
      ? 'an off-screen booth-edge friend voiceover'
      : ([voice, sheet].filter(Boolean).join(' / ') || identityOf(ch));
    return {
      ...l,
      cut: k + 1,
      name: ch?.name || l.speaker,
      speakerRef: who,
      voiceRef: voice,
      // The beat's own `delivery` is script prose in the drama's language; it only goes into a prompt
      // written in that language. An English prompt carries the character's English videoDirection,
      // and the author adds a per-line acting note in English if they want one.
      direction: speechDirection(ch, l.delivery, first ? promptLang : (promptLang === 'zh' ? 'zh-note' : null)),
    };
  }));

  const mode = videoModel(params);
  const preset = STYLE_PRESETS[params.style] || STYLE_PRESETS.realistic;
  const cine = cinematographyOf(params);
  const lookOf = () => [preset.videoPhrase, cine?.videoPhrase, params.lookPhrase].filter(Boolean).join(', ');
  // A segment says how it is cut — fight, 打脸, comedy — in every mode (the motion is the video's, not the keyframes').
  const cutLines = grammarLines(seg, params, 'en');
  const actionLine = cutLines.length ? [...cutLines, ''] : [];
  const accent = String(params.speechAccent || '').trim();
  const sound = isObject(seg.sound) ? seg.sound : {};
  // `post: true` sfx (stingers, risers, whooshes — sound design outside the story world) are made over
  // the edit, never in the clip; in `post` mode the music is too, so the clip is told there is none.
  const sfxOf = (k) => asList(sound.sfx).filter((x) => x?.post !== true && Number(x?.cut) === k + 1).map((x) => String(x.event)).join('; ');
  const clipMusic = params.audioTrack === 'post' ? '' : musicOf(sound).intent;
  // Who else is on screen while `speaker` has a line: the H3 idiom keeps the lip-sync off them.
  // In keyframes mode the @imageN labels are frames, so a person is named by identity instead.
  const framingLabels = characterLabels(allRefs);
  const whoOf = (id) => framingLabels.get(id) || identityOf(characterById(project, id));
  const framingLang = videoModel(params).promptLang === 'zh' ? 'zh' : 'en';
  const idleOf = (c) => (sheetsLike(params) ? idleSentence(c, whoOf, framingLang) : '');
  const framingOf = (c) => (sheetsLike(params) ? shotFraming(c, seg, whoOf, framingLang) : '');
  // Top-view plan: every shot names the camera mark it is shot from (gated verbatim by `top-view`).
  const topLabel = allRefs.find((r) => r.asset === 'topview' && r.role === 'layout')?.label;
  const topViewOf0 = (k, lang = framingLang) => (topLabel ? `${topViewCameraPhrase(k + 1, topLabel, lang)}${lang === 'zh' ? '；' : '. '}` : '');
  // Storyboard mode: every shot names the panel it is composed from (gated verbatim by `storyboard-panels`).
  const boardLabel = allRefs.find((r) => r.asset === 'storyboard' && r.role === 'storyboard')?.label;
  const panelOf = (k, lang = framingLang) => (boardLabel ? `${storyboardPanelPhrase(k + 1, boardLabel, lang)}${lang === 'zh' ? '；' : '. '}` : '');
  // Scene views: a cut that faces the reverse side of the room, or looks down on it, names its view.
  const sceneOfSeg = sceneById(project, scene.sceneId) || {};
  const viewLabels = new Map(allRefs.filter((r) => r.kind === 'image' && r.role === 'view').map((r) => [String(r.asset).slice('view:'.length), r.label]));
  const viewOf = (k, lang = framingLang) => {
    const v = cutView(cuts[k], sceneOfSeg);
    const label = sheetsLike(params) && v && viewLabels.get(v);
    if (!label) return '';
    if (lang === 'zh') return v === 'reverse' ? `朝房间反方向拍，背景照 ${label}；` : `高角度俯拍，空间照 ${label}；`;
    return v === 'reverse' ? `Facing the reverse side of the room, its background as in ${label}. ` : `From high above the floor, the space as in ${label}. `;
  };
  const topViewOf = (k, lang = framingLang) => `${topViewOf0(k, lang)}${panelOf(k, lang)}${viewOf(k, lang)}`;
  // Keyframes mode: the picture already holds everyone, but the clip still loses a figure the text
  // never mentions, so the shot counts them too (by identity — the @imageN labels are frames).
  const rosterOf = (c) => { const r = rosterPhrase(c, whoOf, framingLang, cutInstant(cuts, cuts.indexOf(c))); return r ? `${r} ` : ''; };
  const sidesOf = () => {
    const axis = isObject(seg.axis) ? seg.axis : null;
    if (!sheetsLike(params) || !axis?.screenLeft || !axis?.screenRight || cuts.some((c) => c.axisSide === 'cross')) return [];
    return [sidesLine(axis, whoOf, framingLang)];
  };
  const othersOnScreen = (c, speaker) => (c.characters || []).filter((id) => id !== speaker && id !== c.ots).map((id) => (sheetsLike(params) && sheetLabels.get(id) ? `the person in ${sheetLabels.get(id)}` : identityOf(characterById(project, id))));
  // A prop on screen is bound by its label INSIDE that shot — a prop named only in the legend is a
  // prop the model designs itself the moment it appears. Same rule people already had.
  const scaleLabels = new Map(allRefs.filter((r) => r.kind === 'image' && r.role === 'scale').map((r) => [r.entity, r.label]));
  const propOf = (c, lang = 'en') => (c.props || []).filter((id) => sheetLabels.get(id))
    .map((id) => {
      const label = sheetLabels.get(id), size = scaleLabels.get(id);
      if (lang === 'zh') return `道具严格照 ${label}${size ? `，大小照 ${size}` : ''}；`;
      return `the prop is ${label}, reproduced exactly${size ? `, at the size ${size} shows` : ''}; `;
    }).join('');
  // The environment is one picture for the whole segment: say once that it does not change, so the
  // model does not re-invent the room between shots.
  const sceneLine = (lang = 'en') => {
    const label = sheetLabels.get(scene?.sceneId);
    if (!label || !sheetsLike(params)) return '';
    return lang === 'zh'
      ? `整段都在 ${label} 的空间里：布局、材质与旧痕不变，不要重新设计场景。`
      : `Every shot stays inside ${label} \u2014 its layout, materials and wear do not change; do not redesign the room.`;
  };
  let video;
  if (mode.family === 'h3') {
    const sheets = sheetsLike(params);
    const shots = cuts.map((c, k) => {
      // Every line names who else is on screen and keeps their lips closed — measured on H3: without
      // it the lip-sync lands on the more visible face.
      const d = dialogue[k].map((l) => {
        const others = othersOnScreen(c, l.speaker);
        return `${l.speakerRef}${l.direction ? `, ${l.direction},` : ''} says <d>[${tag}] ${l.line}</d>${others.length ? ` while ${others.join(' and ')} ${others.length > 1 ? 'do' : 'does'} not speak, ${LIPS_CLOSED}` : ''}`;
      }).join(' ');
      const lips = '';
      const head = k === 0 ? `[Shot 1] ` : `[Shot ${k + 1}] At ${timestamp(starts[k])}, `;
      // In sheets mode the cut's own `frame` goes into the prompt and already carries the lens, the
      // light and the foreground (gated there), so only the shot size and camera move are added.
      const body = sheets
        ? `${topViewOf(k)}${framingOf(c)}${videoShotFrame(c, params)} ${SIZES[c.size] || c.size}, ${c.camera}. ${propOf(c, framingLang)}`
        : `… anchor on @image${k + 1} · ${rosterOf(c)}${SIZES[c.size] || c.size}, ${c.camera}, ${cameraPhrase(c, params)}. ${lightPhrase(c)}.${foregroundPhrase(c)}`;
      return `${head}${body} ${motionSentence(c)} ${idleOf(c)}${cameraClause(c)} ${d}${lips}`.replace(/\s+/g, ' ').trim();
    });
    // Keyframes are aligned by the alignment line; the voices are named either way.
    const voiceLegend = allRefs.filter((r) => r.kind !== 'image').map((r) => `${r.label} is ${r.use}.`);
    const lead = sheets
      ? [...allRefs.map((r) => `${r.label} is ${r.use}.`), ...[sceneLine(framingLang)].filter(Boolean), ...sidesOf()]
      : [h3AlignmentLine(cuts), ...voiceLegend];
    const look = sheets ? [`Look: ${lookOf()}. ${cameraPackageLine(params)}`, ''] : [];
    const soundscape = [sound.ambience || '…', ...cuts.map((c, k) => (sfxOf(k) ? `at [Shot ${k + 1}] ${sfxOf(k)}` : '')).filter(Boolean)].join('; ');
    video = [...lead, '', ...look, ...actionLine, 'integrated_multimodal_description:', ...shots, '', `overall_soundscape: ${soundscape}.${accent && dialogue.flat().length ? ` All dialogue in ${accent}.` : ''}${params.subtitles ? '' : ` ${NO_SUBTITLES.en[0].toUpperCase()}${NO_SUBTITLES.en.slice(1)}.`}`, '', `non_diegetic_music: ${clipMusic || 'N/A'}`].join('\n');
  } else if (mode.family === 'wan') {
    const blocks = cuts.map((c, k) => {
      const talk = dialogue[k].map((l) => `台词（${l.speakerRef}，${l.direction || '…'}）：「${l.line}」`);
      // Wan's prompt is Chinese: the lens and the light direction translate, the note and the
      // foreground are the author's English prose, so they are left as blanks to write in Chinese.
      const shot = `${cameraPhrase(c, params, 'zh')}。${LIGHT_DIRECTIONS_ZH[c.light?.direction] || '…'}，…。前景：${c.foreground ? '…（虚化）' : '无'}。`;
      return [`${wanShotHeader(cuts, k)}${sheetsLike(params) ? topViewOf(k, 'zh') : ''}${framingOf(c)}…${shot}${motionSentence(c, 'zh')}${idleOf(c)}${propOf(c, 'zh')}${cameraClause(c, 'zh')}`, ...talk].join('\n');
    });
    const sfxAll = cuts.map((c, k) => (sfxOf(k) ? `镜头${k + 1}：${sfxOf(k)}` : '')).filter(Boolean).join('；');
    video = [
      sheetsLike(params) ? wanSheetLegendLine(allRefs) : wanLegendLine(cuts, allRefs), ...[sceneLine('zh')].filter(Boolean), ...sidesOf(), '',
      ...blocks.flatMap((b) => [b, '']),
      ...(cine && sheetsLike(params) ? [`画面：${cine.videoPhraseZh}${params.lookPhraseZh ? `，${params.lookPhraseZh}` : ''}。`, ''] : []),
      ...(grammarLines(seg, params, 'zh').length ? [...grammarLines(seg, params, 'zh'), ''] : []),
      `音频：对白为${accent || '…'}，环境音${sound.ambience || '…'}${sfxAll ? `；${sfxAll}` : ''}${clipMusic ? `；配乐：${clipMusic}` : params.audioTrack === 'post' ? '；无配乐' : ''}。${params.subtitles ? '' : `${NO_SUBTITLES.zh}。`}`,
    ].join('\n');
  } else if (sheetsLike(params)) {
    const legend = [...allRefs.map((r) => `${r.label} is ${r.use}.`), ...[sceneLine(framingLang)].filter(Boolean), ...sidesOf()];
    const shots = cuts.map((c, k) => {
      const talk = dialogue[k].map((l) => {
        const base = `${l.speakerRef}${l.direction ? `, ${l.direction},` : ''} says: ${l.line}`;
        // VO is off-screen: keep every on-screen mouth closed so the cheer never lands on the visible face.
        if (l.speaker !== 'VO') return base;
        const others = othersOnScreen(c, l.speaker);
        if (!others.length) return base;
        return `${base} while ${others.join(' and ')} ${others.length > 1 ? 'do' : 'does'} not speak, ${LIPS_CLOSED}`;
      }).join(' ');
      // The frame already carries the lens, the light and the foreground — do not repeat them.
      return `Shot ${k + 1} (${starts[k].toFixed(1)}–${(starts[k] + Number(c.seconds)).toFixed(1)} s, ${SIZES[c.size] || c.size}, ${c.camera}): ${topViewOf(k)}${framingOf(c)}${videoShotFrame(c, params)} ${motionSentence(c)} ${idleOf(c)}${propOf(c, framingLang)}${cameraClause(c)} ${talk}`.replace(/\s+/g, ' ').trim();
    });
    const sfxAll = cuts.map((c, k) => (sfxOf(k) ? `shot ${k + 1}: ${sfxOf(k)}` : '')).filter(Boolean).join('; ');
    const extendLabel = allRefs.find((r) => r.role === 'extend')?.label;
    const ext = extendLabel ? extendLines(extendLabel) : null;
    video = [...legend, ...(ext ? ['', ext.open] : []), '', ...shots, '', ...actionLine, ...(ext ? [ext.close] : []), `Look: ${lookOf()}. ${cameraPackageLine(params)}${ext ? '' : ' Maintain continuity in character identities, clothing, prop ownership, scene layout and the camera axis across every shot.'}`, `Sound: ${sound.ambience || '…'}${sfxAll ? `; ${sfxAll}` : ''}.${accent && dialogue.flat().length ? ` All dialogue in ${accent}.` : ''}${clipMusic ? ` Music: ${clipMusic}.` : ' No music.'}${params.subtitles ? '' : ` ${NO_SUBTITLES.en[0].toUpperCase()}${NO_SUBTITLES.en.slice(1)}.`}`].join('\n');
  } else {
    const anchors = [...seedanceAnchors(cuts.length), ...allRefs.filter((r) => r.kind !== 'image').map((r) => `${r.label} is ${r.use}.`)];
    const shotOf = (c) => `${SIZES[c.size] || c.size}, ${c.camera}, ${cameraPhrase(c, params)}; ${lightPhrase(c)}${foregroundPhrase(c)}`;
    const states = cuts.map((c, k) => (k === 0 ? `This first frame defines … (${shotOf(c)}).` : k === cuts.length - 1 && cuts.length >= 2 ? `This last frame defines … (${shotOf(c)}).` : `@image${k + 1} defines keyframe ${k + 1}: … (${shotOf(c)}).`));
    const script = cuts.map((c, k) => {
      const talk = dialogue[k].map((l) => {
        const base = `${l.speakerRef}${l.direction ? `, ${l.direction},` : ''} says: ${l.line}`;
        if (l.speaker !== 'VO') return base;
        const others = othersOnScreen(c, l.speaker);
        if (!others.length) return base;
        return `${base} while ${others.join(' and ')} ${others.length > 1 ? 'do' : 'does'} not speak, ${LIPS_CLOSED}`;
      }).join(' ');
      return `From @image${k + 1} (${starts[k].toFixed(1)}–${(starts[k] + Number(c.seconds)).toFixed(1)} s): ${rosterOf(c)}${motionSentence(c)} ${propOf(c, framingLang)}${cameraClause(c)} ${talk}`.replace(/\s+/g, ' ').trim();
    });
    const sfxAll = cuts.map((c, k) => (sfxOf(k) ? `from @image${k + 1}: ${sfxOf(k)}` : '')).filter(Boolean).join('; ');
    video = [...anchors, ...states, '', ...script, '', ...actionLine, 'Maintain continuity in character identities, clothing, prop ownership, scene layout and the camera axis.', `Sound: ${sound.ambience || '…'}${sfxAll ? `; ${sfxAll}` : ''}.${accent && dialogue.flat().length ? ` All dialogue in ${accent}.` : ''}${clipMusic ? ` Music: ${clipMusic}.` : ' No music.'}${params.subtitles ? '' : ` ${NO_SUBTITLES.en[0].toUpperCase()}${NO_SUBTITLES.en.slice(1)}.`}`].join('\n');
  }

  const sceneEntity = sceneById(project, scene.sceneId) || {};
  // A segment's refOverride can pin a look (C01:look:工作裝) or another asset for a person or prop;
  // the keyframes take the same picture the segment does, not the base sheet.
  const pinnedAsset = new Map((Array.isArray(seg.refOverride) ? seg.refOverride : [])
    .filter((r) => /^[CP]\d/.test(String(r.entity)) && r.asset && r.asset !== 'sheet' && (!r.faceOf || r.faceOf === r.entity))
    .map((r) => [r.entity, r.asset]));
  // The keyframe before the first one: the last keyframe of the previous segment, in the same scene.
  const allSegs = episode.storyboard?.segments || [];
  const prevSeg = allSegs[allSegs.findIndex((x) => x.id === seg.id) - 1];
  const prevSegLast = prevSeg && Number(prevSeg.sceneIndex) === Number(seg.sceneIndex) && (prevSeg.cuts || []).length
    ? `${prevSeg.id} f${prevSeg.cuts.length}` : null;
  const keyframes = sheetsLike(params) ? [] : cuts.map((c, k) => {
    // `why` is for people (may carry names); `use` goes into the prompt and must stay generic.
    const refs = [];
    refs.push({ entity: scene.sceneId, asset: 'sheet', why: `environment: ${sceneEntity.name || scene.sceneId}${scene.lighting ? ` (${scene.lighting})` : ''}`, use: 'the environment — match its layout, materials and wear exactly', zh: '环境，严格还原布局、材质与旧痕' });
    if (scene.lighting && sceneEntity.wji?.assets?.lighting?.[scene.lighting]) refs.push({ entity: scene.sceneId, asset: `lighting:${scene.lighting}`, why: `lighting state ${scene.lighting}`, use: 'the same environment in the lighting state to use', zh: '同一场景的光线状态' });
    const view = cutView(c, sceneEntity);
    if (view && sceneEntity.wji?.assets?.views?.[view]) refs.push({ entity: scene.sceneId, asset: `view:${view}`, role: 'view', why: `${view} view of ${sceneEntity.name || scene.sceneId}`, use: sheetUse({ entity: scene.sceneId, asset: `view:${view}` }, project), zh: sheetZh({ entity: scene.sceneId, asset: `view:${view}` }, project) });
    const instant = cutInstant(cuts, k);
    const many = (c.characters || []).length >= 2 && !c.ots;
    for (const id of c.characters || []) {
      // With two or more people, each sheet is tied to its place in the frame, so no sheet is left over.
      const place = many && c.placement?.[id] ? placementWords(c.placement[id]) : '';
      const where = many ? String(instant.positions?.[id] || '').trim() : '';
      const at = [place, where].filter(Boolean).join(', ');
      refs.push({ entity: id, asset: pinnedAsset.get(id) || 'sheet', role: 'character', why: `face and clothes of ${characterById(project, id)?.name || id}`, use: `the character sheet of ${at ? `the person ${at}` : 'one person in this frame'} — match face, hair and clothes exactly`, zh: '人物三视图，严格还原面容、发型与服装' });
    }
    for (const id of c.props || []) {
      const pr = propById(project, id);
      refs.push({ entity: id, asset: pinnedAsset.get(id) || 'sheet', role: 'prop', why: `prop ${pr?.name || id}`, use: `the prop to reproduce exactly${pr?.size ? `, real size ${pr.size}` : ''}`, zh: '需要严格还原的道具' });
      if (pr && scaleRefOf(pr) !== 'none' && pr.wji?.assets?.scale) refs.push({ entity: id, asset: 'scale', role: 'scale', why: `real size of ${pr.name || id}`, use: sheetUse({ entity: id, asset: 'scale' }, project), zh: sheetZh({ entity: id, asset: 'scale' }, project) });
    }
    // The keyframe before this one, last: it carries what the sheets cannot — this scene's people as
    // already drawn, the props where they lie, and where everyone stands.
    const prevName = params.keyframeChain === 'previous' ? (k > 0 ? `${seg.id} f${k}` : prevSegLast) : null;
    if (prevName) refs.push({ entity: prevName, asset: 'keyframe', role: 'previous', why: `the keyframe before (${prevName})`,
      use: 'the shot just before this one in the same scene — keep exactly the same people (faces, hair, clothes), the same room, the props where they lie and where everyone stands and faces; take continuity only, not its framing, its shot size or its camera angle — this shot is framed as written below', zh: '同一场戏的上一个镜头：人物（面容、发型、服装）、场景、道具位置和人物站位朝向保持一致；只取连贯性，不照它的构图、景别或机位' });
    refs.forEach((r, i) => (r.label = `@image${i + 1}`));
    const prefix = refs.map((r) => `${r.label} is ${r.use}`).join('; ');
    const labelOf = new Map(refs.filter((r) => r.role === 'character' && (c.characters || []).includes(r.entity)).map((r) => [r.entity, `the person in ${r.label}`]));
    const roster = rosterPhrase(c, (id) => labelOf.get(id) || id, 'en', instant);
    return { cut: k + 1, name: `${seg.id} f${k + 1}`, ratio: params.ratio, after: prevName || null, references: refs, prompt: `${prefix}. ${roster ? `${roster} ` : ''}${c.frame}` };
  });

  // Storyboard mode: one grid image for the whole segment, drawn from the same sheets the clip uses,
  // so the sketch puts the right number of people in the right places.
  let storyboard = null;
  if (params.references === 'storyboard') {
    const g = storyboardGrid(cuts.length, params.ratio);
    // A refOverride carries no role, so the kind is read off the entity id too. A lighting state is
    // left out: a sketch draws no light, and one less picture is one less thing to copy from.
    const kindOf = (r) => (r.faceOf || r.role === 'character' || /^C\d/.test(String(r.entity)) ? 'character'
      : r.role === 'prop' || /^P\d/.test(String(r.entity)) ? 'prop'
      : r.role === 'lighting' || String(r.asset).startsWith('lighting:') ? 'lighting' : 'room');
    const photo = params.storyboardStyle === 'photo';
    // A photo grid keeps the lighting state: its panels are lit, and the clip copies that light.
    const refs = allRefs.filter((r) => r.kind === 'image' && r.asset !== 'storyboard' && r.asset !== 'topview' && (photo || kindOf(r) !== 'lighting'))
      .map((r, i) => ({ entity: r.entity, asset: r.asset, why: r.why, label: `@image${i + 1}`,
        use: photo ? (kindOf(r) === 'character' ? (params.storyboardFaces === 'block' ? 'the character sheet of one person — match build, hair and clothes exactly; the face goes under a grey box' : 'the character sheet of one person — match face, hair and clothes exactly, and nothing else in it')
          : kindOf(r) === 'prop' ? 'the prop to reproduce exactly — only this object, not the surface it sits on'
          : kindOf(r) === 'lighting' ? 'the same room in the lighting to use — take only its light and colour, no person from it'
          : 'the environment — match its layout, materials and wear exactly; take no person from it')
        : kindOf(r) === 'character' ? `who one figure is — take only their build and the outline of hair and clothes, a few rough lines; never its face, shading or detail` : kindOf(r) === 'prop' ? 'the prop — take only its outline, a few rough lines; never its texture or detail' : 'the room — take only where the walls, doors, windows and main furniture are, as a few outline shapes; never its texture, light or detail' }));
    const whoLabel = new Map(refs.filter((r) => /^C\d/.test(String(r.entity))).map((r) => [r.entity, photo ? `the person in ${r.label}` : `the figure from ${r.label}`]));
    const panels = cuts.map((c, k) => {
      const roster = rosterPhrase(c, (id) => whoLabel.get(id) || identityOf(characterById(project, id)), 'en', cutInstant(cuts, k));
      // The frame's subject and staging only: the camera package, the light and the film-still tag are
      // photography, which a pencil sketch must not try to draw.
      // A photo panel keeps the whole frame — lens, light and foreground are what it is for.
      const staging = photo ? String(c.frame || '…').trim().replace(/\.$/, '')
        : String(c.frame || '…').split(/,?\s*shot on /i)[0].replace(/,?\s*\d+:\d+ (vertical|horizontal)?,?\s*cinematic film still\.?$/i, '').trim();
      return `Panel ${k + 1}: ${SIZES[c.size] || c.size}, ${c.camera}${c.angle ? `, ${c.angle} view` : ''}. ${roster ? `${roster} ` : ''}${staging}.`.replace(/\.\.$/, '.');
    });
    const prompt = [
      ...refs.map((r) => `${r.label} is ${r.use}.`),
      ...(photo ? [
        `A storyboard sheet: ${g.panels} film frame${g.panels > 1 ? 's' : ''} in a grid of ${g.cols} column${g.cols > 1 ? 's' : ''} by ${g.rows} row${g.rows > 1 ? 's' : ''}, read left to right, top to bottom; every panel is the same ${params.ratio} frame, separated by a thin white gutter${g.cols * g.rows > g.panels ? '; the leftover cells stay blank white' : ''}; no borders, numbers, captions or text.`,
        `Style: every panel is a finished ${(STYLE_PRESETS[params.style] || STYLE_PRESETS.realistic).framePhrase}${params.lookPhrase ? `, ${params.lookPhrase}` : ''} — one continuous scene, the same light, colour grade and lens look in every panel.`,
        params.storyboardFaces === 'block'
          ? `The same person looks identical in every panel — same hair and clothes as their sheet. ${STORYBOARD_FACE_BOX[0].toUpperCase()}${STORYBOARD_FACE_BOX.slice(1)}. The number of people in each panel is exactly the number named for it.`
          : `The same person looks identical in every panel — same face, hair and clothes as their sheet. The number of people in each panel is exactly the number named for it.`,
      ] : [
        `A storyboard sheet: ${g.panels} panel${g.panels > 1 ? 's' : ''} in a grid of ${g.cols} column${g.cols > 1 ? 's' : ''} by ${g.rows} row${g.rows > 1 ? 's' : ''}, read left to right, top to bottom; every panel is the same ${params.ratio} frame with a thin black border and a white gutter${g.cols * g.rows > g.panels ? '; the leftover cells stay blank white' : ''}.`,
        `Style: ${STORYBOARD_SKETCH}${params.storyboardFaces === 'block' ? `; ${STORYBOARD_FACE_BOX}` : ''}.`,
        `Each panel shows only the composition — shot size, camera angle, where each figure stands and faces, the main shapes of the room — like a director's quick thumbnail, not an illustration: no lighting, no mood, no faces. The number of figures in each panel is exactly the number named for it.`,
      ]),
      '',
      ...panels,
    ].join('\n');
    storyboard = { name: `${seg.id} storyboard`, style: photo ? 'photo' : 'sketch', faces: params.storyboardFaces, ratio: g.ratio, grid: g, references: refs, prompt };
  }

  const extendFrom = extendSource(project, episode, seg);
  return {
    segment: seg.id,
    storyboard,
    video: {
      model: mode.model, ratio: params.ratio,
      // Extend: the backend locks the ratio to the source clip and writes mp4 when asked.
      ...(extendFrom ? { taskMode: 'extend', extends: extendFrom.id, values: { taskMode: 'extend', outputFormat: 'mp4' } } : {}),
      duration: params.videoDuration === 'auto' ? null : total, plannedSeconds: total,
      resolution: videoResolutionFor(mode, params.videoResolution) || params.videoResolution,
      // keyframes (or sheets) first, then the voices — the order the video node must be connected in.
      references: [
        ...(sheetsLike(params) ? allRefs.filter((r) => r.kind === 'image').map((r) => (r.asset === 'storyboard' ? `${seg.id} storyboard` : `${r.entity}:${r.asset}`)) : keyframes.map((k) => k.name)),
        ...allRefs.filter((r) => r.kind === 'video').map((r) => `${r.entity}:${r.asset}`),
        ...allRefs.filter((r) => r.kind === 'audio').map((r) => `${r.entity}:${r.asset}`),
      ],
      prompt: video,
    },
    keyframes,
    dialogue: dialogue.flat(),
  };
}

// ── render (markdown for dataset content) ───────────────────────────────────

function mdTable(headers, rows) {
  const esc = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`)].join('\n');
}

export function renderOutline(project) {
  const o = project.outline || {};
  const params = paramsOf(project);
  const lines = [`# ${project.title} · 改编大纲`, '', `${params.episodes} 集 × ${params.minutesPerEpisode} 分钟 · ${params.genre} · ${params.adaptMode}${params.register ? ` · ${params.register}` : ''}`, '', `**核心**：${o.core || ''}`, ''];
  const block = (title, items, fmt) => {
    if (!(items || []).length) return;
    lines.push(`## ${title}`, '');
    for (const it of items) lines.push(`- ${fmt(it)}`);
    lines.push('');
  };
  block('保留', o.keep, (it) => `**${it.what}** — ${it.why}${it.evidence ? `（原文：${it.evidence}）` : ''}`);
  block('砍掉', o.cut, (it) => `**${it.what}** — ${it.why}`);
  if (o.cutNote) lines.push(`> ${o.cutNote}`, '');
  block('合并', o.merge, (it) => `**${it.what}** — ${it.why}`);
  if (o.mergeNote) lines.push(`> ${o.mergeNote}`, '');
  block('风险', o.risks, (it) => `**${it.what}** → ${it.plan}`);
  if (isObject(o.brief)) {
    const b = o.brief;
    lines.push('## 创作简报', '', mdTable(['项', '内容'], [
      ['一句话卖点', b.logline], ['目标观众', b.audience], ['核心爽点引擎', b.satisfactionEngine], ['最大钩子', b.mainHook],
      ['主角压力', b.protagonistPressure], ['反派压力', b.antagonistPressure], ['情感主线', b.emotionalLine], ['情绪承诺', b.promise],
    ]), '');
  }
  if (Array.isArray(o.structure) && o.structure.length) {
    lines.push('## 全剧结构', '', mdTable(['阶段', '集数', '创作任务', '爽点策略', '钩子策略'], o.structure.map((ph) => [PHASE_LABELS[ph.phase] || ph.phase, `第 ${(ph.episodes || [])[0]}–${(ph.episodes || [])[1]} 集`, ph.task, ph.satisfactionPlan, ph.hookPlan])), '');
  }
  if ((o.episodes || []).some((e) => e.function || e.task)) {
    lines.push('## 分集目录', '', mdTable(['集', '功能', '任务（目标／阻力／代价）', '改变', '爽点', '钩子'], (o.episodes || []).map((e) => [
      e.ep, asList(e.function).join('、'), e.task ? `${e.task.goal || ''}／${e.task.obstacle || ''}／${e.task.stake || ''}` : '', e.change || '',
      e.satisfaction ? `${e.satisfaction.type || ''}：${e.satisfaction.action || ''}` : '', e.hookType || '',
    ])), '');
  }
  lines.push('## 人物表', '', mdTable(['ID', '姓名', '档', '定位', '人物弧', '来源'], (project.characters || []).map((c) => [c.id, c.name, c.tier, c.role, c.arc || '', (c.from || []).join('、')])), '');
  lines.push('## 场景', '', mdTable(['ID', '场景', '主场景', '复用方案'], (project.scenes || []).map((s) => [s.id, s.name, s.primary ? '是' : '', s.variantOf ? `变体 ← ${s.variantOf}` : s.reusePlan || ''])), '');
  if ((project.props || []).length) lines.push('## 叙事道具', '', mdTable(['ID', '道具', '承载', '爽点'], project.props.map((p) => [p.id, p.name, p.function, (p.beatIds || []).join('、')])), '');
  lines.push('## 爽点表', '', mdTable(['ID', '集', '类型', '权重', '铺垫', '兑现'], (o.beats || []).map((b) => [b.id, b.episode, b.type, b.weight || 'minor', b.setup, b.payoff])), '');
  // The genre ledgers, when the drama has them.
  if (asList(o.paybacks).length) lines.push('## 复仇阶梯', '', mdTable(['集', '对象', '量级', '出手', '方式'], asList(o.paybacks).map((p) => [p.ep, characterById(project, p.target)?.name || p.target, p.scale, characterById(project, p.by)?.name || p.by, p.how || ''])), '');
  if (asList(o.romance).length) lines.push('## 感情里程碑', '', mdTable(['集', '里程碑', '至', '说明'], asList(o.romance).map((m) => [m.ep, m.milestone, m.until || '', m.note || ''])), '');
  if (asList(o.questions).length) lines.push('## 悬念问题', '', mdTable(['ID', '层级', '问题', '提出', '解答', '线索'], asList(o.questions).map((q) => [q.id, q.layer, q.question, q.openEp, q.answerEp || '', asList(q.clues).join('、')])), '');
  if (asList(o.clues).length) lines.push('## 线索账本', '', mdTable(['ID', '类型', '线索', '埋设', '回响', '排除'], asList(o.clues).map((c) => [c.id, c.kind, c.what, c.plantEp, asList(c.echoEps).join('、'), c.dismissedEp || ''])), '');
  if (asList(o.angst?.beats).length) lines.push('## 虐恋节拍', '', `结局 ${o.angst.ending || ''} · 转折 E${o.angst.turnEp || ''} · 离开 E${o.angst.exitEp || ''} · 和好 E${o.angst.reconcileEp || ''}`, '', mdTable(['集', '类型', '代价', '释放'], asList(o.angst.beats).map((b) => [b.ep, b.kind, b.cost || b.what || '', b.releaseEp || ''])), '');
  if (asList(o.secrets).length) lines.push('## 家族秘密', '', mdTable(['ID', '秘密', '观众知情', '埋设', '暗示', '揭开'], asList(o.secrets).map((x) => [x.id, x.content, x.audienceKnowsEp, x.plantEp, asList(x.hintEps).join('、'), x.revealEp])), '');
  if (asList(o.schemes).length) lines.push('## 计谋账本', '', mdTable(['ID', '主谋', '目标', '量级', '布局', '揭开', '结果'], asList(o.schemes).map((x) => [x.id, characterById(project, x.schemer)?.name || x.schemer, characterById(project, x.target)?.name || x.target, x.stakes, x.setupEp, x.revealEp, x.outcome])), '');
  if (asList(o.upgrades).length) lines.push('## 升级记录', '', mdTable(['集', '人物', '境界', '契机', '代价'], asList(o.upgrades).map((u) => [u.ep, characterById(project, u.char)?.name || u.char, u.to, u.cause, u.cost])), '');
  if (asList(o.worldRules).length) lines.push('## 世界规则', '', mdTable(['ID', '规则', '类型', '首次展示', '决定剧情'], asList(o.worldRules).map((r) => [r.id, r.rule, r.kind, r.shownEp, asList(r.decidesEps).join('、')])), '');
  if (asList(o.horrorRules).length) lines.push('## 规则', '', mdTable(['ID', '规则', '真伪', '展示', '触犯'], asList(o.horrorRules).map((r) => [r.id, r.text, r.isTrue === false ? '假' : '真', r.shownEp, r.brokenEp || ''])), '');
  if (asList(o.runningGags).length) lines.push('## 贯穿笑点', '', mdTable(['ID', '设定', '出现集数'], asList(o.runningGags).map((g) => [g.id, g.premise, asList(g.eps).join('、')])), '');
  lines.push('## 分集梗概', '');
  for (const e of o.episodes || []) {
    lines.push(`### 第 ${e.ep} 集`, '', e.synopsis || '', '', `- **钩子**：${e.hook || ''}`, `- **悬念**：${e.suspense || ''}`, `- 场景：${(e.sceneIds || []).join('、')} · 人物：${(e.characterIds || []).join('、')}${(e.propIds || []).length ? ` · 道具：${e.propIds.join('、')}` : ''}`);
    if (e.crowdPlan) lines.push(`- 同框方案：${e.crowdPlan}`);
    if ((e.warnings || []).length) lines.push(`- ⚠️ ${e.warnings.join('、')}`);
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * The 创作指引 — the top-level rule document of the drama, in the reference skill's shape. It is the
 * thing to re-read before writing any character, episode or storyboard, so it is its own dataset.
 */
export function renderGuideline(project) {
  const o = project.outline || {};
  const params = paramsOf(project);
  const b = isObject(o.brief) ? o.brief : {};
  const g = isObject(o.guideline) ? o.guideline : {};
  const lines = [`# 《${project.title}》创作指引`, '', '> 本文件是本短剧项目的最高创作指引。每次分析、创作、修改、续写、重写、格式检查或输出前，必须先阅读本文件，再阅读相关数据集。若本文件与单集临时想法冲突，除非用户明确更新创作指引，否则以创作指引为准。', ''];
  lines.push('## 1. 项目基本信息', '', mdTable(['项目', '内容'], [
    ['剧名', project.title], ['类型定位', params.genre], ['改编方式', params.adaptMode], ['语言与语体', `${langTag(project.lang)} · ${params.register || ''}${params.speechAccent ? `（${params.speechAccent}）` : ''}`],
    ['总集数', `${params.episodes} 集`], ['单集时长', `${params.minutesPerEpisode} 分钟（目标 ${Math.round(Number(params.minutesPerEpisode) * 60)} 秒，±${Math.round(params.tolerance * 100)}%）`],
    ['画幅与模型', `${params.ratio} · ${videoModel(params).model}${params.videoResolution ? ` ${params.videoResolution}` : ''} · ${params.style}`],
  ]), '');
  lines.push('## 2. 一句话卖点与核心观众承诺', '', `**一句话卖点**：${b.logline || ''}`, '', `**观众承诺**：${b.promise || ''}`, '', `**核心爽点引擎**：${b.satisfactionEngine || ''}`, '', `**最大钩子**：${b.mainHook || ''}`, '');
  lines.push('## 3. 风格、类型与语气规则', '', mdTable(['维度', '创作规则'], [
    ['整体风格', g.tone], ['情绪强度', g.emotionalIntensity], ['对白风格', g.dialogueStyle], ['视觉风格', g.visualStyle], ['禁忌', asList(g.forbidden).join('；')],
  ]), '');
  lines.push('## 4. 压力、情感线与制作边界', '', `**主角压力**：${b.protagonistPressure || ''}`, '', `**反派压力**：${b.antagonistPressure || ''}`, '', `**情感主线**：${b.emotionalLine || ''}`, '', `**制作边界**：${g.productionLimits || ''}`, '', `**单集节奏规格**：开头 ${params.hookSeconds} 秒内钩子画面上屏；每 ${params.turnSeconds} 秒一次推进（新信息／新阻碍／新反击／新选择）；每集一个由可见行动完成的爽点；结尾停在钩子上；对白不超过 ${params.maxLineChars} 字一口气，连续对白不超过 ${params.maxConsecutiveLines} 句。`, '');
  lines.push('## 5. 角色创作与人物连续性重点', '', mdTable(['角色', '剧情功能', 'Want vs Need', '核心矛盾', '声音与行为规则', '禁止偏离'], (project.characters || []).map((c) => {
    const bb = isObject(c.bible) ? c.bible : {};
    const sp = isObject(bb.speech) ? bb.speech : {};
    return [c.name, bb.function || '', bb.want || bb.need ? `${bb.want || ''}／${bb.need || ''}` : '', bb.contradiction || '', [sp.rhythm, sp.silence, bb.pressureResponse].filter(Boolean).join('；'), asList(bb.forbidden).join('；')];
  })), '', '角色详细资料以各人物数据集为准；如创作指引与人物圣经不一致，先更新其中一份。', '');
  if (Array.isArray(o.structure) && o.structure.length) {
    lines.push('## 6. 主线结构、阶段任务与分集策略', '', mdTable(['阶段', '集数范围', '创作任务', '爽点策略', '钩子策略'], o.structure.map((ph) => [PHASE_LABELS[ph.phase] || ph.phase, `第 ${(ph.episodes || [])[0]}–${(ph.episodes || [])[1]} 集`, ph.task, ph.satisfactionPlan, ph.hookPlan])), '');
  }
  const beats = o.beats || [];
  lines.push('## 7. 爽点、钩子与反转设计规则', '', `**核心爽点库**：${uniq(beats.map((x) => x.type)).join('、') || SATISFACTION_TYPES.join('、')}`, '', `**核心钩子库**：${uniq((o.episodes || []).map((e) => e.hookType).filter(Boolean)).join('、') || HOOK_TYPES.join('、')}`, '', '**反转规则**：反转必须改变权力关系、信息关系或情感关系；不能只靠一句台词宣布，要有可见行动、道具、证据或人物选择支撑。', '');
  const w = project.wji || {};
  lines.push('## 8. 参考数据集', '', mdTable(['数据集', '位置', '使用时机'], [
    ['故事大纲', w.outlineDatasetId ? `story/ · ${w.outlineDatasetId}` : 'story/ 大纲', '调整主线、阶段节奏、高潮或结局前必读'],
    ['人物圣经', 'character/ 每人一个数据集', '涉及角色语气、关系、动机、秘密、道具或弧线时必读'],
    ['场景与道具', 'location/ · prop/', '写分镜前确认锚点、光态与道具状态'],
    ['分集剧本', 'story/ E0N 剧本', '写作或修改任何一集前重读前后集的钩子与悬念'],
    ['分镜', 'shot/E0N/ 每段一个数据集', '生成前核对镜头职责、起止状态与提示词'],
  ]), '');
  lines.push('## 9. 本项目绝对要注意的重点', '', ...asList(g.priorities).map((x, i) => `${i + 1}. ${x}`), '');
  return lines.join('\n');
}

/**
 * The 创作自检 of one episode — the eight questions of the reference episode template, answered from
 * the same helpers the gates use, so a green episode scores 16/16 by construction.
 */
export function scriptSelfCheck(project, episode) {
  const params = paramsOf(project);
  const offsets = beatOffsets(episode, params);
  const total = offsets.length ? offsets[offsets.length - 1].end : 0;
  const find = (ref) => offsets.find((o) => Array.isArray(ref) && o.si === Number(ref[0]) && o.bi === Number(ref[1]));
  const hook = find(episode.hookBeat), sat = find(episode.satisfactionBeat);
  const points = turnPoints(episode, params);
  let worst = 0;
  for (let i = 1; i < points.length; i++) worst = Math.max(worst, points[i].at - points[i - 1].at);
  const ta = talkAndAction(episode);
  const task = isObject(episode.task) ? episode.task : {};
  const novel = (episode.scenes || []).some((sc) => (sc.flow || []).some((b) => b.action !== undefined && NOVELISTIC_WORDS.some((w) => String(b.action).includes(w))));
  const rows = [
    [`开头 ${params.hookSeconds} 秒是否有冲突、羞辱、危机、秘密或反转？`, !!hook && hook.start <= params.hookSeconds + 1e-9, hook ? `钩子画面在 ${round2(hook.start)} s` : '未标 hookBeat'],
    ['本集任务、阻力与代价是否清楚？', ['goal', 'obstacle', 'stake'].every((k) => String(task[k] || '').trim()), [task.goal, task.obstacle, task.stake].filter(Boolean).join('／')],
    [`中段是否每 ${params.turnSeconds} 秒有新信息、新阻碍、新反击或新选择？`, points.length >= 2 && worst <= params.turnSeconds + 1e-9, `最长间隔 ${round2(worst)} s（${points.map((p) => p.what).join(' → ')}）`],
    ['本集结束时主线是否有实质改变？', !!String(episode.change || '').trim(), episode.change || ''],
    ['是否有明确【爽点标记】？', !!sat && (!hook || sat.start > hook.start) && sat.end < total - 1e-9, sat ? `${round2(sat.start)} s` : '未标 satisfactionBeat'],
    ['结尾是否有明确【钩子标记】？', !!String(episode.cliff || '').trim() && !!episode.hookType, `${episode.hookType || ''}：${episode.cliff || ''}`],
    ['对白是否符合「谈话 + 行动」？', ta.longestLineRun <= params.maxConsecutiveLines && (ta.lines < 5 || ta.ratio >= params.minActionRatio), `${ta.actions} 动作 / ${ta.lines} 台词，最长连续 ${ta.longestLineRun} 句`],
    ['人物行为是否可拍摄，没有小说式心理描写？', !novel, novel ? '动作里有心理词' : ''],
    ...(params.dialogueReview === 'off' ? [] : [['对白是否已按语体 guide 逐句校对？', dialogueReviewDone(episode), dialogueReviewNote(episode)]]),
  ];
  return { rows, score: rows.filter((r) => r[1]).length * 2, max: rows.length * 2 };
}

/** True when every current line has a filled, applied review row. */
export function dialogueReviewDone(episode) {
  const rv = episode.dialogueReview;
  if (!isObject(rv) || !DIALOGUE_LEVELS.includes(rv.level)) return false;
  const byPos = new Map(asList(rv.rows).map((r) => [`${r.scene}:${r.beat}`, r]));
  return lineBeats(episode).every((l) => { const r = byPos.get(`${l.scene}:${l.beat}`); return r && r.revised === l.line && String(r.issue || '').trim() && String(r.note || '').trim(); });
}
function dialogueReviewNote(episode) {
  const rv = episode.dialogueReview;
  if (!isObject(rv)) return '未校对';
  const rows = asList(rv.rows);
  const changed = rows.filter((r) => r.revised !== r.original).length;
  return `${rv.level || '?'} · ${asList(rv.guides).join('、')} · 改 ${changed} / ${rows.length} 句`;
}

/** Every line beat of an episode, in order, with its scene / beat position (1-based). */
export function lineBeats(episode) {
  const out = [];
  (episode.scenes || []).forEach((sc, i) => (sc.flow || []).forEach((b, k) => {
    if (b.line !== undefined) out.push({ scene: i + 1, beat: k + 1, speaker: b.speaker, line: String(b.line), delivery: b.delivery || '' });
  }));
  return out;
}

/**
 * The dialogue skill per speaker of this episode: the 语体 (their bible's override, else the drama's),
 * the language guide to read, and — where a corpus exists — the `ref.mjs` query that pulls real
 * phrasing for someone of their age, so lines are drawn from the corpus instead of invented.
 */
export function dialogueRefs(project, episode, opts = {}) {
  const params = paramsOf(project);
  const dir = opts.skillDir !== undefined ? opts.skillDir : dialogueSkillDir();
  const root = dir || `<skills>/${DIALOGUE_SKILL}`;
  const ids = [];
  for (const l of lineBeats(episode)) if (l.speaker !== 'VO' && !ids.includes(l.speaker)) ids.push(l.speaker);
  if (!ids.length) for (const sc of episode.scenes || []) for (const id of sc.characters || []) if (!ids.includes(id)) ids.push(id);
  const speakers = ids.map((id) => {
    const ch = characterById(project, id);
    const register = normalizeRegister(ch?.bible?.speech?.register || params.register);
    const g = DIALOGUE_GUIDES[register];
    const age = corpusAge(parseAge(ch?.profile?.ageRange));
    const query = g?.corpus ? `node ${root}/scripts/ref.mjs --lang ${g.lang} list${age ? ` --age ${age}` : ''} --limit 30` : '';
    return { id, name: displayName(project, id, episode.ep), register, guide: g ? `${root}/references/${g.guide}` : '', lang: g?.lang || '', age: age || '', query };
  });
  const guides = [...new Set(speakers.map((x) => x.guide).filter(Boolean))];
  return {
    skill: DIALOGUE_SKILL,
    installed: !!dir,
    framework: `${root}/references/dialogue_revision_framework.md`,
    guides,
    speakers,
    rule: 'read the guide of every 语体 in this episode before writing a line; pull phrasing from each speaker\'s corpus query (`search <字>` for a word); never invent slang or particles; finish with the guide\'s 自检清单',
  };
}

/**
 * The 对白校对 record (`episode.dialogueReview`), seeded from the current lines. Rows already filled
 * for a line that has not changed since are kept, so a re-seed after editing the script only asks
 * for the lines that moved.
 */
export function seedDialogue(project, episode, opts = {}) {
  const refs = dialogueRefs(project, episode, opts);
  const prev = opts.force ? null : (isObject(episode.dialogueReview) ? episode.dialogueReview : null);
  const kept = new Map();
  for (const r of asList(prev?.rows)) kept.set(`${r.scene}:${r.beat}:${r.speaker}:${r.revised}`, r);
  const rows = lineBeats(episode).map((l) => kept.get(`${l.scene}:${l.beat}:${l.speaker}:${l.line}`) || {
    scene: l.scene, beat: l.beat, speaker: l.speaker, original: l.line, issue: '', revised: l.line, reason: '', note: '',
  });
  const diagnosis = {};
  for (const k of Object.keys(DIALOGUE_DIAGNOSIS)) diagnosis[k] = prev?.diagnosis?.[k] || '';
  return {
    level: prev?.level || '',
    guides: refs.guides.map((g) => basename(g)),
    diagnosis,
    rows,
    selfCheck: asList(prev?.selfCheck),
  };
}

/** Write each row's `revised` (and `delivery`, when the row sets one) back into the script's flow. */
export function applyDialogue(episode) {
  const review = episode.dialogueReview;
  if (!isObject(review)) throw new Error('no dialogueReview — run `seed <project> dialogue --ep N` first');
  let changed = 0;
  for (const r of asList(review.rows)) {
    const b = episode.scenes?.[Number(r.scene) - 1]?.flow?.[Number(r.beat) - 1];
    if (!b || b.line === undefined) throw new Error(`row scene ${r.scene} beat ${r.beat} is not a line — re-seed the review`);
    if (b.speaker !== r.speaker) throw new Error(`row scene ${r.scene} beat ${r.beat}: speaker ${r.speaker} but the script has ${b.speaker} — re-seed the review`);
    const revised = String(r.revised ?? '').trim();
    if (!revised) throw new Error(`row scene ${r.scene} beat ${r.beat}: revised is empty — a line to cut is removed from the flow, then the review re-seeded`);
    if (b.line !== revised) { b.line = revised; changed += 1; }
    if (r.delivery !== undefined && String(r.delivery).trim() && b.delivery !== r.delivery) { b.delivery = r.delivery; changed += 1; }
  }
  return changed;
}

/** The 对白校对 sheet: the filled review when there is one, otherwise the blank worksheet. */
export function renderDialogue(project, episode) {
  const params = paramsOf(project);
  const review = isObject(episode.dialogueReview) ? episode.dialogueReview : null;
  const refs = dialogueRefs(project, episode);
  const d = review?.diagnosis || {};
  const lines = [`# ${project.title} · 第 ${episode.ep} 集对白校对`, '', mdTable(['项目', '判断'], [
    ['语体', params.register || ''],
    ...Object.entries(DIALOGUE_DIAGNOSIS).map(([k, label]) => [label, d[k] || '']),
    ['修改幅度', review?.level || '轻修／中修／重修'],
  ]), ''];
  if (!review) {
    lines.push('## 语体 guide 与语料库', '', `技能 \`${refs.skill}\`${refs.installed ? '' : '（未安装 — 把它放在本技能旁或 ~/.claude/skills）'}；先读 \`${refs.framework}\`。`, '');
    lines.push(mdTable(['角色', '语体', 'guide', '语料库查询'], refs.speakers.map((x) => [x.name, x.register, x.guide ? `\`${x.guide}\`` : '—', x.query ? `\`${x.query}\`` : '（此语体无语料库，只按 guide）'])), '');
  }
  const byPos = new Map(asList(review?.rows).map((r) => [`${r.scene}:${r.beat}`, r]));
  (episode.scenes || []).forEach((sc, i) => {
    const scene = sceneById(project, sc.sceneId);
    lines.push(`## ${i + 1}. ${scene?.name || sc.sceneId}`, '');
    const rows = [];
    (sc.flow || []).forEach((b, k) => {
      if (b.line === undefined) return;
      const ch = characterById(project, b.speaker);
      const sp = ch?.bible?.speech || {};
      const who = b.speaker === 'VO' ? 'VO' : displayName(project, b.speaker, episode.ep);
      const r = byPos.get(`${i + 1}:${k + 1}`);
      if (r) {
        rows.push([`${who}${b.delivery ? `（${b.delivery}）` : ''}：${r.original}`, r.issue || '', r.revised === r.original ? '（保留）' : r.revised, r.reason || '', r.note || '']);
      } else {
        const hint = [sp.rhythm, sp.silence ? `沉默：${sp.silence}` : '', (sp.forbiddenWords || []).length ? `禁用：${sp.forbiddenWords.join('、')}` : ''].filter(Boolean).join('；');
        rows.push([`${who}${b.delivery ? `（${b.delivery}）` : ''}：${b.line}`, '', '', '', hint]);
      }
    });
    lines.push(mdTable(['原句', '问题', '修改句', '修改理由', '导演／演员提示'], rows), '');
  });
  if (asList(review?.selfCheck).length) lines.push('## 自检', '', mdTable(['检查项', '结论', '说明'], asList(review.selfCheck).map((c) => [c.item || '', c.ok ? '是' : '否', c.note || ''])), '');
  if (!review) lines.push('> 每句检查：有没有戏剧功能？遮住名字还认得出是谁在说？真正想说的有没有藏起来？熟人有没有互相解释已知的事？导演提示用可演动词（逼、哄、避、试探），不用情绪形容词。', '');
  return lines.join('\n');
}

export function renderCharacter(project, id) {
  const c = characterById(project, id);
  if (!c) throw new Error(`no character ${id}`);
  const p = c.profile || {};
  const lines = [`# ${c.name}${(c.aliases || []).length ? `（${c.aliases.join('、')}）` : ''}`, '', `${c.id} · ${c.tier} · ${c.role}`, '', c.oneLiner || '', ''];
  lines.push('## 画像', '', mdTable(['项', '内容'], [['性别', p.gender], ['年龄', p.ageRange], ['身份', p.identity], ['外貌', p.appearance], ['性格', (p.personality || []).join('、')], ['气质', p.temperament], ['动机', p.motivation], ['人物弧', c.arc || ''], ['提示词称呼（英，不带名字）', c.identityEn || '']]), '');
  const bb = isObject(c.bible) ? c.bible : null;
  if (bb) {
    const sp = isObject(bb.speech) ? bb.speech : {};
    lines.push('## 人物圣经', '', mdTable(['项', '内容'], [
      ['剧情功能', bb.function], ['一句话人物钩子', bb.hookLine], ['外在想要 Want', bb.want], ['真正需要 Need', bb.need], ['核心误信', bb.misbelief], ['核心矛盾', bb.contradiction],
      ['观众第一印象', bb.firstImpression], ['观众最后理解', bb.finalUnderstanding], ['受压反应', bb.pressureResponse],
      ['说话节奏', sp.rhythm], ['口头禅', sp.catchphrase], ['沉默方式', sp.silence], ['禁用词', asList(sp.forbiddenWords).join('、')], ['语体', sp.register || ''],
    ].filter((r) => String(r[1] ?? '').trim())), '');
    if (bb.wound) lines.push('### 核心创伤', '', bb.wound, '');
    if (asList(bb.pastChoices).length) lines.push('### 过去的关键选择', '', mdTable(['时间点', '情境压力', '当时的选择', '得到', '失去', '今日残留'], asList(bb.pastChoices).map((ch) => [ch.when, ch.pressure, ch.choice, ch.gained, ch.lost, ch.residue])), '');
    if (asList(bb.arc).length) lines.push('### 角色弧线', '', mdTable(['阶段', '集', '角色状态', '内在变化'], asList(bb.arc).map((st) => [st.stage, st.episode, st.state, st.change])), '');
    if (asList(bb.forbidden).length || asList(bb.mustFace).length) lines.push('### 写作备忘', '', ...asList(bb.forbidden).map((x) => `- 不能做：${x}`), ...asList(bb.mustFace).map((x) => `- 必须面对：${x}`), '');
  }
  if ((p.relationships || []).length) {
    const rich = p.relationships.some((r) => r.surface || r.real || r.power);
    if (rich) lines.push('## 人物关系网', '', mdTable(['对象', '表面关系', '真正关系', '权力差', '秘密／谎言', '转折集'], p.relationships.map((r) => [r.name || r.id, r.surface || r.relation || '', r.real || '', r.power || '', r.secret || '', r.turnEpisode ? `第 ${r.turnEpisode} 集` : ''])), '');
    else lines.push('## 关系', '', ...p.relationships.map((r) => `- **${r.name}**：${r.relation || r.surface || ''}`), '');
  }
  if ((p.evidence || []).length) lines.push('## 原文依据', '', ...p.evidence.map((q) => `> ${q}`), '');
  const v = c.voice || {};
  const params = paramsOf(project);
  const sample = v.sample || {};
  lines.push('## 声线', '', mdTable(['项', '内容'], [
    ['音色', v.timbre], ['音高', v.pitch], ['语速', v.pace], ['口音', v.accent],
    ['默认情绪', v.emotion], ['参考提示', v.referenceHint || ''],
  ]), '');
  // The clause every video prompt pastes beside this character's lines.
  if (v.videoDirection) lines.push(`视频提示词讲话方式（英）：${v.videoDirection}`, '');
  if (sample.line) {
    lines.push(`试音台词（${round2(voiceSampleSeconds(c, params))} s）：${sample.line}`, '');
    if (sample.direction) lines.push(`表演指示：${sample.direction}`, '');
    lines.push(`声音提示词（${VOICE_MODEL}，参考头像生成）`, '', '```', voiceSamplePrompt(c, params), '```', '');
  }
  if (v.prompt) lines.push('英文声线参数串（给其他引擎）', '', '```', v.prompt, '```', '');
  lines.push('## 出图提示词', '', '**Portrait**', '', '```', c.image?.prompt || '', '```', '', '**Negative**', '', '```', c.image?.negativePrompt || '', '```', '', '**Character sheet (16:9)**', '', '```', c.image?.sheet || '', '```', '');
  return lines.join('\n');
}

export function renderScene(project, id) {
  const s = sceneById(project, id);
  if (!s) throw new Error(`no scene ${id}`);
  const lines = [`# ${s.name}`, '', `${s.id}${s.primary ? ' · 主场景' : ''}${s.variantOf ? ` · 变体 ← ${s.variantOf}（${s.changes || ''}）` : ''}`, '', s.summary || '', ''];
  lines.push('## 一致性锚点', '', ...(s.anchors || []).map((a) => `- **${a.name}**：${a.desc}`), '');
  lines.push('## 光照状态', '', mdTable(['状态', 'Prompt'], (s.lighting || []).map((l) => [l.state, l.prompt])), '');
  if (s.reusePlan) lines.push(`复用方案：${s.reusePlan}`, '');
  const VIEW_ZH = { reverse: '反向视角（主视角背后的一面）', high: '高角度俯视（一角约45度向下）' };
  if (asList(s.views).length) lines.push(`附加视角：${asList(s.views).map((v) => VIEW_ZH[v] || v).join('、')}`, '');
  lines.push('## 出图提示词', '', '**Master view (empty scene)**', '', '```', s.image?.prompt || '', '```', '', '**Negative**', '', '```', s.image?.negativePrompt || '', '```', '', '**Environment sheet (16:9)**', '', '```', s.image?.sheet || '', '```', '');
  return lines.join('\n');
}

export function renderProp(project, id) {
  const p = propById(project, id);
  if (!p) throw new Error(`no prop ${id}`);
  const lines = [`# ${p.name}`, '', `${p.id} · ${p.scale || ''}${(p.carriedBy || []).length ? ` · 随身：${p.carriedBy.join('、')}` : ''}`, '', `**承载**：${p.function || ''}`, '', p.summary || '', ''];
  lines.push('## 锚点', '', ...(p.anchors || []).map((a) => `- **${a.name}**：${a.desc}`), '');
  lines.push('## 状态变体', '', mdTable(['状态', 'Prompt'], (p.states || []).map((s) => [s.state, s.prompt])), '');
  if ((p.relatedScenes || []).length) lines.push(`场景：${p.relatedScenes.join('、')}`, '');
  if (scaleRefOf(p) !== 'none' || p.size) lines.push(`实际大小：${p.size || '—'}${scaleRefOf(p) === 'hand' ? ' · 比例图：拿在手里' : scaleRefOf(p) === 'object' ? ` · 比例图：放在${p.scaleObject || '—'}旁边` : ''}`, '');
  lines.push('## 出图提示词', '', '**Master view (white background)**', '', '```', p.image?.prompt || '', '```', '', '**Negative**', '', '```', p.image?.negativePrompt || '', '```', '', '**Prop sheet (16:9)**', '', '```', p.image?.sheet || '', '```', '');
  return lines.join('\n');
}

/**
 * The screenplay in the reference 短剧 episode format: `△（from-to秒）` action lines with the seconds
 * derived from the beat timing, `角色（delivery）：line`, 【爽点标记】 after the 爽点 beat, 【钩子标记】 after
 * the last beat, and the 创作自检 table filled from the gates.
 */
export function renderScript(project, episode) {
  const params = paramsOf(project);
  const est = episodeSeconds(episode, params);
  const offsets = beatOffsets(episode, params);
  const at = (si, bi) => offsets.find((o) => o.si === si && o.bi === bi);
  const task = isObject(episode.task) ? episode.task : {};
  const outlineEp = (project.outline?.episodes || []).find((x) => Number(x.ep) === Number(episode.ep)) || {};
  const sat = isObject(outlineEp.satisfaction) ? outlineEp.satisfaction : {};
  const lines = [`# 第 ${episode.ep} 集｜${project.title}`, '', `目标 ${episode.targetSeconds} s · 预估 ${round2(est)} s${params.register ? ` · ${params.register}` : ''}`, ''];
  lines.push('## 本集功能', '', asList(episode.function).join('／') || '—', '');
  lines.push('## 本集任务', '', `- **目标**：${task.goal || ''}`, `- **阻力**：${task.obstacle || ''}`, `- **代价**：${task.stake || ''}`, `- **改变**：${episode.change || ''}`, `- **钩子**：${episode.hook || ''}`, `- **悬念**：${episode.cliff || ''}${episode.hookType ? `（${episode.hookType}钩子）` : ''}`, `- 爽点：${(episode.beatsClaimed || []).join('、') || '—'}${sat.type ? ` · ${sat.type}` : ''}`, '');
  const satRef = Array.isArray(episode.satisfactionBeat) ? episode.satisfactionBeat.map(Number) : null;
  (episode.scenes || []).forEach((sc, i) => {
    const scene = sceneById(project, sc.sceneId);
    lines.push(`## ${i + 1}. ${scene?.name || sc.sceneId}${sc.lighting ? ` · ${sc.lighting}` : ''}`, '', `人物：${(sc.characters || []).map((id) => displayName(project, id, episode.ep)).join('、')}${(sc.props || []).length ? ` · 道具：${sc.props.map((id) => propById(project, id)?.name || id).join('、')}` : ''}`, '');
    (sc.flow || []).forEach((b, k) => {
      const o = at(i + 1, k + 1);
      const span = o ? `（${Math.round(o.start)}-${Math.round(o.end)}秒）` : '';
      if (b.line !== undefined) {
        const who = b.speaker === 'VO' ? 'VO' : displayName(project, b.speaker, episode.ep);
        lines.push(`${who}${b.delivery ? `（${b.delivery}）` : ''}：${b.line}`);
      } else lines.push(`△${span}${b.action}${b.turn ? '　⟲' : ''}`);
      if (satRef && satRef[0] === i + 1 && satRef[1] === k + 1) lines.push('', `【爽点标记】${sat.action || sat.type || ''}`);
      lines.push('');
    });
  });
  lines.push(`【钩子标记】${episode.cliff || ''}`, '');
  const check = scriptSelfCheck(project, episode);
  lines.push('## 创作自检', '', mdTable(['检查项', '结论', '依据'], check.rows.map((r) => [r[0], r[1] ? '是' : '否', r[2]])), '', `${check.score}/${check.max}${check.score >= 12 ? '' : ' — 未达 12，先修再交付'}`, '');
  return lines.join('\n');
}

export function renderSegment(project, episode, segmentId) {
  const seg = (episode.storyboard?.segments || []).find((s) => s.id === segmentId);
  if (!seg) throw new Error(`no segment ${segmentId}`);
  const scene = (episode.scenes || [])[Number(seg.sceneIndex) - 1] || {};
  const params = paramsOf(project);
  const cuts = seg.cuts || [];
  const starts = cutStarts(cuts);
  const total = cuts.reduce((s, c) => s + (Number(c.seconds) || 0), 0);
  const nameOf = (id) => displayName(project, id, episode.ep);
  const lines = [`# ${seg.id}`, '', `${sceneById(project, scene.sceneId)?.name || scene.sceneId || ''}${scene.lighting ? ` · ${scene.lighting}` : ''} · ${round2(total)} s · ${params.video} · ${grammarsOf(seg, params).join(' + ')}`, ''];
  const kit = params.camera || DEFAULT_PARAMS.camera;
  lines.push(`镜头：${kit.body} + ${kit.lens}`, '');
  if (isObject(seg.axis)) lines.push(`轴线：${asList(seg.axis.between).map(nameOf).join(' ↔ ')} · 机位常驻：${seg.axis.workingSide || ''} · 画面左 ${nameOf(seg.axis.screenLeft)} / 画面右 ${nameOf(seg.axis.screenRight)}`, '');
  if (isObject(seg.sound)) lines.push(`声音：${seg.sound.ambience || ''}${asList(seg.sound.sfx).length ? ` · 音效：${asList(seg.sound.sfx).map((x) => `镜${x.cut} ${x.event}`).join('；')}` : ''} · 配乐：${musicOf(seg.sound).intent || 'N/A'}${musicOf(seg.sound).cues.length ? `（${musicOf(seg.sound).cues.map((c) => `${typeof c.at === 'number' ? `镜${c.at}` : c.at} ${c.do}`).join('，')}）` : ''}`, '');
  lines.push('## 分镜', '', mdTable(['#', '起', '秒', '职责', '景别', '角度·高度', '轴线', '运镜', '焦段/光圈', '光位', '前景', '人物', '节拍'], cuts.map((c, k) => [
    k + 1, timestamp(starts[k]), c.seconds, c.purpose?.kind || '', c.size, `${ANGLES_ZH[c.angle] || c.angle || ''}·${HEIGHTS_ZH[c.height] || c.height || ''}`, c.axisSide || '', c.camera,
    `${focalOf(c)} ${c.aperture || kit.aperture}`,
    [c.light?.direction, c.light?.note].filter(Boolean).join(' — '),
    c.foreground || '—',
    (c.characters || []).map(nameOf).join('、'),
    `${c.beats?.[0]}–${c.beats?.[1]}`,
  ])), '');
  // One block per cut in the reference 分镜 shape: 职责 · 来源 · 时长 · 起点 · 唯一动作 · 终点 · 摄影机 · 声音 · 视觉依据.
  const refs = segmentReferences(project, episode, seg);
  const boundaryText = (b, c) => (c.characters || []).map((id) => {
    const bo = boundaryOf(b);
    if (bo.positions?.[id] === undefined) return `${nameOf(id)}：入画（上一镜不在画内）`;
    const held = asList(bo.heldProps?.[id]).map((pid) => propById(project, pid)?.name || pid);
    return `${nameOf(id)}：${bo.positions?.[id] || ''}；朝向 ${bo.facing?.[id] || ''}；视线 ${bo.gaze?.[id] || ''}；手 ${bo.hands?.[id] || ''}${held.length ? `；持 ${held.join('、')}` : ''}`;
  }).concat(asList(boundaryOf(b).state).length ? [`状态：${asList(boundaryOf(b).state).join('；')}`] : []).join('<br>');
  cuts.forEach((c, k) => {
    const beats = cutBeats(scene, c);
    const source = beats.map(({ bi, beat }) => `${bi}. ${beat.line !== undefined ? `${nameOf(beat.speaker)}：${beat.line}` : beat.action}`).join('<br>');
    const cn = isObject(c.cameraNote) ? c.cameraNote : {};
    const cam = c.camera === 'Static Shot' ? `固定机位 — ${cn.hold || ''}` : `${c.camera}（${cn.motivation || ''}）— ${cn.trigger || ''}：${cn.path || ''}，止于 ${cn.endFraming || ''}`;
    const sfx = asList(seg.sound?.sfx).filter((x) => Number(x?.cut) === k + 1).map((x) => x.event).join('；');
    const dialogue = claimedLines(scene, [c]);
    const soundText = [dialogue.length ? `对白 ${dialogue.map((l) => `${nameOf(l.speaker)}「${l.line}」`).join(' ')}` : '无对白', sfx ? `音效 ${sfx}` : ''].filter(Boolean).join('；');
    const basis = refs.filter((r) => r.kind === 'image' && (r.entity === scene.sceneId || (c.characters || []).includes(r.entity) || (c.props || []).includes(r.entity))).map((r) => `${r.label} ${r.why}`).join('；');
    lines.push(`### SHOT ${k + 1} · ${c.purpose?.kind || ''}`, '', mdTable(['项', '内容'], [
      ['职责', c.purpose?.change || ''],
      ['来源', source],
      ['时长', `${timestamp(starts[k])} 起 · ${c.seconds} s`],
      ['景别／角度／高度／焦段', `${c.size} · ${ANGLES_ZH[c.angle] || c.angle || ''} · ${HEIGHTS_ZH[c.height] || c.height || ''} · ${focalOf(c)} ${c.aperture || kit.aperture} · 轴线 ${c.axisSide || ''}`],
      ['起点', boundaryText(cutStart(seg, k), c)],
      ['唯一动作', `${c.motion?.trigger || ''} → ${c.motion?.action || ''} → ${c.motion?.result || ''}${c.move?.kind ? ` · 招式 ${c.move.kind}${c.move.impact ? '（命中）' : ''}` : ''}${c.gag ? ` · 笑点 ${c.gag}` : ''}${asList(c.composition).length ? ` · 构图 ${asList(c.composition).join('/')}` : ''}`],
      ['终点', boundaryText(c.end, c)],
      ['摄影机', cam],
      ['光与前景', `${[c.light?.direction, c.light?.source ? `光源 ${c.light.source}` : '', c.light?.note].filter(Boolean).join(' — ')}${c.foreground ? ` · 前景 ${c.foreground}` : ''}${c.background ? ` · 背景 ${c.background}` : ''}`],
      ['声音', soundText],
      ['视觉依据', basis || '无'],
      ...(c.note ? [['备注', c.note]] : []),
    ]), '');
  });
  lines.push('## 画面提示词（起始瞬间）', '', ...cuts.flatMap((c, k) => [`**${k + 1}.** ${c.frame || ''}`, '']));
  if (seg.note) lines.push(`> ${seg.note}`, '');
  lines.push('## 视频提示词', '', '```', seg.prompt || '', '```', '');
  if (params.audioTrack === 'post' && isObject(seg.sound)) {
    lines.push('## 音轨', '', `配乐与声音设计在剪辑后整集制作（audioTrack post）— 本段的配乐意图与 post 音效写入整集的 spotting sheet：\`prompt score E${pad2(episode.ep)}\`。`, '');
  } else if (params.audioTrack !== 'none' && isObject(seg.sound)) {
    const a = audioPrompt(project, episode, seg);
    lines.push(`## 音轨提示词（${AUDIO_MODEL} · ${a.mode} · ${round2(a.seconds)} s）`, '', '```', a.prompt, '```', '');
  }
  return lines.join('\n');
}

// ── manifest & bind ─────────────────────────────────────────────────────────

export function manifest(project, episodes, opts = {}) {
  const items = [];
  const w = project.wji || {};
  const add = (stage, entity, item, hint) => items.push({ stage, entity, item, hint });
  if (!w.workspaceId) add('setup', 'workspace', 'wji.workspaceId', `wji ws create "${project.title}" -a dataset -a canvas -r ${paramsOf(project).ratio}`);
  for (const key of ['story', 'character', 'location', 'prop', 'shot']) {
    if (!w.datasetFolders?.[key]) add('setup', 'datasetFolders', `wji.datasetFolders.${key}`, 'wji --json ws fs --app <Dataset app id> | jq … select(.content.semanticKey)');
  }
  const stages = opts.stage ? STAGES.slice(0, STAGES.indexOf(opts.stage) + 1) : STAGES;

  if (stages.includes('outline') && !w.outlineDatasetId) add('outline', 'outline', 'wji.outlineDatasetId', 'wji dataset new <story> "<title> 大纲" -t outline');
  if (stages.includes('outline') && isObject(project.outline?.guideline) && !w.guidelineDatasetId) add('outline', 'guideline', 'wji.guidelineDatasetId', 'wji dataset new <story> "<title> 创作指引" -t outline  (content = render guideline)');

  if (stages.includes('characters') && (project.characters || []).length) {
    if (!w.canvases?.characters) add('characters', 'canvas', 'wji.canvases.characters', 'wji canvas create characters');
    for (const c of project.characters) {
      const cw = c.wji || {};
      if (!cw.datasetId) add('characters', c.id, `characters.${c.id}.wji.datasetId`, `wji dataset new <character> "${c.name}" -t character`);
      for (const key of ['headshot', 'sheet']) if (!cw.nodes?.[key]) add('characters', c.id, `characters.${c.id}.wji.nodes.${key}`, `wji canvas add image -c <characters> -n "${c.id} ${key}"`);
      for (const key of ['headshot', 'sheet']) if (cw.nodes?.[key] && !cw.assets?.[key]) add('characters', c.id, `characters.${c.id}.wji.assets.${key}`, `wji canvas gen ${cw.nodes[key]} → asset`);
      if (paramsOf(project).voiceSamples !== false) {
        if (!cw.nodes?.voice) add('characters', c.id, `characters.${c.id}.wji.nodes.voice`, `wji canvas add audio -c <characters> -n "${c.id} voice" --from <${c.id} headshot node> -m ${VOICE_MODEL}`);
        else if (!cw.assets?.voice) add('characters', c.id, `characters.${c.id}.wji.assets.voice`, `wji canvas gen ${cw.nodes.voice} → asset → fs set <dataset> --set primaryAudio=<asset>`);
      }
    }
  }
  if (stages.includes('art')) {
    if ((project.scenes || []).length && !w.canvases?.scenes) add('art', 'canvas', 'wji.canvases.scenes', 'wji canvas create scenes');
    // Props get their own canvas: white-background sheets and state variants, one row per prop.
    if ((project.props || []).length && !w.canvases?.props) add('art', 'canvas', 'wji.canvases.props', 'wji canvas create props');
    for (const s of project.scenes || []) {
      const sw = s.wji || {};
      if (!sw.datasetId) add('art', s.id, `scenes.${s.id}.wji.datasetId`, `wji dataset new <location> "${s.name}" -t location`);
      if (!sw.nodes?.sheet) add('art', s.id, `scenes.${s.id}.wji.nodes.sheet`, `wji canvas add image -c <scenes> -n "${s.id} sheet" -r 16:9`);
      else if (!sw.assets?.sheet) add('art', s.id, `scenes.${s.id}.wji.assets.sheet`, `wji canvas gen ${sw.nodes.sheet} → asset`);
      // Top-view plan: the overhead sheet, made from the scene sheet once that exists.
      if (paramsOf(project).topView === 'on' && sw.assets?.sheet) {
        if (!sw.nodes?.topview) add('art', s.id, `scenes.${s.id}.wji.nodes.topview`, `wji canvas add image -c <scenes> -n "${s.id} topview" -r 16:9 --from <${s.id} sheet node> --prompt-file <prompt image ${s.id} --asset topview>`);
        else if (!sw.assets?.topview) add('art', s.id, `scenes.${s.id}.wji.assets.topview`, `wji canvas gen ${sw.nodes.topview} → asset (check it is straight overhead, empty, furniture where the sheet has it)`);
      }
      // Extra views (reverse / high), each from the sheet.
      if (sw.assets?.sheet) for (const v of asList(s.views).filter((x) => SCENE_VIEWS.includes(x))) {
        if (!sw.nodes?.views?.[v]) add('art', s.id, `scenes.${s.id}.wji.nodes.views.${v}`, `wji canvas add image -c <scenes> -n "${s.id} ${v}" -r 16:9 --from <${s.id} sheet node> --prompt-file <prompt image ${s.id} --asset view:${v}>`);
        else if (!sw.assets?.views?.[v]) add('art', s.id, `scenes.${s.id}.wji.assets.views.${v}`, `wji canvas gen ${sw.nodes.views[v]} → asset (check: empty, the same room — ${v === 'reverse' ? 'seen from its other side, nothing from the sheet moved' : 'from high in a corner, every piece of furniture where the sheet has it'})`);
      }
    }
    for (const p of project.props || []) {
      const pw = p.wji || {};
      if (!pw.datasetId) add('art', p.id, `props.${p.id}.wji.datasetId`, `wji dataset new <prop> "${p.name}" -t prop`);
      if (!pw.nodes?.sheet) add('art', p.id, `props.${p.id}.wji.nodes.sheet`, `wji canvas add image -c <props> -n "${p.id} sheet" -r 16:9`);
      else if (!pw.assets?.sheet) add('art', p.id, `props.${p.id}.wji.assets.sheet`, `wji canvas gen ${pw.nodes.sheet} → asset`);
      // Scale picture: the same prop at its real size in a hand or beside a familiar object.
      if (pw.assets?.sheet && scaleRefOf(p) !== 'none') {
        if (!pw.nodes?.scale) add('art', p.id, `props.${p.id}.wji.nodes.scale`, `wji canvas add image -c <props> -n "${p.id} scale" -r 16:9 --from <${p.id} sheet node> --prompt-file <prompt image ${p.id} --asset scale>`);
        else if (!pw.assets?.scale) add('art', p.id, `props.${p.id}.wji.assets.scale`, `wji canvas gen ${pw.nodes.scale} → asset (check: the same prop, ${scaleRefOf(p) === 'hand' ? 'one hand only, cropped at the wrist, no face' : `beside ${p.scaleObject || 'its scale object'}`}, the size it should be${p.size ? ` — ${p.size}` : ''})`);
      }
    }
  }
  for (const [ep, e] of Object.entries(episodes || {})) {
    if (opts.ep && Number(ep) !== Number(opts.ep)) continue;
    const ew = e.wji || {};
    const E = `E${pad2(ep)}`;
    if (stages.includes('script') && (e.scenes || []).length && !ew.screenplayDatasetId) add('script', E, `wji.screenplayDatasetId`, `wji dataset new <story> "${E} 剧本" -t screenplay`);
    if (!stages.includes('storyboard')) continue;
    const segs = e.storyboard?.segments || [];
    if (!segs.length) continue;
    if (!ew.canvasId) add('storyboard', E, 'wji.canvasId', `wji canvas create ${E}`);
    if (!ew.shotFolderId) add('storyboard', E, 'wji.shotFolderId', `wji fs mkdir <shot> ${E}`);
    const needed = new Set();
    const voices = new Set();
    for (const seg of segs) {
      const scene = (e.scenes || [])[Number(seg.sceneIndex) - 1] || {};
      needed.add(`${scene.sceneId}:sheet`);
      const sceneEnt = sceneById(project, scene.sceneId) || {};
      for (const c of seg.cuts || []) {
        for (const id of c.characters || []) needed.add(`${id}:sheet`);
        for (const id of c.props || []) {
          needed.add(`${id}:sheet`);
          const pr = propById(project, id);
          if (pr && scaleRefOf(pr) !== 'none' && pr.wji?.assets?.scale) needed.add(`${id}:scale`);
        }
        const v = cutView(c, sceneEnt);
        if (v && sceneEnt.wji?.assets?.views?.[v]) needed.add(`${scene.sceneId}:view:${v}`);
      }
      // Whoever speaks needs their voice on the canvas: it is the `@audioN` the prompt points at.
      for (const r of audioReferences(project, e, seg)) voices.add(`${r.entity}:voice`);
    }
    for (const key of needed) if (!ew.displayNodes?.[key]) add('storyboard', E, `wji.displayNodes.${key}`, `wji canvas add image -c <${E}> --asset <${key} asset> -n "${key}"`);
    for (const key of voices) if (!ew.displayNodes?.[key]) add('storyboard', E, `wji.displayNodes.${key}`, `wji canvas add audio -c <${E}> --asset <${key.split(':')[0]} voice asset> -n "${key}"`);
    for (const seg of segs) {
      const sw = seg.wji || {};
      const n = (seg.cuts || []).length;
      // Top-view plan: the overlay is drawn locally over the scene's top-view sheet, then uploaded and shown on the canvas.
      if (paramsOf(project).topView === 'on' && sheetsLike(paramsOf(project)) && isObject(seg.topView)) {
        const sid = ((e.scenes || [])[Number(seg.sceneIndex) - 1] || {}).sceneId;
        if (!sw.assets?.topview) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.assets.topview`, `wji asset download <${sid} topview asset> → topview <project> segment ${seg.id} --image <that file> → wji asset upload topview/${seg.id}.png`);
        else if (!ew.displayNodes?.[`${seg.id}:topview`]) add('storyboard', E, `wji.displayNodes.${seg.id}:topview`, `wji canvas add image -c <${E}> --asset ${sw.assets.topview} -n "${seg.id} topview"`);
      }
      if (!sw.datasetId) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.datasetId`, `wji dataset new <shot/${E}> "${seg.id}" -t shot`);
      // Storyboard mode: one sketch grid per segment, from the segment's sheet display nodes.
      if (paramsOf(project).references === 'storyboard') {
        const g = storyboardGrid(n, paramsOf(project).ratio);
        if (!sw.nodes?.storyboard) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.nodes.storyboard`, `wji canvas add image -c <${E}> -n "${seg.id} storyboard" -r ${g.ratio} --from <sheet display nodes, legend order> --prompt-file <prompt segment ${seg.id} → storyboard>`);
        else if (!sw.assets?.storyboard) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.assets.storyboard`, `wji canvas gen ${sw.nodes.storyboard} → asset (check: ${g.panels} panel(s), ${g.cols}×${g.rows}, sketch only, the right headcount per panel)`);
      }
      for (let k = 0; k < (sheetsLike(paramsOf(project)) ? 0 : n); k++) {
        const chained = paramsOf(project).keyframeChain === 'previous';
        if (!sw.nodes?.keyframes?.[k]) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.nodes.keyframes.${k}`, `wji canvas add image -c <${E}> -n "${seg.id} f${k + 1}" --from <display nodes${chained ? ', then the keyframe before it (generate in order)' : ''}>`);
        else if (!sw.assets?.keyframes?.[k]) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.assets.keyframes.${k}`, `wji canvas gen ${sw.nodes.keyframes[k]} → asset`);
      }
      if (!NO_SEGMENT_TRACK.includes(paramsOf(project).audioTrack) && isObject(seg.sound)) {
        const full = paramsOf(project).audioTrack === 'full';
        if (!sw.nodes?.track) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.nodes.track`, `wji canvas add audio -c <${E}> -n "${seg.id} track" -m ${AUDIO_MODEL}${full ? ' --from <voice display nodes, speaking order>' : ''} --prompt-file <prompt audio ${seg.id}>`);
        else if (!sw.assets?.track) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.assets.track`, `wji canvas gen ${sw.nodes.track} → asset → fs set <shot dataset> --add-images <asset>`);
      }
      if (!sw.nodes?.video) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.nodes.video`, `wji canvas add video -c <${E}> -n "${seg.id}" --from <${paramsOf(project).references === 'storyboard' ? 'sheet display nodes, then the storyboard node' : sheetsLike(paramsOf(project)) ? 'sheet display nodes' : 'keyframes'}${extendSource(project, e, seg) ? `, then the ${extendSource(project, e, seg).id} video node` : ''}>${extendSource(project, e, seg) ? ` --set taskMode=extend --set outputFormat=mp4 (after ${extendSource(project, e, seg).id} is generated)` : ''}`);
      else if (!sw.assets?.video) add('storyboard', seg.id, `storyboard.segments.${seg.id}.wji.assets.video`, `wji canvas gen ${sw.nodes.video} (video — ask first) → asset`);
    }
    // Post soundtrack: once every clip exists, the episode is edited, then scored and mixed as one.
    if (paramsOf(project).audioTrack === 'post' && segs.length && segs.every((s) => s.wji?.assets?.video)) {
      if (!ew.assets?.edit) add('storyboard', E, 'wji.assets.edit', `edit the clips into the locked ${E} cut (no music) → wji asset upload <${E} edit.mp4>`);
      else if (!ew.assets?.mix) add('storyboard', E, 'wji.assets.mix', `prompt score ${E} → conform to the edit → Seed Audio per section (wji canvas add audio -c <${E}> -n "${E} score N" -m ${AUDIO_MODEL} --prompt-file …; ask first) → mix under the edit → wji asset upload <${E} mix.mp4>`);
    }
  }
  return items;
}

/** Resolve a dotted path; a segment that does not exist as a key may be an entity id inside an array. */
export function bindPath(root, path, value) {
  const parts = String(path).split('.');
  let cursor = root;
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    const last = i === parts.length - 1;
    if (Array.isArray(cursor)) {
      let idx = /^\d+$/.test(seg) ? Number(seg) : cursor.findIndex((it) => it && it.id === seg);
      if (idx === -1) throw new Error(`no element with id "${seg}" at ${parts.slice(0, i).join('.')}`);
      if (last) { cursor[idx] = value; return root; }
      if (cursor[idx] == null) cursor[idx] = /^\d+$/.test(parts[i + 1]) ? [] : {};
      cursor = cursor[idx];
      continue;
    }
    if (!isObject(cursor)) throw new Error(`cannot descend into "${parts.slice(0, i).join('.')}"`);
    if (last) { cursor[seg] = value; return root; }
    if (cursor[seg] == null) cursor[seg] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    cursor = cursor[seg];
  }
  return root;
}

// ── init ────────────────────────────────────────────────────────────────────

export function initProject(opts) {
  const required = ['title', 'episodes', 'minutes', 'genre'];
  for (const key of required) if (opts[key] == null || opts[key] === '') throw new Error(`--${key} is required`);
  const video = opts.video || DEFAULT_PARAMS.video;
  if (!VIDEO_MODELS[video]) throw new Error(`--video must be one of ${VIDEO_MODES.join(' / ')}`);
  if (opts.cinematography && !Object.hasOwn(CINEMATOGRAPHY_PRESETS, opts.cinematography)) throw new Error(`--cinematography must be one of ${Object.keys(CINEMATOGRAPHY_PRESETS).join(' / ')}`);
  const mode = VIDEO_MODELS[video];
  const cine = opts.cinematography || cinematographyForGenre(opts.genre);
  if (opts.format && !Object.hasOwn(FORMATS, opts.format)) throw new Error(`--format must be one of ${Object.keys(FORMATS).join(' / ')}`);
  const format = opts.format || formatForGenre(opts.genre, opts.minutes);
  if (opts.action && !Object.hasOwn(ACTION_STYLES, opts.action)) throw new Error(`--action must be one of ${Object.keys(ACTION_STYLES).join(' / ')}`);
  if (opts.violence && !['blood', 'implied'].includes(opts.violence)) throw new Error('--violence must be blood or implied');
  if (opts.grammar && !GRAMMARS.includes(opts.grammar)) throw new Error(`--grammar must be one of ${GRAMMARS.join(' / ')}`);
  if (opts.market && !MARKETS.includes(opts.market)) throw new Error(`--market must be one of ${MARKETS.join(' / ')}`);
  for (const k of opts.story ? String(opts.story).split(/[,\s]+/).filter(Boolean) : []) if (!Object.hasOwn(STORY_GENRES, k)) throw new Error(`--story must be a list of ${Object.keys(STORY_GENRES).join(' / ')}`);
  if (opts.composition && !Object.hasOwn(COMPOSITION_STYLES, opts.composition)) throw new Error(`--composition must be one of ${Object.keys(COMPOSITION_STYLES).join(' / ')}`);
  if (opts.comedy && !Object.hasOwn(COMEDY_STYLES, opts.comedy)) throw new Error(`--comedy must be one of ${Object.keys(COMEDY_STYLES).join(' / ')}`);
  if (opts.footage && !['cinema', 'dv'].includes(opts.footage)) throw new Error('--footage must be cinema or dv');
  if (opts.videoExtend && !VIDEO_EXTEND_MODES.includes(opts.videoExtend)) throw new Error(`--extend must be one of ${VIDEO_EXTEND_MODES.join(' / ')}`);
  if (opts.keyframeChain && !KEYFRAME_CHAIN_MODES.includes(opts.keyframeChain)) throw new Error(`--keyframe-chain must be one of ${KEYFRAME_CHAIN_MODES.join(' / ')}`);
  if (opts.storyboardFaces && !STORYBOARD_FACES.includes(opts.storyboardFaces)) throw new Error(`--storyboard-faces must be one of ${STORYBOARD_FACES.join(' / ')}`);
  if (opts.storyboardStyle && !STORYBOARD_STYLES.includes(opts.storyboardStyle)) throw new Error(`--storyboard-style must be one of ${STORYBOARD_STYLES.join(' / ')}`);
  if (opts.topView && !TOP_VIEW_MODES.includes(opts.topView)) throw new Error(`--top-view must be one of ${TOP_VIEW_MODES.join(' / ')}`);
  if (opts.horrorStyle && !Object.hasOwn(HORROR_STYLES, opts.horrorStyle)) throw new Error(`--horror-style must be one of ${Object.keys(HORROR_STYLES).join(' / ')}`);
  const horrorGenre = HORROR_GENRE_RE.test(String(opts.genre || ''));
  const market = opts.market || DEFAULT_PARAMS.market;
  const dv = opts.footage === 'dv';
  return {
    version: VERSION,
    title: String(opts.title),
    lang: opts.lang || 'zh',
    params: {
      episodes: Number(opts.episodes),
      minutesPerEpisode: Number(opts.minutes),
      genre: String(opts.genre),
      adaptMode: opts.adapt || DEFAULT_PARAMS.adaptMode,
      ratio: opts.ratio || FORMATS[format].ratio,
      video,
      // Store the provider's own spelling, and fall back to the nearest tier this model has.
      videoResolution: nearestResolution(mode, opts.resolution || DEFAULT_PARAMS.videoResolution),
      speechAccent: opts.accent || DEFAULT_PARAMS.speechAccent,
      references: opts.references || DEFAULT_PARAMS.references,
      // Off unless asked for at setup: one overhead sheet per scene and one overlay per segment.
      topView: opts.topView || DEFAULT_PARAMS.topView,
      storyboardStyle: opts.storyboardStyle || DEFAULT_PARAMS.storyboardStyle,
      storyboardFaces: opts.storyboardFaces || DEFAULT_PARAMS.storyboardFaces,
      keyframeChain: opts.keyframeChain || DEFAULT_PARAMS.keyframeChain,
      videoExtend: opts.videoExtend || DEFAULT_PARAMS.videoExtend,
      // `auto` unless this model has no autoDuration parameter.
      videoDuration: opts.duration || (mode.autoDuration ? DEFAULT_PARAMS.videoDuration : 'fixed'),
      lookPhrase: opts.look || (dv ? DV_LOOK : DEFAULT_PARAMS.lookPhrase),
      ...(dv && !opts.look ? { lookPhraseZh: DV_LOOK_ZH } : {}),
      style: opts.style || DEFAULT_PARAMS.style,
      imagePromptLang: opts.imageLang || DEFAULT_PARAMS.imagePromptLang,
      ...(opts.foreground ? { foregroundLevel: opts.foreground } : {}),
      // Picked from the genre unless named; `--cinematography none` opts out.
      cinematography: cine,
      // Named, or read from the genre only when it names an action style outright.
      action: opts.action || actionForGenre(opts.genre),
      // Zombie gore is refused by providers and a red line on the mainland: implied unless asked.
      violence: opts.violence || (ZOMBIE_RE.test(String(opts.genre || '')) && market === 'mainland' ? 'implied' : DEFAULT_PARAMS.violence),
      ...(opts.horrorStyle || horrorGenre ? { horrorStyle: opts.horrorStyle || horrorStyleForGenre(opts.genre) } : {}),
      // A comedy genre cuts every segment as comedy unless the segment says otherwise.
      grammar: opts.grammar || grammarForGenre(opts.genre),
      composition: opts.composition || compositionForGenre(opts.genre),
      story: opts.story ? String(opts.story).split(/[,\s]+/).filter(Boolean) : storyForGenre(opts.genre),
      market,
      format,
      comedy: opts.comedy || (opts.grammar === 'comedy' && comedyForGenre(opts.genre) === 'none' ? 'slapstick' : comedyForGenre(opts.genre)),
      // A preset that asks for a faster lens brings its own package.
      ...(CINEMATOGRAPHY_PRESETS[cine]?.kit ? { camera: { ...DEFAULT_PARAMS.camera, ...CINEMATOGRAPHY_PRESETS[cine].kit } } : {}),
      // Found footage: the camera is in the story, so the frames name the camcorder, not a cinema package.
      ...(dv ? { camera: { ...DV_KIT } } : {}),
      register: normalizeRegister(opts.register || DEFAULT_PARAMS.register),
    },
    source: { kind: opts.source || 'original', path: opts.sourcePath || '', note: '' },
    outline: {
      core: '',
      brief: { logline: '', audience: '', satisfactionEngine: '', mainHook: '', protagonistPressure: '', antagonistPressure: '', emotionalLine: '', promise: '' },
      structure: [],
      guideline: { tone: '', emotionalIntensity: '', dialogueStyle: '', visualStyle: '', productionLimits: '', forbidden: [], priorities: [] },
      keep: [], cut: [], merge: [], risks: [], beats: [], episodes: [],
    },
    characters: [],
    scenes: [],
    props: [],
    wji: { workspaceId: '', datasetFolders: {}, canvases: { episodes: {} } },
  };
}

// ── file IO ─────────────────────────────────────────────────────────────────

export function projectPaths(input) {
  const abs = resolve(input);
  const dir = basename(abs) === 'project.json' ? dirname(abs) : abs;
  return { dir, project: join(dir, 'project.json'), episodes: join(dir, 'episodes') };
}

export function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function writeJsonFile(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

// ── top-view overlay ────────────────────────────────────────────────────────

/** Pixel size of a PNG or JPEG from its header, or null. */
export function imageSize(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), mime: 'image/png' };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1], len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5), mime: 'image/jpeg' };
      i += 2 + len;
    }
  }
  return null;
}

/**
 * The overlay for one segment: the scene's top-view sheet with a coloured dot and facing arrow per
 * person (colours in TOP_VIEW_COLORS order — the prompt legend names them), and per cut a numbered
 * camera box with its lens wedge (and a dashed arrow where the camera moves). A small legend on the
 * right repeats the shot list; dots carry no names. 1280×720, the video ratio's reference size.
 */
export function topViewSvg(project, episode, segId, image) {
  const seg = (episode.storyboard?.segments || []).find((s) => s.id === segId);
  if (!seg) throw new Error(`no segment ${segId}`);
  const tv = seg.topView;
  if (!isObject(tv)) throw new Error(`${segId} has no topView`);
  const W = 1280, H = 720, IW = 816, IH = image?.width && image?.height ? Math.round((816 * image.height) / image.width) : 459, X0 = 24, Y0 = 16;
  const P = ([x, y]) => [X0 + x * IW, Y0 + y * IH];
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const people = topViewPeople(seg);
  const colorOf = (id) => TOP_VIEW_COLORS[people.indexOf(id) % TOP_VIEW_COLORS.length];
  const camGlyph = (cam, focal, n, ghost) => {
    const aim = typeof cam.aim === 'string' ? tv.positions?.[cam.aim]?.at : cam.aim;
    const [cx, cy] = P(cam.at), [ax, ay] = P(aim);
    const a = Math.atan2(ay - cy, ax - cx), half = topViewFov(focal) / 2, L = Math.hypot(ax - cx, ay - cy) + 40;
    const p1 = [cx + L * Math.cos(a - half), cy + L * Math.sin(a - half)], p2 = [cx + L * Math.cos(a + half), cy + L * Math.sin(a + half)];
    const body = [[-20, -13], [14, -13], [14, 13], [-20, 13]].map(([u, w]) => [cx + u * Math.cos(a) - w * Math.sin(a), cy + u * Math.sin(a) + w * Math.cos(a)]);
    const bx = cx + 42 * Math.sin(a), by = cy - 42 * Math.cos(a);
    return `<polygon points="${cx},${cy} ${p1} ${p2}" fill="#fff" fill-opacity="${ghost ? 0.08 : 0.22}" stroke="#fff" stroke-width="1.5"${ghost ? ' stroke-dasharray="5 4"' : ''}/>
<polygon points="${body.map((q) => q.join(',')).join(' ')}" fill="${ghost ? 'none' : '#111'}" stroke="#fff" stroke-width="2"/>${ghost ? '' : `
<circle cx="${bx}" cy="${by}" r="16" fill="#fff" stroke="#111" stroke-width="2"/><text x="${bx}" y="${by + 6}" font-size="19" font-weight="700" text-anchor="middle" fill="#111">${n}</text>`}`;
  };
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Helvetica, Arial, sans-serif">
<defs><marker id="ar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M1 1L9 5L1 9z" fill="context-stroke"/></marker></defs>
<rect width="${W}" height="${H}" fill="#2a211b"/>
${image?.dataUrl ? `<image href="${image.dataUrl}" x="${X0}" y="${Y0}" width="${IW}" height="${IH}"/>` : `<rect x="${X0}" y="${Y0}" width="${IW}" height="${IH}" fill="#5a4636"/>`}`;
  const axis = isObject(seg.axis) ? asList(seg.axis.between) : [];
  const A = tv.positions?.[axis[0]]?.at, B = tv.positions?.[axis[1]]?.at;
  if (isPoint(A) && isPoint(B)) {
    const dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy) || 1, e = 0.12;
    const [x1, y1] = P([A[0] - (dx / l) * e, A[1] - (dy / l) * e]), [x2, y2] = P([B[0] + (dx / l) * e, B[1] + (dy / l) * e]);
    svg += `\n<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#ff5a4a" stroke-width="2.5" stroke-dasharray="12 7"/>`;
  }
  (seg.cuts || []).forEach((c, k) => {
    const cam = asList(tv.cameras).find((x) => Number(x?.cut) === k + 1);
    if (!cam || !isPoint(cam.at, TOP_VIEW_MARGIN)) return;
    if (isPoint(cam.to, TOP_VIEW_MARGIN)) {
      svg += `\n${camGlyph({ ...cam, at: cam.to }, focalOf(c), k + 1, true)}`;
      const [x1, y1] = P(cam.at), [x2, y2] = P(cam.to);
      svg += `\n<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#fff" stroke-width="3" stroke-dasharray="7 5" marker-end="url(#ar)"/>`;
    }
    svg += `\n${camGlyph(cam, focalOf(c), k + 1, false)}`;
  });
  for (const id of people) {
    const pt = tv.positions?.[id];
    if (!isPoint(pt?.at)) continue;
    const [x, y] = P(pt.at), f = ((Number(pt.facing) || 0) * Math.PI) / 180, col = colorOf(id).hex;
    svg += `\n<circle cx="${x}" cy="${y}" r="20" fill="${col}" stroke="#fff" stroke-width="3"/>
<line x1="${x + 22 * Math.cos(f)}" y1="${y + 22 * Math.sin(f)}" x2="${x + 50 * Math.cos(f)}" y2="${y + 50 * Math.sin(f)}" stroke="${col}" stroke-width="6" marker-end="url(#ar)"/>`;
  }
  const lx = X0 + IW + 28;
  let ly = 46;
  svg += `\n<text x="${lx}" y="${ly}" font-size="22" font-weight="700" fill="#fff">View from above</text>`;
  ly += 40;
  (seg.cuts || []).forEach((c, k) => {
    svg += `\n<circle cx="${lx + 14}" cy="${ly - 6}" r="14" fill="#fff"/><text x="${lx + 14}" y="${ly}" font-size="16" font-weight="700" text-anchor="middle" fill="#111">${k + 1}</text><text x="${lx + 36}" y="${ly}" font-size="15" fill="#fff">Shot ${k + 1} · ${esc(SIZES[c.size] || c.size || '')}${focalOf(c) ? `, ${esc(focalOf(c))}` : ''}</text>`;
    ly += 34;
  });
  if (isPoint(A) && isPoint(B)) svg += `\n<line x1="${lx}" y1="${ly + 4}" x2="${lx + 26}" y2="${ly + 4}" stroke="#ff5a4a" stroke-width="2.5" stroke-dasharray="12 7"/><text x="${lx + 36}" y="${ly + 9}" font-size="14" fill="#cbb">Axis · cameras stay on one side</text>`;
  return `${svg}\n</svg>\n`;
}

/** A Chrome / Chromium binary for turning the overlay into a PNG, or null. */
export function findChrome() {
  const candidates = [process.env.CHROME_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
  return candidates.find((c) => existsSync(c)) || null;
}

export function loadProject(input, opts = {}) {
  const paths = projectPaths(input);
  if (!existsSync(paths.project)) throw new Error(`no project.json in ${paths.dir}`);
  const project = readJsonFile(paths.project);
  const episodes = {};
  const wanted = opts.eps ? new Set(opts.eps) : null;
  const n = Number(project.params?.episodes) || 0;
  for (let ep = 1; ep <= Math.max(n, 99); ep++) {
    if (wanted && !wanted.has(ep)) continue;
    const file = join(paths.episodes, `E${pad2(ep)}.json`);
    if (existsSync(file)) episodes[ep] = readJsonFile(file);
    else if (ep > n) break;
  }
  return { paths, project, episodes };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function flag(args, name, fallback) {
  const i = args.indexOf(name);
  if (i === -1) return fallback;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) return true;
  return v;
}

function positional(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) i += 1;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}

/**
 * The gate report as text. One writer for every surface: the CLI prints it, the
 * WJI tool returns it. `all` keeps the passing and skipped rows (checkup).
 */
export function formatGates(results, { all, stage } = {}) {
  const lines = [];
  let failed = 0;
  let notes = 0;
  for (const r of results) {
    if (r.skipped) { if (all) lines.push(`  – ${r.stage}/${r.id} · ${r.label} (skipped: ${r.skipped})`); continue; }
    if (r.advisory) {
      const warnings = r.warnings || [];
      notes += warnings.length;
      if (all || warnings.length) lines.push(`  ${warnings.length ? '⚠' : '✓'} ${r.stage}/${r.id} · ${r.label} (advisory)`);
      for (const w of warnings) lines.push(`      ⚠ ${w}`);
      continue;
    }
    const ok = !r.failures.length;
    if (!ok) failed += 1;
    if (all || !ok) lines.push(`  ${ok ? '✓' : '✗'} ${r.stage}/${r.id} · ${r.label}`);
    for (const f of r.failures) lines.push(`      - ${f}`);
  }
  const hard = results.filter((r) => !r.skipped && !r.advisory).length;
  const advisory = results.filter((r) => !r.skipped && r.advisory).length;
  const tail = advisory ? `, ${advisory} advisory (${notes} note${notes === 1 ? '' : 's'})` : '';
  const summary = failed
    ? `✗ ${failed}/${hard} gate(s) failed${tail}`
    : `✓ ${hard} gate(s) passed${stage ? ` (through ${stage})` : ''}${tail}`;
  return { lines, text: [...lines, summary].join('\n'), summary, failed, notes, hard, advisory };
}

function printGates(results, opts) {
  const out = formatGates(results, opts);
  for (const line of out.lines) console.log(line);
  return out;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  const pos = positional(rest);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 16).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return 0;
  }

  if (cmd === 'slug') {
    console.log(slug(pos[0]));
    return 0;
  }

  function installDashboard(projectDir, opts = {}) {
    const output = resolve(opts.output || join(projectDir, 'dashboard.html'));
    const source = join(dirname(fileURLToPath(import.meta.url)), '..', 'dashboard.html');
    if (!existsSync(source)) throw new Error(`static dashboard missing: ${source}`);
    if (existsSync(output) && !opts.force) return { output, copied: false };
    mkdirSync(dirname(output), { recursive: true });
    copyFileSync(source, output);
    return { output, copied: true };
  }

  if (cmd === 'init') {
    const dir = pos[0];
    if (!dir) throw new Error('usage: init <dir> --title … --episodes N --minutes M --genre G');
    const project = initProject({
      title: flag(rest, '--title'), episodes: flag(rest, '--episodes'), minutes: flag(rest, '--minutes'), genre: flag(rest, '--genre'),
      adapt: flag(rest, '--adapt'), ratio: flag(rest, '--ratio'), video: flag(rest, '--video'), style: flag(rest, '--style'), lang: flag(rest, '--lang'),
      resolution: flag(rest, '--resolution'), accent: flag(rest, '--accent'),
      references: flag(rest, '--references'), duration: flag(rest, '--duration'), look: flag(rest, '--look'),
      register: flag(rest, '--register'), imageLang: flag(rest, '--image-lang'), foreground: flag(rest, '--foreground'),
      cinematography: flag(rest, '--cinematography'), action: flag(rest, '--action'), violence: flag(rest, '--violence'), grammar: flag(rest, '--grammar'), comedy: flag(rest, '--comedy'), composition: flag(rest, '--composition'), story: flag(rest, '--story'), market: flag(rest, '--market'), format: flag(rest, '--format'), footage: flag(rest, '--footage'), horrorStyle: flag(rest, '--horror-style'), topView: flag(rest, '--top-view'), storyboardStyle: flag(rest, '--storyboard-style'), storyboardFaces: flag(rest, '--storyboard-faces'), keyframeChain: flag(rest, '--keyframe-chain'), videoExtend: flag(rest, '--extend'),
      source: flag(rest, '--source'), sourcePath: flag(rest, '--source-path'),
    });
    const paths = projectPaths(dir);
    if (existsSync(paths.project) && !flag(rest, '--force')) throw new Error(`${paths.project} exists (pass --force to overwrite)`);
    writeJsonFile(paths.project, project);
    mkdirSync(paths.episodes, { recursive: true });
    const dashboard = installDashboard(paths.dir);
    console.log(`✓ ${paths.project}`);
    console.log(`✓ ${dashboard.output}`);
    return 0;
  }

  const input = pos[0];
  if (!input) throw new Error(`usage: ${cmd} <project> …`);
  const eps = parseEpRange(flag(rest, '--ep'));

  if (cmd === 'validate' || cmd === 'checkup') {
    const stage = flag(rest, '--stage');
    if (stage && !STAGES.includes(stage)) throw new Error(`--stage must be one of ${STAGES.join(' / ')}`);
    const { project, episodes } = loadProject(input, { eps });
    const ctx = makeContext(project, episodes, { eps });
    const results = runGates(ctx, { stage });
    const { failed, summary } = printGates(results, { all: cmd === 'checkup', stage });
    console.log(summary);
    return cmd === 'validate' && failed ? 1 : 0;
  }

  if (cmd === 'seed') {
    const what = pos[1];
    const ep = Number(flag(rest, '--ep'));
    if (!['script', 'storyboard', 'dialogue'].includes(what) || !ep) throw new Error('usage: seed <project> script|dialogue|storyboard --ep N [--force]');
    const { paths, project, episodes } = loadProject(input);
    const file = join(paths.episodes, `E${pad2(ep)}.json`);
    if (what === 'dialogue') {
      const episode = episodes[ep];
      if (!episode) throw new Error(`${file} does not exist — seed and write the script first`);
      if (!lineBeats(episode).length) throw new Error(`${file} has no lines to review`);
      episode.dialogueReview = seedDialogue(project, episode, { force: Boolean(flag(rest, '--force')) });
      writeJsonFile(file, episode);
      const rv = episode.dialogueReview;
      const refs = dialogueRefs(project, episode);
      const open = rv.rows.filter((r) => !String(r.issue || '').trim()).length;
      console.log(`✓ ${file} · dialogueReview: ${rv.rows.length} lines (${open} to review) · read ${refs.framework}`);
      for (const x of refs.speakers) console.log(`  ${x.name} · ${x.register} · ${x.guide || '(no guide)'}${x.query ? `\n    ${x.query}` : ''}`);
      if (!refs.installed) console.log(`  ! ${DIALOGUE_SKILL} is not installed beside this skill or in ~/.claude/skills`);
      return 0;
    }
    if (what === 'script') {
      if (existsSync(file) && !flag(rest, '--force')) throw new Error(`${file} exists (pass --force to overwrite)`);
      const seeded = seedScript(project, ep);
      // --force re-seeds the script, never the bindings: ids created on WJI stay bound.
      if (episodes[ep]?.wji) seeded.wji = { ...seeded.wji, ...episodes[ep].wji };
      writeJsonFile(file, seeded);
    } else {
      const episode = episodes[ep];
      if (!episode) throw new Error(`${file} does not exist — seed the script first`);
      if ((episode.storyboard?.segments || []).length && !flag(rest, '--force')) throw new Error(`${file} already has segments (pass --force to reset them)`);
      writeJsonFile(file, seedStoryboard(project, episode));
    }
    console.log(`✓ ${file}`);
    return 0;
  }

  if (cmd === 'apply') {
    const what = pos[1];
    const ep = Number(flag(rest, '--ep'));
    if (what !== 'dialogue' || !ep) throw new Error('usage: apply <project> dialogue --ep N');
    const { paths, episodes } = loadProject(input);
    const file = join(paths.episodes, `E${pad2(ep)}.json`);
    const episode = episodes[ep];
    if (!episode) throw new Error(`${file} does not exist`);
    const changed = applyDialogue(episode);
    writeJsonFile(file, episode);
    console.log(`✓ ${file} · ${changed} change(s) written into the script — re-run validate --stage script --ep ${ep}`);
    return 0;
  }

  if (cmd === 'dashboard') {
    const loaded = loadProject(input);
    const outputFlag = flag(rest, '--output');
    const installed = installDashboard(loaded.paths.dir, {
      output: typeof outputFlag === 'string' ? outputFlag : undefined,
      force: Boolean(flag(rest, '--force')),
    });
    console.log(installed.copied ? `✓ ${installed.output}` : `✓ ${installed.output} (already beside project.json)`);
    return 0;
  }

  if (cmd === 'render') {
    const what = pos[1];
    const { project, episodes } = loadProject(input);
    const needEp = () => {
      const ep = Number(flag(rest, '--ep'));
      if (!ep || !episodes[ep]) throw new Error(`--ep N with an existing episodes/E0N.json is required`);
      return episodes[ep];
    };
    if (what === 'outline') console.log(renderOutline(project));
    else if (what === 'guideline') console.log(renderGuideline(project));
    else if (what === 'dialogue') console.log(renderDialogue(project, needEp()));
    else if (what === 'character') console.log(renderCharacter(project, pos[2]));
    else if (what === 'scene') console.log(renderScene(project, pos[2]));
    else if (what === 'prop') console.log(renderProp(project, pos[2]));
    else if (what === 'script') console.log(renderScript(project, needEp()));
    else if (what === 'segment') {
      const id = pos[2];
      const ep = Number((id || '').match(/^E(\d+)-/)?.[1]);
      if (!ep || !episodes[ep]) throw new Error(`segment id like E01-01 whose episode file exists is required`);
      console.log(renderSegment(project, episodes[ep], id));
    } else throw new Error('usage: render <project> outline | guideline | character C01 | scene S01 | prop P01 | script --ep N | dialogue --ep N | segment E01-01');
    return 0;
  }

  if (cmd === 'prompt' && pos[1] === 'audio') {
    const id = pos[2];
    const ep = Number((id || '').match(/^E(\d+)-/)?.[1]);
    const { project, episodes } = loadProject(input);
    if (!ep || !episodes[ep]) throw new Error('usage: prompt <project> audio E01-01 [--full|--bed]');
    const seg = (episodes[ep].storyboard?.segments || []).find((x) => x.id === id);
    if (!seg) throw new Error(`no segment ${id}`);
    const mode = flag(rest, '--full') ? 'full' : flag(rest, '--bed') ? 'bed' : undefined;
    const out = audioPrompt(project, episodes[ep], seg, mode ? { mode } : {});
    if (flag(rest, '--json')) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`# ${out.segment} · audio ${out.model} · ${out.mode} · ${round2(out.seconds)}s${out.references.length ? ` · refs: ${out.references.map((r) => `${r.label} ← ${r.entity}:${r.asset}`).join(', ')}` : ''}`);
      console.log('');
      console.log(out.prompt);
    }
    return 0;
  }

  if (cmd === 'prompt' && pos[1] === 'score') {
    const ep = Number((pos[2] || '').match(/^E(\d+)$/)?.[1]);
    const { project, episodes } = loadProject(input);
    if (!ep || !episodes[ep]) throw new Error('usage: prompt <project> score E01 [--fps 24] [--json]');
    const out = scoreSheet(project, episodes[ep], { fps: flag(rest, '--fps') });
    if (flag(rest, '--json')) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`# ${out.episode} · post soundtrack spotting sheet · ${round2(out.seconds)} s · ${smpte(out.seconds, out.fps)} @ ${out.fps} fps`);
      console.log('');
      console.log('PLANNED timeline (storyboard end to end). Conform every row to the edited video\'s real cuts before writing prompts.');
      console.log('Layers: BGE / BGM / design are made in post; "sfx in clip" and DX are already in the video — never double them; BGM ducks under DX.');
      console.log('');
      console.log('| TC in | TC out | sec | layer | segment | what |');
      console.log('| --- | --- | --- | --- | --- | --- |');
      for (const r of out.rows) console.log(`| ${r.tcIn} | ${r.tcOut} | ${r.at.toFixed(1)}–${r.end.toFixed(1)} | ${r.layer} | ${r.segment} | ${String(r.what).replace(/\|/g, '/')} |`);
      console.log('');
      console.log(`Seed Audio sections (≤ ${AUDIO_MAX_SECONDS} s each, local time 0 = section start):`);
      for (const x of out.sections) console.log(`  ${x.n}. ${x.tcIn} → ${x.tcOut} (${round2(x.seconds)} s) · ${x.segments.join(', ')}`);
    }
    return 0;
  }

  if (cmd === 'prompt' && pos[1] === 'image') {
    const { project } = loadProject(input);
    if (!pos[2]) throw new Error('usage: prompt <project> image C01|S01|P01 [--asset headshot|sheet|lighting:<state>|view:reverse|view:high|topview|state:<state>|scale] [--json]');
    const out = imagePrompt(project, pos[2], flag(rest, '--asset') || 'sheet');
    if (flag(rest, '--json')) console.log(JSON.stringify(out, null, 2));
    else console.log(out.prompt);
    return 0;
  }

  if (cmd === 'prompt' && pos[1] === 'voice') {
    const { project } = loadProject(input);
    const c = characterById(project, pos[2]);
    if (!c) throw new Error(`no character ${pos[2]}`);
    console.log(voiceSamplePrompt(c, paramsOf(project)));
    return 0;
  }

  if (cmd === 'topview') {
    const id = pos[2];
    const ep = Number((id || '').match(/^E(\d+)-/)?.[1]);
    const { paths, project, episodes } = loadProject(input);
    if (pos[1] !== 'segment' || !ep || !episodes[ep]) throw new Error('usage: topview <project> segment E01-01 [--image <top-view sheet file>] [--out <file.png>]');
    const imgPath = flag(rest, '--image');
    let image = null;
    if (imgPath) {
      const buf = readFileSync(imgPath);
      const size = imageSize(buf);
      if (!size) throw new Error(`${imgPath}: not a PNG or JPEG`);
      image = { ...size, dataUrl: `data:${size.mime};base64,${buf.toString('base64')}` };
    }
    const svg = topViewSvg(project, episodes[ep], id, image);
    const out = flag(rest, '--out') || join(paths.dir, 'topview', `${id}.png`);
    mkdirSync(dirname(out), { recursive: true });
    const svgPath = out.replace(/\.png$/i, '') + '.svg';
    writeFileSync(svgPath, svg);
    const chrome = findChrome();
    if (!chrome) { console.log(`✓ ${svgPath}\n  no Chrome / Chromium found for the PNG — set CHROME_PATH, or convert the SVG to a 1280×720 PNG yourself`); return 0; }
    const html = svgPath.replace(/\.svg$/, '.html');
    writeFileSync(html, `<!doctype html><html><body style="margin:0">${svg}</body></html>`);
    execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=1280,720', `--screenshot=${resolve(out)}`, `file://${resolve(html)}`], { stdio: 'ignore' });
    console.log(`✓ ${out}${image ? '' : '  (no --image: drawn on a plain backdrop — pass the scene’s top-view sheet before uploading)'}`);
    return 0;
  }

  if (cmd === 'prompt') {
    const id = pos[2];
    const ep = Number((id || '').match(/^E(\d+)-/)?.[1]);
    const { project, episodes } = loadProject(input);
    if (pos[1] === 'edit') {
      // Seedance 2.5 edit: change one thing in a generated clip, keep the rest.
      if (!ep || !episodes[ep]) throw new Error('usage: prompt <project> edit E01-01 --change "<what to change, to what>" [--ref "<what picture k supplies>"]…');
      const refs = rest.flatMap((a, i) => (a === '--ref' ? [rest[i + 1]] : [])).filter(Boolean);
      console.log(`# ${id} · edit · seedance-2.5-ref · --set taskMode=edit (ratio and length follow the clip; output mov) · --from <${id} video node>${refs.length ? ', then the picture node(s)' : ''}`);
      console.log('');
      console.log(editPrompt(flag(rest, '--change'), refs));
      return 0;
    }
    if (pos[1] !== 'segment' || !ep || !episodes[ep]) throw new Error('usage: prompt <project> segment|edit E01-01');
    const out = promptSkeleton(project, episodes[ep], id);
    if (flag(rest, '--json')) console.log(JSON.stringify(out, null, 2));
    else {
      // `duration: null` means auto — say so, and say what the clip was planned at.
      const dur = out.video.duration == null ? `auto (planned ${out.video.plannedSeconds}s — pass no -d)` : `${out.video.duration}s`;
      // The skeleton still has "…" to fill, so the count is a floor; seedance refuses over 10,000.
      const cap = out.video.model.startsWith('seedance') ? 10000 : out.video.model.startsWith('wan') ? 20000 : 0;
      const size = cap ? ` · ${out.video.prompt.length} / ${cap.toLocaleString('en')} chars${out.video.prompt.length > cap * 0.95 ? ' — near the cap: cut a cut or shorten the frames' : ''}` : '';
      console.log(`# ${out.segment} · video ${out.video.model} · ${out.video.ratio} · ${out.video.resolution} · ${dur}${size}${out.video.taskMode ? ` · ${out.video.taskMode} ${out.video.extends} (--set taskMode=extend --set outputFormat=mp4, after ${out.video.extends} is generated)` : ''} · refs: ${out.video.references.join(', ')}`);
      console.log('');
      console.log(out.video.prompt);
      console.log('');
      if (out.storyboard) {
        const b = out.storyboard;
        console.log(`## storyboard ${b.name} (${b.style} · faces ${b.faces} · ${b.ratio} · ${b.grid.cols}×${b.grid.rows} · ${b.grid.panels} panel(s))`);
        for (const r of b.references) console.log(`   ${r.label} ← ${r.entity}:${r.asset}  (${r.why})`);
        console.log(b.prompt.split('\n').map((l) => (l ? `   ${l}` : '')).join('\n'));
        console.log('');
      }
      for (const k of out.keyframes) {
        console.log(`## keyframe ${k.name} (${k.ratio})${k.after ? ` — after ${k.after} is generated` : ''}`);
        for (const r of k.references) console.log(`   ${r.label} ← ${r.entity}:${r.asset}  (${r.why})`);
        console.log(`   ${k.prompt}`);
        console.log('');
      }
    }
    return 0;
  }

  if (cmd === 'manifest') {
    const stage = flag(rest, '--stage');
    const { project, episodes } = loadProject(input);
    const items = manifest(project, episodes, { stage, ep: flag(rest, '--ep') });
    if (flag(rest, '--json')) console.log(JSON.stringify(items, null, 2));
    else if (!items.length) console.log('✓ nothing unbound');
    else {
      for (const it of items) console.log(`  [${it.stage}] ${it.entity.padEnd(8)} ${it.item}\n      ${it.hint}`);
      console.log(`${items.length} unbound item(s)`);
    }
    return items.length ? 2 : 0;
  }

  if (cmd === 'bind') {
    const path = pos[1], value = pos[2];
    if (!path || value === undefined) throw new Error('usage: bind <project> [--ep N] <path> <value>');
    const { paths, project, episodes } = loadProject(input);
    const ep = Number(flag(rest, '--ep'));
    let target = project, file = paths.project;
    if (ep) {
      if (!episodes[ep]) throw new Error(`episodes/E${pad2(ep)}.json does not exist`);
      target = episodes[ep];
      file = join(paths.episodes, `E${pad2(ep)}.json`);
    }
    let v = value;
    if (v === 'null') v = null;
    else if (v === 'true') v = true;
    else if (v === 'false') v = false;
    else if (v.startsWith('{') || v.startsWith('[')) v = JSON.parse(v);
    bindPath(target, path, v);
    writeJsonFile(file, target);
    console.log(`✓ ${path} = ${typeof v === 'string' ? v : JSON.stringify(v)}${ep ? ` (E${pad2(ep)})` : ''}`);
    return 0;
  }

  throw new Error(`unknown command "${cmd}" — run with --help`);
}

const isMain = process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exitCode = 1;
  }
}
