# Reevz Editz

A fast personal video editor for making YouTube videos and Shorts.

**Edit video**: cut, arrange and layer videos, pictures and songs on a timeline of tracks, as
in the Edit page of DaVinci Resolve, then export it as one MP4.

- **Tracks and layers.** Any number of video tracks (V1, V2…) and sound tracks (A1, A2…).
  Higher video tracks are drawn over lower ones; all sound tracks are heard together. Drag a
  clip up or down onto another track, or past the top or bottom track to make a new one. On the
  left of each track, the eye hides a video track and the speaker mutes a sound track (both are
  then left out of the export); **+ Video track** and **+ Sound track** add one, and × removes one
  with its clips.
- **Locked tracks.** The padlock on the left of a track locks it, as in other editors: its clips
  are striped and can't be selected, moved, trimmed, cut or deleted, nothing can be dropped onto
  it, and edits that reach across tracks (splitting every track, deleting In to Out, closing a
  gap) leave it exactly as it is. It still plays and exports; it can still be hidden or muted.
- **Media.** Import videos, pictures and songs, or drop them on the window. Drag one onto a
  track, or press + to put it at the playhead on the lowest track that's free there; over a
  video, that makes it an overlay. The first video sets the edit's size and frame rate; other
  sizes are fitted inside the frame. Pictures start 5 seconds long and can be trimmed to any length.
- **Inspector.** Set the selected picture's position, size and opacity, or put it in a corner as
  a picture-in-picture in one click; drag it in the viewer to move it, or drag a corner to resize
  it. Sound clips have a volume.
- Split clips with the blade (`Shift`+click cuts every track) or at the playhead with `Ctrl+B`,
  and mark a range with `I` and `O`.
- Delete clips or a range two ways, as in Resolve: `Backspace` leaves a gap, `Delete` (ripple
  delete) closes it up. Click a gap and press either to close it.
- Drag a clip to move it (it covers what it lands on); hold `Ctrl` while dragging to re-order
  instead, and the other clips make room. `Alt+←`/`Alt+→` swap a clip with its neighbour.
- A video's picture and sound are separate clips from the moment it's put on the timeline:
  click either one to move, trim, cut or delete it on its own. Each sound clip shows the name of
  the video it came from. To work on both, drag a box across them from empty space (or
  `Ctrl+click`): selected clips move and delete together, and their edges that line up trim
  together.
- Drag a clip's edge to trim it; with the trim tool (`T`) what follows moves along too.
- The timeline shows each clip's pictures or waveform, zooms from the whole edit down to
  single frames, and snaps to cuts, the playhead and the marks. Undo and redo everything.
- Playback lays the tracks over one another and mixes their sound as it plays, straight across
  cuts and gaps, so what you hear and see is what you will export. The button at the bottom
  right of the viewer (or `F`) plays it full screen; `Esc` leaves.
- Every cut lands on its exact frame. The video is re-encoded as high-quality H.264 in one
  FFmpeg pass: about 10× faster than real time at 1080p and 2.5× at 4K, re-ordered or not.
  Overlays, other sizes and frame rates, and the sound mix are done in the same pass.
- Settings, at the bottom of the sidebar, lists every tool's keyboard shortcuts; other settings
  will go there too.

**Song over video**: add part of a song to a video, or turn one image into a
music video. Pick the part of the song on its waveform, preview it with the video, set the
volumes, and export an MP4.

- A video's picture is copied as it is, so it keeps full quality and a 3-minute video exports
  in about a second.
- An image becomes a video at its own size (scaled down to fit 4K if larger). A 3-minute 4K
  video takes about 2.5 seconds.
- Sideways phone videos and photos come out upright.

**Counter overlay**: show a running count on a video (juggles, reps, goals, laps, anything)
and burn it in.

- Play the video and press `Space` (or **Count**) each time it happens; slow it to 0.25× or
  step a frame at a time with `←`/`→` for fast moves. Each count lands on the exact frame that
  was on screen. `↑`/`↓` jump between counts, `Backspace` takes one back, and the Counts list
  goes to or deletes any of them. Undo and redo everything.
- The counter: words after the number (or none), the number to start at, a dark, light or plain
  style, and its size. Drag it on the video (it snaps to the middle) or pick one of nine places;
  it stays inside the picture and grows away from the edge it's near.
- The look is kept for next time, and so are each video's counts (for the last 20 videos), so a
  long count survives closing the app.
- The export keeps the video exactly as it was apart from the counter: the same size (odd sizes
  and non-square pixels included), every frame at its own time (so the same frame rate, steady
  or not), 10-bit HDR stays 10-bit (as HEVC), and the sound is copied. The counter is drawn by
  the same code as the preview, so it looks exactly as previewed. A minute of 1080p at 30 fps
  exports in about 12 seconds.

## Run it

