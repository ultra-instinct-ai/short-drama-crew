# Seed Audio 1.5 prompts (BytePlus) — voices, beds, dialogue scenes, video, separation, dubbing

## What the model is

Seed Audio 1.5 (`seed-audio-1.5`, BytePlus) is a **scene audio** model, not plain TTS: one prompt
coordinates speech, ambience, SFX and music in one mixed track, with timeline control over every
element. One model, three tasks (`--set audioTask=generate|separate|dub` on `wji canvas add audio`):

| Task | Input | Use |
|---|---|---|
| **generate** — T2A | text only | invent a voice or a whole scene from the description |
| **generate** — TI2A | text + exactly **1 image** (alone) | a character's voice from the face — the dry voice sample from the headshot |
| **generate** — TA2A | text + up to **6 reference audios** | lock recurring voices as `@Audio 1..6` |
| **generate** — TV2A / TAV2A | text + **1 video** (± up to 6 reference audios) | voice-over, Foley, ambience and score for a picture; can also return the dubbed video |
| **separate** | 1 mixed audio | split into named tracks (dialogue / music / SFX …) |
| **dub** | 1 video (Chinese or English speech) | translate and re-voice in another language, same voices; also returns the dubbed video and subtitles |

- Prompt guide: https://ai.byteplus.com/ark/region:ap-southeast-1/docs/seed-audio-1-5-prompt-guide
- Model page: https://ai.byteplus.com/ark/region:ap-southeast-1/docs/seed-audio-1-5

## Limits

- Prompt ≤ **10 000** characters; a track ≤ **6 min** (separation: input ≤ 6 min — split long audio
  into 45–60 s clips for cleaner results).
- References: 1 image **alone**; or up to 6 audios (each 2–30 s, ≤ 180 s in all; preset voice IDs
  count toward the 6); or 1 video (4–360 s) with or without the audios. Never an image with audio or
  video.
- `@Audio N` follows the `--from` order of the audio nodes (canvas `@audio1` is sent as `@Audio 1`).
- **Every spoken line must be written out in full, in quotes.** A speech prompt without the exact
  words is rejected (`SpeechContentNotSpecifiedByPrompt`) — this includes a video-to-audio prompt over
  people talking: either quote what they say, or write `No speech.`
- Spoken lines stay **verbatim in their own language** (never translated); name the accent in the
  speaker's tags (standard Mandarin, 台湾国语, Hong Kong Cantonese, …). The brief around the lines
  and a bed with no voices may be written in English.
- Billing per output minute: generate $0.15, with a video $0.90, dub $0.60, separation $0.05 per
  track. Dub has no Cantonese upstream — WJI's 粵語 dub transcribes and translates with an LLM first
  and is billed at the video rate.

## The grammar every prompt shares

- **Speaker line:** `Name (@Audio N or a voice descriptor, emotion, delivery): "exact line"` —
  directions in parentheses outside the quotes, spoken text inside them. The model reads only the
  quoted text; say so when a prompt is busy: `Speak only the quoted dialogue; do not read names,
  timecodes or directions aloud.`
- **Non-verbal sounds** go in the parentheses or inline: a soft inhale, a slow exhale, rapid
  panting, a soft chuckle, an involuntary laugh, a soft sigh, sobbing, soft throat clearing, a gasp,
  a grunt of effort — and say when (before speaking, during a pause, after the line). Inline tags
  such as `<soft breath>` work inside a timeline line.
- **Pauses:** a speaker line with no text — `Mara (silent pause, growing fear):` — or a `[Pause]` row.
- **Emotion shifts** inside a line: `(trying to stay annoyed, then laughing)`.
- **Timecodes:** `[0.0s:4.9s]` (seconds) or `00:00-00:24` (mm:ss) in front of an element pin it.
  Prose works too: "begins at exactly 20 seconds", "At exactly 25 seconds, stop the BGM abruptly
  with no fade".
- **Negative constraints are explicit:** `No music, no SFX, no room reverb.` · `No speech or music.`
  · `No dialogue, no vocals, no narration.`
- **Avoid vague adjectives** (pleasant, sophisticated, nice). Give age, vocal weight, emotion, pace.

## Three levels of detail

1. **Simple description** — a short voice-over, a simple ambience: subject + auditory character +
   constraints.
2. **Audio script** — event order and interplay (monologue, narration, an action scene): opening
   sound and setting → speech, SFX and music in sequence → transitions → how it ends. Template:
   "In a [style] [setting], first hear [opening sound], followed by [line or sound]. When [event],
   [another sound] enters and [builds / fades / approaches / recedes]. End with [how speech, music
   and ambience resolve]." Open a drama with a genre tag: `Cinematic drama.`
3. **Timeline** — exact starts, lengths and overlaps (dialogue scenes, scores over an edit):

