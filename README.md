# Stark Choppa

A prompt-driven AI video editor. Describe the edit in plain English and Stark Choppa builds it on a real multi-track timeline. It can also learn an editing style from any reference video, cut multicam footage like a pro NLE, find shorts in long videos, and schedule posts to your social accounts.

![Stark Choppa editor](docs/editor.png)

## What it does

| Area | What you get |
| --- | --- |
| **Reality show, documentary, travel vlog** | Hand over a whole folder of phone footage and pick a kind (or type "make this a reality show"). It works out which clips are confessionals, scenes or just visuals, puts them in the order they were filmed, and builds scenes with each confessional next to the moment it talks about. Teaser, title, day and place cards, name tags, cutaways while people keep talking, music under speech, matched volume and color. Every clip shows what it was taken for, and you can change it. |
| **Prompt box** | "Top left, drop down #1, #2… every time I mention the tip number, slide up at the end of that clip, put them on V6, ding on each." The AI turns requests into timeline operations: animated text, counters (with linear / exponential easing), flashes, sound effects, style changes, pause removal, aspect changes. Uses the transcript to time things to what you say. |
| **Talk to edit** | Turn it on (Shift+M) and keep talking while you watch: "stop", "go to where she says garlic bread", "cut here", "delete this clip", "make it louder", "undo". Anything else goes to the planner, in order. Changes to the whole edit ask for a yes first. While the video plays, start with "Choppa" so its own voices are ignored. Works in Chrome and Edge, which may send speech to their maker to turn it into text. |
| **Multi-track timeline** | V1 main cut plus overlay tracks V2+, audio tracks A1+ with waveforms. Split (S), slow motion and speed-up, trim, delete with ripple, drag items between tracks, undo/redo, hide/mute tracks, drag sounds from the library. |
| **Style learning** | Paste a link (YouTube, TikTok, Instagram, Vimeo… via yt-dlp) or upload a file. Stark Choppa measures cut pace, shot length distribution, pause trimming, loudness, color and framing; the AI studies sampled frames for captions, punch-ins and graphics. Saved as a preset, grouped by **video type** or **creator**, editable. |
| **Apply a style** | Re-cuts your footage: removes pauses, cuts to the learned rhythm (snapping to natural scene changes), adds punch-in zooms, sets aspect, color grade and caption style. |
| **Multicam** | Select 2+ angles and Stark Choppa syncs them automatically by audio cross-correlation. A live angle viewer shows every camera; click or press 1–9 to cut to an angle at the playhead. Auto-switching picks the camera whose speaker is loudest. |
| **Full podcasts** | Auto edit spots a multicam or long recording and keeps the whole conversation: it trims only the dead air where recording starts and stops (the AI double-checks with the transcript), cuts cameras just before whoever starts talking (no shot under ~2s, wide shot for crosstalk, short cutaways on long answers) and color matches every camera to one reference. |
| **Sound library** | 40 sound effects with a use for each (stings, fails, wins, tension, hits, photo clicks) 8 built-in tunes and 51 songs, all free to publish ([credits](server/assets/CREDITS.md)). Story edits place them on punchlines and reveals, never on a cut just because it is a cut. |
| **A series from one shoot** | Upright footage becomes a few short episodes (usually 3 or 4, 3 minutes or less each), with small moments folded into bigger ones; a little footage becomes one short video. Ask for one long video, a number of episodes or one for every activity and you get that. "Make it 3 episodes" works afterwards too. The menu at the top switches between them. |
| **Memes** | Search well-known memes, add top and bottom words, and drop one in full screen or over the talking. Put your own in a folder called `memes` and link it. |
| **Reality show looks** | Family names with taglines, name tags, chapter cards and titles that sit on the picture. Double-click any words in the preview to change them. |
| **Matched sound** | Clips in an edit are brought to the same loudness, and music dips under talking. |
| **Photos** | Photos and flyers import next to video: as a title picture, a held shot or a run of snapshots. |
| **Edit files** | **Save edit** writes the edit without the footage; **Open edit** opens it in another copy of the project and finds the clips by name. |
| **Audio** | Pick which camera or recorder track is the sound for the whole edit. One-click fixes: fill left with right (and the reverse), mono, swap L/R, level, even out volume, clear voice, reduce noise. Import music or voice-overs (wav, mp3, m4a, flac…) onto audio tracks with volume, fades and automatic lowering under speech. |
| **Auto clips** | Scores a long video for energy, speech density and visual change (or, with a transcript, the AI picks hook-to-payoff moments). Open any clip as a 9:16 short with captions. |
| **Export** | Renders the whole timeline with ffmpeg: crops/zooms, grade, animated text and counters, flashes, burned-in captions, mixed sound effects. Long videos are made in short pieces, so an hour works like a minute, and an export that was interrupted or changed a little only redoes what is missing. One broken clip becomes a note, not a failed export. The finished file is checked for black or frozen picture, silence and clipping, with times to look at. |
| **Phone footage** | iPhone and Android HDR is converted to normal color, filming times are read from the files, upright clips in a wide frame sit over a soft copy of themselves. |
| **Transcripts** | Written on your own computer for free with an open speech model (one download of about 490 MB the first time). With an ElevenLabs key, ElevenLabs is used instead. |
| **Schedule** | Personal social calendar: accounts, a composer, a week view and a queue. YouTube can auto-post with your own API credentials. Other platforms run in reminder mode: when it's time you get a notification with the video and caption ready. |