You need [Node.js](https://nodejs.org), [Rust](https://rustup.rs) and FFmpeg
(`winget install Gyan.FFmpeg`).

```sh
npm install
npm run dev          # opens the app; changes to the UI or Rust reload it
npm run build        # makes the Windows installer
```

The installer is written to
`%LOCALAPPDATA%\reevz-editz-target\release\bundle\nsis\`. Rust's build output goes to
`%LOCALAPPDATA%\reevz-editz-target` rather than into OneDrive (see `scripts/env.mjs`).

```sh
npm test             # UI unit tests, then Rust unit tests
npm run test:ui      # only the UI unit tests (the timeline's and counter's rules)
npm run test:media   # also runs real FFmpeg exports on generated clips
npm run check        # type-checks the UI
```

## How it's built

| Part | Choice | Why |
|---|---|---|
| App shell | [Tauri 2](https://tauri.app) | A Rust app with a web UI. Small (a few MB) and starts fast, using Windows' own WebView2. |
| Core | Rust + Tokio | Runs FFmpeg, streams progress, cancels, and reads waveforms without blocking the UI. |
| Media engine | FFmpeg | The industry standard. Copies video without re-encoding whenever it can. |
| UI | Svelte 5 + TypeScript + Vite | Compiles to plain, fast JavaScript with very little code per screen. |

### Folders

```
src/                          the UI
  App.svelte                  the window: sidebar of tools, and the open tool or Settings
  app.css                     colours, buttons and sliders (dark and light themes)
  lib/core/                   talking to Rust: media.ts, jobs.ts, files.ts, errors.ts
  lib/ui/                     shared pieces: Card, Toggle, Slider, FileTile, Icon…
  settings/                   Settings: sections.ts lists its sections (Shortcuts first)
  features/
    registry.ts               the list of tools; add or remove one here
    edit-video/               the timeline editor
      timeline.ts             the rules for clips and tracks: split, delete, move and trim,
                              and what plays when (no UI; tested)
      state.svelte.ts         the media, the edit, the marks, undo and redo, and the zoom
      Viewer.svelte           plays the edit: a layer per video track (two <video>s taking
                              turns at cuts) and two <audio>s per sound track
      Timeline.svelte         the tracks, drawn on a canvas, and the editing tools
      MediaPanel.svelte       the imported files, to drag onto the tracks
      InspectorPanel.svelte   position, size, opacity and volume of the selected clips
      EditVideo.svelte        its screen and keyboard shortcuts (listed in shortcuts.ts)
    song-over-video/          everything for this tool
      index.ts                its name and icon in the sidebar, and its shortcuts
      state.svelte.ts         what it knows and its rules
      api.ts                  its Rust command
      SongOverVideo.svelte    its screen, built from Preview, Waveform, SongPart, …
    counter-overlay/
      index.ts                its name and icon in the sidebar, and its shortcuts
      counter.ts              the rules: which number shows on which frame, and where the
                              counter sits (no UI; tested)
      badge.ts                draws the counter, for the preview and the export alike
      state.svelte.ts         the video, the counts, undo and redo, and what's kept
      Stage.svelte            the video with the counter over it, the transport and Count
      CounterOverlay.svelte   its screen and keyboard shortcuts

src-tauri/src/                the Rust side
  main.rs                     starts the app and lists every command
  error.rs                    one error type, with messages written for you
  jobs.rs                     long tasks: progress events and cancel
  engine/                     shared media tools
    ffmpeg.rs                 finds and runs FFmpeg
    probe.rs                  reads a file's size, length, rotation, pixel format…
    waveform.rs               a sound's waveform
    thumbnails.rs             a video's pictures for the timeline, as one tiled image
    render.rs                 runs an export's FFmpeg steps and writes the file safely
    scratch.rs                temporary folders for in-between files
  features/
    edit_video/
      mod.rs                  the export command
      plan.rs                 the one-pass FFmpeg render: each track joined up, the pictures
                              laid over one another and the sound mixed, with tests
      media_tests.rs          checks every kept frame of real exports
    song_over_video/
      mod.rs                  the export command
      plan.rs                 the FFmpeg steps for an export, with tests
      media_tests.rs          end-to-end tests with real FFmpeg
    counter_overlay/
      mod.rs                  the export command
      plan.rs                 lays the counter's pictures over the video at exact times
                              (a concat list), keeping its size and frames, with tests
      media_tests.rs          checks the counter changes on the marked frames, and that
                              size, frame rate, 10-bit colour and sound are kept
```

### Adding a tool

1. **UI:** make `src/features/<tool>/` with an `index.ts` that exports a `Feature`
   (see `song-over-video/index.ts`), and add it to `src/features/registry.ts`.
2. **Rust:** make `src-tauri/src/features/<tool>/mod.rs` with its `#[tauri::command]`s, add it
   to `features/mod.rs`, and list the commands in `generate_handler!` in `main.rs`.
3. Long tasks take a `job_id` and a `Channel<JobEvent>` and use `jobs.start(...)`, so the UI
   gets progress and cancel for free (`startJob` in `src/lib/core/jobs.ts`).

Removing a tool is the reverse: delete its folders and its lines in those lists.

### YouTube uploads (planned)

Uploading fits the same pattern as an export: a `publish/youtube` module in Rust with an
`upload` job command that streams progress over a `Channel`, using YouTube's resumable upload
API. Signing in would use Google's OAuth flow through the browser, with the refresh token kept
in Windows Credential Manager. A workflow such as "export, then upload as a Short" chains the
two jobs.

## Development notes

- In development builds, `window.__reevz.editVideo`, `.songOverVideo` and `.counterOverlay`
  expose the tools' state, and setting
  `window.__reevzSavePath` answers the next save dialog. This lets automated checks drive the
  app through WebView2's DevTools port: start it with
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223`.
- Sound is exported as AAC at 192 kbps with Windows' own encoder when it works (several times
  faster than FFmpeg's), falling back to FFmpeg's. YouTube re-encodes sound to about 128 kbps.