```
[General Requirements]
<purpose, style, target duration>. Speak only the dialogue. Do not read character names, timecodes or instructions aloud.
[Speakers]
<Name>: <perceived age, vocal gender, timbre, typical speech characteristics>.
[Timeline]
00:00-<end> [Background] <setting, continuous ambience, acoustics, distance, volume>.
00:00-<t> [Music] <style, mood, instruments, tempo, how it enters / exits, kept low under speech>.
<a-b> [Sound Effect] <source, texture, distance, change over time>.
<a-b> <Name> (<emotion, pace, pauses, emphasis>): "<line>"
<a-b> [Pause] <who stops speaking, which background continues>.
<a-b> [Ending] <which sounds remain and how each layer ends>.
```

Omit the categories a track does not need.

## Character voice design (traits)

`A [age + vocal gender] voice in a [register], with a [texture] tone and [distinctive traits].
Convey [emotion or its progression], speaking at [pace and pause pattern].`

- Age / gender: child's, teenage, in their twenties / thirties, middle-aged, elderly; male, female, androgynous.
- Register: deep, mid-to-low, mid-range, mid-to-high, high, piercing.
- Texture: full-bodied, resonant, rich, light, smooth, slightly husky, raspy, gritty.
- Traits: breathy, slightly nasal, light vocal fry, subtle tremor, crisp or relaxed articulation.
- Emotion: calm, gentle, curious, hesitant, delighted, sad, tense, angry, resolute, restrained, offhand.
- Pace: slow, unhurried, normal, slightly brisk, hurried, natural pauses, speeding up, slowing at
  sentence ends.

Always give age range, vocal weight, emotion and pace; add a delivery tag on every dramatic line.

## Dry voice sample (one per speaking character — TI2A on the headshot)

Fill the traits first: age + gender, identity, personality, timbre, pitch, pace, accent, emotion,
and what the character is doing *at this moment*. Then write, in the character's language:

```
（年龄+性别；身份；性格；音色；音高；语速；口音；情绪；此刻<direction>；干声，无配乐无音效）“<8–12 字台词>”
```

- The bracket is followed, not spoken; only the quoted line is spoken. Keep quote marks out of the
  bracket — there they would be read aloud.
- The line is new, in character, 8–12 characters, about 3–5 s, never a line from the episode (the
  sample must stay neutral enough to reuse).
- One emotion, one controlled detail. Extreme adjectives (歇斯底里, 极度…) hurt naturalness.
- Exactly one reference: the approved headshot. No bed, no music, no SFX.

Also write a one-clause **English voice direction** (≤ 160 chars) for video prompts, e.g.
`young woman, quiet and slightly fast, clipped phrase ends, guarded and tired, standard Mandarin`.

## Bed (ambience + SFX + music, no voices)

The score over the edit is a bed per section of the episode (`mix-over-video.md`; `voiceSamplePrompt` / `audioPrompt` in `../../short-drama-core/scripts/short-drama.mjs` derive the sample and per-segment prompts); 0.0 s = the
section's start. Order: one setting line with the length → ambience pinned to the whole section →
music → sound-design hits → the closing line.

```
<setting, time, room acoustics>. <N> seconds.
[0.0s:N s] Ambience, continuous: <room tone, 2–4 concrete sources, distance, volume>.
[a s:b s] SFX: <concrete event — source, texture, distance; onomatopoeia welcome>.
Music, instrumental: <purpose, style, mood, instruments, tempo>.
[a s:b s] Music enters / swells / ducks / drops out / falls silent / ends …
No dialogue, no vocals, no lyrics, no narration, no sound effects already in the picture.
```

- 3–5 SFX per scene: at least one ambient layer and two event effects; name them by mechanism and
  texture (`a dull wooden knock`, `zzzip`, `clack`, `whoom`), not by a visual object.
- Ambience vocabulary: subtle reverb, long reverberation, vast hall; steady rain, distant traffic,
  crowd murmur; close and clear, distant and indistinct, muffled through a wall; throughout,
  occasional, gradually intensifying, slowly fading out.
- Music vocabulary: dialogue underscore, cinematic orchestral, acoustic folk, light jazz; piano lead,
  string bed, light percussion, synth pad; slow / around 72 BPM; enter after the line, build in
  layers, soften under dialogue, stop abruptly, resolve, slowly fade out.
- Keep the ambience continuous across the clip joins of a scene — that is what hides them.
- Write "ducks to a whisper" rather than mentioning dialogue in a bed — a mention of speech invites
  the model to add voices.
- Sung vocals are not reliable; keep music instrumental.

## Dialogue scene (the exact lines in connected voices — TA2A)