## Quick start

Requirements: Node 22+ and (optional) ffmpeg/ffprobe on your PATH. Without them the editor uses a copy of ffmpeg bundled through npm. For links you also need [yt-dlp](https://github.com/yt-dlp/yt-dlp).

```bash
npm run setup          # install server + web deps
cp server/.env.example server/.env   # optional: add API keys
npm run dev            # API on :8787, editor on http://localhost:5173
```

On Windows (PowerShell):

```powershell
# in a normal (not administrator) PowerShell window
winget install OpenJS.NodeJS.LTS; winget install Git.Git
# close and reopen PowerShell, then:
git clone https://github.com/mrstarkitsperfect/SUPER-EDITOR.git; cd SUPER-EDITOR
# already have it? then instead: cd SUPER-EDITOR; git pull
npm run setup
copy server\.env.example server\.env; notepad server\.env
npm run dev
```

ffmpeg comes bundled. To use your own build instead, put it on PATH or set `FFMPEG_PATH` / `FFPROBE_PATH` in `server/.env`.

Production-style single server:

```bash
npm run build && npm start   # serves the built editor from http://localhost:8787
```

### Keys (all optional)

| Variable | Enables |
| --- | --- |
| Ollama (no key) | The free AI, on by default: runs on your own computer, nothing is sent anywhere, nothing is billed. Install [Ollama](https://ollama.com), then `ollama pull qwen3.5:9b` (needs a graphics card with about 8 GB; slower without one). Without it, Stark Choppa uses measured styles and built-in rules. |
| `ANTHROPIC_API_KEY` | Optional and paid: Claude instead of the free AI. A key alone spends nothing; pick "Claude (paid)" at the top of the editor. Story edits say what Claude cost. If credit runs out halfway, the finished episodes are kept and running the same edit again only pays for the missing ones. |
| `ANTHROPIC_WORKSPACE_ID` | Only needed if Claude says your key "is not scoped to a workspace". Easier fix: make a regular key (starts with `sk-ant-api`) in the Claude Console under Settings > API keys. |
| `ELEVENLABS_API_KEY` | Transcripts by ElevenLabs instead of the free one on your computer. |
| `YOUTUBE_CLIENT_ID` / `_SECRET` / `_REFRESH_TOKEN` | YouTube auto-posting. Create an OAuth client in Google Cloud, enable YouTube Data API v3, and get a refresh token with the `youtube.upload` scope (for example with the OAuth Playground). Uploads are private by default (`YOUTUBE_PRIVACY`). |

TikTok and Instagram auto-posting require an approved developer app (TikTok Content Posting API, Meta Graph API). Until then those accounts use reminder mode.

## Architecture

```
web/      React + TypeScript (Vite). Timeline, preview, prompt box, pages.
server/   Node + Express (tsx). Media pipeline, analysis, AI planning, render, scheduler.
shared/   Types used by both (timeline model, presets, posts).
```

- **Analysis** (`server/src/ffmpeg.ts`): scene-change detection, silencedetect, EBU R128 loudness, signalstats color, RMS audio envelope.
- **Style learning** (`style.ts`): turns analysis into a `StyleProfile`; the AI refines it from keyframes with structured outputs.
- **Edit engine** (`engine.ts`): deterministic. The AI only emits parameters and operations; this module applies them (silence trimming, rhythm cutting, punch-ins, multicam switching, captions).
- **Planner** (`planner.ts`): the AI converts the prompt + timeline + transcript into typed operations; a rule-based fallback runs without one.
- **Multicam** (`multicam.ts`): onset-envelope cross-correlation for sync with a confidence score.
- **AI** (`ai.ts`, `localai.ts`): every question goes to the free AI through Ollama, or to Claude when picked. `storysmall.ts` holds the story steps cut into small questions for the free one.
- **Story** (`story.ts`, `formats.ts`): logs every clip, plans scenes, lays them on the timeline. The AI looks at stills and transcripts; sound, words, movement and filming time decide without one. `formats.ts` holds what belongs to each kind of show.
- **Transcripts** (`transcribe.ts`, `speech-worker.mjs`): NVIDIA Parakeet v3 (CC BY 4.0) through sherpa-onnx, in its own process. `STYLECUT_LOCAL_SPEECH=0` turns it off.
- **Render** (`render.ts`, `ass.ts`): pieces of up to a minute, cached in `data/render`, joined without re-encoding.
- **Scheduler** (`social.ts`): checks the queue every 30s and posts or flags posts as ready.

Data lives in `server/data/` (media, thumbnails, exports, `db.json`).

## Notes

- Only analyze reference videos you have the right to use; check each platform's terms before downloading from links. Reference files are deleted after analysis by default (only the measurements are kept).
- Stark Choppa is an original product (formerly Stylecut). It is inspired by the category (prompt-based editors, multicam NLEs, clip finders) but shares no code, branding or assets with any of them.