1. **Setting** — place, time, acoustics / room tone.
2. **Speakers** — `@Audio N` per speaker, in connection order, with the voice traits.
3. **Exact lines** — verbatim from the script, nothing added, each in quotes.
4. **Timing** — the length; each line starts about 0.5 s after its cut begins; a line takes about
   `characters ÷ 4.5` seconds, plus any written pause (……).
5. **Layers** — optional ambience, one music bed kept low under speech, only story-critical SFX
   (omit them all for a dialogue-only re-record).
6. Close with `Speak only the quoted dialogue; no other voices.`

```
Cinematic drama. Night-shift convenience store, 3 a.m., small tiled room, close and slightly reverberant. 11 seconds.
[0.0s:11.0s] Ambience, continuous: low refrigerator hum, electrical buzz of fluorescent tubes.
[3.5s:5.3s] 老陳 (@Audio 1, man in his late fifties, standard Mandarin, slow and warm, as if only in passing): "又是你值夜班。"
[7.5s:9.1s] 林小夏 (@Audio 2, 24-year-old woman clerk, standard Mandarin, quiet, slightly fast, clipping the end): "你昨晚幾點走的？"
Speak only the quoted dialogue; do not read names, timecodes or directions aloud. No other voices.
```

## Video to audio (TV2A / TAV2A)

Connect the edited video (and the voice samples, as `@Audio N`). The model follows the picture's
actions and rhythm; the prompt says what to add and what to leave out.

- Open with `Setting:` and the exclusions (`Do not add non-diegetic music.` / `No speech.`).
- Then the room tone, then events in order (`Cut to …` for a new shot), each SFX on its action, each
  line as a speaker line with the exact words.
- Timed music cues in prose or timecodes ("A suspense score begins at exactly 20 seconds …").
- People talk on screen but no line is wanted → write `No speech.` (otherwise the request fails).
- Price: $0.90 a minute; the result can come back with the dubbed video (`output_video`).

## Track separation

Say how many tracks and what each **keeps**; exclusions are only supplementary.

```
Please export 3 tracks: Track 1 for all speech, Track 2 for the background music, Track 3 for all sound effects.
```

- Describe targets by what is audible only (gender, age group, pitch, timbre, the lines they say) —
  not clothing, position or appearance.
- Broad targets merge into one track unless split; number the tracks.
- Name specific effects (`a metallic sword-unsheathing sound`), not "ambient sound".
- Same-gender or similar voices, cartoon voices, or 3+ speakers: quote the target speaker's lines;
  in long audio give **all** their lines, or other voices leak in.
- To keep singing in the music track, say so; for pure BGM say `background music in one track`.

## Translation dubbing

The `dub` task needs one video with Chinese or English speech and a target language. It keeps each
speaker's voice and timing, optionally boosts dialogue, and accepts a glossary (`原文=譯文` per line)
or custom subtitles (not both). 粵語 runs as an LLM transcript → generate-with-video, billed at the
video rate, with weaker lip-sync.

## On WJI (the Operator runs these; ask before every generation)

```bash
# voice sample — the headshot is the one reference (TI2A)
wji canvas add audio -c <characters> -n "C01 voice" --from <C01 headshot> -m seed-audio-1.5 --prompt-file C01-voice.txt
# bed / dialogue scene — voices connected in speaking order become @Audio 1, @Audio 2 …
wji canvas add audio -c <E01> -n "E01 score 1" -m seed-audio-1.5 --prompt-file E01-score-1.txt
wji canvas add audio -c <E01> -n "E01-02 dialogue" -m seed-audio-1.5 --from <C02 voice> <C01 voice> --prompt-file E01-02.txt
# video-to-audio over the locked edit (no speech unless the lines are quoted)
wji canvas add audio -c <E01> -n "E01 score v2a" -m seed-audio-1.5 --from <E01 edit> --prompt-file E01-v2a.txt
# separate a mix / translation-dub a video
wji canvas add audio -c <E01> -n "E01 stems" -m seed-audio-1.5 --from <E01 mix> --set audioTask=separate -p "Please export 3 tracks: Track 1 for all speech, Track 2 for the background music, Track 3 for all sound effects."
wji canvas add audio -c <E01> -n "E01 EN dub" -m seed-audio-1.5 --from <E01 edit> --set audioTask=dub --set target_language=en
```

## Which track a project needs

- Video model that speaks the dialogue itself (Wan 3.0 Ref, Seedance): the clips carry the lines,
  ambience and in-picture sounds, no music; after the edit, a **bed per section** of the episode
  (≤ 6 min) for BGM, BGE and sound design — or one TV2A pass over the edited video when the cut is
  final. Match the BGE to the clips' own ambience.
- Silent video model, or a radio-drama / audio-only version: a **dialogue scene** per segment for
  the lines; the music still comes from the beds over the edit.

## Soft check after generation

Right speaker on each line, right language and accent, no extra or missing lines, nothing past the
track's length, music under speech, no invented narrator on a bed.
