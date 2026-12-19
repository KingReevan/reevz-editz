//! Turns the timeline into one FFmpeg run.
//!
//! The edit is made of tracks, as in any video editor. Picture tracks hold clips of videos and
//! still pictures: V1 at the bottom, and each track above drawn over the ones below, so a clip
//! there covers them, or (made smaller, moved or faded) sits over them as an overlay. Sound tracks
//! are all heard together.
//!
//! Each track is built on its own from start to end: its clips, and gaps between them (black on
//! the bottom track, see-through above it, silence on sound tracks). Then the picture tracks are
//! laid over each other, bottom first, and the sound tracks mixed.
//!
//! Each clip starts and ends exactly on the frames chosen on the timeline, so the picture is
//! re-encoded (H.264 at high quality; YouTube re-encodes uploads anyway).
//!
//! Reading: a file is opened once for each "chain" of a track's clips that moves forward through
//! it in timeline order. A chain is read in one pass from just before its first frame, and each
//! clip is trimmed out of it; nothing is held in memory waiting for a later clip. A clip that
//! jumps back (or far ahead) starts a new chain, which jumps straight to it. Only the picture or
//! only the sound is read from each opening. A still picture is read once for each of its clips.
//!
//! Video cuts sit half a frame before each chosen frame. A frame's timestamp then can't land a
//! hair either side of the cut through rounding, so exactly the frames shown on the timeline are
//! kept. A video at another frame rate is cut on the timeline's frames and changed to its rate.
//! Sound is cut to the sample, with tiny fades at each cut so it doesn't click.
//!
//! A picture clip can fade in and out: its see-through part grows and shrinks, so it fades into
//! what's below it (black, on the bottom track). Fades longer than the clip share it.
//!
//! Text clips come drawn by the UI, as PNG pictures in the request (`texts`), so the export shows
//! them exactly as the viewer did. They are written to files (see `text_files`) and then are
//! sources like any still picture, after the request's files.
//!
//! Graphics (titles, icons, timers the edit draws itself) come drawn by the UI as PNG pictures,
//! at the size they show. A graphic that never changes is a still picture. One that does (a
//! timer) is a list of pictures, each shown for a number of frames, which FFmpeg reads as a
//! video (a concat list): `graphic_files` writes them, and they follow the files and texts in the
//! list of sources.
//!
//! Pure, but for `text_files` and `graphic_files` handing back the files to write: so every case
//! is easy to test.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::{
    engine::{
        png::{base64, png_size},
        probe::{MediaInfo, MediaKind},
        render::{check_output, Step},
    },
    error::{AppError, AppResult},
};

/// Frame rate used when neither the edit nor its videos say.
const DEFAULT_FPS: f64 = 30.0;
/// Frame size used when the edit has no video to take it from.
const DEFAULT_SIZE: (u32, u32) = (1920, 1080);
/// The largest frame side accepted (8K).
const MAX_SIDE: u32 = 7680;
/// Fade at each cut, in seconds: too short to hear, long enough to stop a click.
const CUT_FADE: f64 = 0.012;
/// Extra seconds read past a chain's last frame, so nothing at the end is cut short.
const READ_MARGIN: f64 = 1.0;
/// A chain reads through gaps in the video up to this long (seconds); past it, jumping is quicker.
const PICTURE_SKIP: f64 = 10.0;
/// Sound decodes so fast that reading through is almost always quicker than opening again.
const SOUND_SKIP: f64 = 120.0;
/// Past this many openings of one file on one track, chains read through longer gaps instead.
const MAX_PICTURE_INPUTS: usize = 8;
/// With more video openings than this, each decodes with fewer threads, to keep memory down.
const FEW_INPUTS: usize = 2;
/// Past this many separate stretches, an overlay is worked out on every frame rather than only
/// where its track has clips (the list would get too long).
const MAX_SPANS: usize = 40;
/// A filter graph longer than this goes in a file: Windows limits a command line to 32,767 characters.
const LONG_GRAPH: usize = 12_000;
/// AAC at 192 kbps: plenty for YouTube, which re-encodes sound to about 128 kbps.
const AUDIO_BITRATE: &str = "192k";
/// Most pictures a request's graphics may have: a timer to the hundredth changes on every frame.
const MAX_GRAPHIC_PICTURES: usize = 20_000;
const STEREO_48K: &str = "aformat=sample_rates=48000:channel_layouts=stereo";
/// Most text pictures one export takes.
const MAX_TEXTS: usize = 2000;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub output_path: String,
    /// The files the edit uses; clips name theirs by its place in this list.
    pub sources: Vec<String>,
    /// Text clips' pictures, PNG files in base64. Once written to files (`text_files`) they go on
    /// the end of `sources`, so the first is source number `sources.len()`.
    #[serde(default)]
    pub texts: Vec<String>,
    /// Size and frame rate of the finished video. 0 takes them from the first video in `sources`.
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub fps: f64,
    /// Length of the edit in seconds; it is at least long enough for every clip.
    #[serde(default)]
    pub duration: f64,
    /// Picture tracks, the bottom one (V1) first: each one is drawn over those before it.
    #[serde(default)]
    pub video: Vec<Vec<Piece>>,
    /// Sound tracks, all heard together.
    #[serde(default)]
    pub audio: Vec<Vec<Piece>>,
    /// Graphics the edit draws. They follow `sources` in the list clips name theirs from: a
    /// clip's source `sources.len() + i` is graphic `i`.
    #[serde(default)]
    pub graphics: Vec<GraphicSource>,
}

/// A graphic, drawn by the UI.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphicSource {
    /// PNG pictures in base64, all the same size.
    pub pictures: Vec<String>,
    /// For a graphic that changes (a timer): which picture shows, one after another from its
    /// first frame, and for how many frames of the edit. Empty: the first picture, still.
    #[serde(default)]
    pub shows: Vec<Shown>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Shown {
    pub picture: usize,
    pub frames: u32,
}

/// A clip: seconds `start` up to `end` of a file, placed `at` seconds into the edit. A still
/// picture shows for `end - start` seconds.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Piece {
    /// Which of the request's `sources` it comes from.
    #[serde(default)]
    pub source: usize,
    pub at: f64,
    pub start: f64,
    pub end: f64,
    /// Where a picture's centre sits: moved from the frame's centre by these fractions of the
    /// frame's width and height.
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    /// 1 fits the whole picture inside the frame.
    #[serde(default = "one")]
    pub scale: f64,
    /// 0 (invisible) to 1.
    #[serde(default = "one")]
    pub opacity: f64,
    /// How loud a sound clip is: 1 as it was recorded.
    #[serde(default = "one")]
    pub volume: f64,
    /// Seconds a picture takes to fade in from see-through at its start, and out at its end.
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
}

fn one() -> f64 {
    1.0
}

impl Piece {
    /// A clip of the first source, plain: fitted in the frame, as loud as recorded.
    #[cfg(test)]
    pub fn new(at: f64, start: f64, end: f64) -> Self {
        Piece { source: 0, at, start, end, x: 0.0, y: 0.0, scale: 1.0, opacity: 1.0, volume: 1.0, fade_in: 0.0, fade_out: 0.0 }
    }

    fn length(&self) -> f64 {
        self.end - self.start
    }

    /// Seconds into the edit where it ends.
    fn finish(&self) -> f64 {
        self.at + self.length()
    }

    /// Fitted in the middle of the frame, fully showing.
    fn plain(&self) -> bool {
        self.x == 0.0 && self.y == 0.0 && self.scale == 1.0 && self.opacity >= 1.0
    }

    fn faded(&self) -> bool {
        self.fade_in > 0.0 || self.fade_out > 0.0
    }

    /// Placed and sounding the same as `other`, so the two can be read as one.
    fn same_look(&self, other: &Piece) -> bool {
        (self.x, self.y, self.scale, self.opacity, self.volume) == (other.x, other.y, other.scale, other.opacity, other.volume)
    }
}

#[derive(Debug)]
pub struct Plan {
    pub steps: Vec<Step>,
    /// Length of the finished video, in seconds.
    pub duration: f64,
    /// Size of the finished video.
    pub width: u32,
    pub height: u32,
    /// Each track's clips, with clips that follow on joined into one (read by the tests).
    #[cfg_attr(not(test), allow(dead_code))]
    pub video: Vec<Vec<Piece>>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub audio: Vec<Vec<Piece>>,
    /// How many times files are opened (read by the tests).
    #[cfg_attr(not(test), allow(dead_code))]
    pub inputs: usize,
    /// A filter graph too long for the command line: write it to `Target::graph_path` before running.
    pub graph_file: Option<String>,
}

/// Where the finished file goes, and which AAC encoder to use.
pub struct Target<'a> {
    /// Where FFmpeg writes; the caller moves it into place when it succeeds.
    pub write_to: &'a Path,
    /// `aac_mf` or `aac`, from `ffmpeg::aac_encoder()`.
    pub aac_encoder: &'a str,
    /// Where a long filter graph is written (see `Plan::graph_file`).
    pub graph_path: &'a Path,
}

/// The finished video's frame.
#[derive(Debug, Clone, Copy)]
struct Format {
    width: u32,
    height: u32,
    fps: f64,
}

/// `sources` are the request's files, read (in the same order), then its graphics as
/// `graphic_files` gives them.
pub fn build(req: &ExportRequest, sources: &[MediaInfo], target: &Target) -> AppResult<Plan> {
    let paths: Vec<&str> = req.sources.iter().map(String::as_str).collect();
    check_output(&req.output_path, &paths)?;
    if sources.len() != req.sources.len() + req.graphics.len() {
        return Err(AppError::user("Some of the edit's files couldn't be read. Import them again."));
    }
    // The graphics that change are lists of pictures, opened as such.
    let lists: Vec<bool> = (0..sources.len())
        .map(|i| i.checked_sub(req.sources.len()).is_some_and(|g| !req.graphics[g].shows.is_empty()))
        .collect();
    let fmt = format(req, sources);
    let frame = 1.0 / fmt.fps;
    let video = tracks(&req.video, sources, frame, true)?;
    let audio = tracks(&req.audio, sources, frame, false)?;
    let last = video.iter().chain(&audio).flatten().map(Piece::finish).fold(0.0, f64::max);
    if last < frame / 2.0 {
        return Err(AppError::user("There's nothing on the timeline to export."));
    }
    // A hidden track can reach past the rest: the edit is as long as the timeline.
    let duration = last.max(finite(req.duration).min(last + 24.0 * 3600.0));

    let mut g = Graph { sources, lists: &lists, fmt, half: frame / 2.0, inputs: Vec::new(), lines: Vec::new() };
    pictures(&mut g, &video, duration);
    sounds(&mut g, &audio, duration);

    let mut args = strings(&["-y"]);
    for input in &g.inputs {
        args.extend(input.iter().cloned());
    }
    let graph = g.lines.join(";");
    let graph_file = if graph.len() > LONG_GRAPH {
        args.extend(strings(&["-/filter_complex", &target.graph_path.to_string_lossy()]));
        Some(graph)
    } else {
        args.extend(strings(&["-filter_complex", &graph]));
        None
    };
    args.extend(strings(&["-map", "[vout]"]));
    if !audio.is_empty() {
        args.extend(strings(&["-map", "[aout]"]));
    }
    args.extend(strings(&["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]));
    if !audio.is_empty() {
        args.extend(strings(&["-c:a", target.aac_encoder, "-b:a", AUDIO_BITRATE, "-ar", "48000", "-ac", "2"]));
    }
    args.extend(strings(&["-movflags", "+faststart", "-f", "mp4"]));
    args.push(target.write_to.to_string_lossy().into_owned());

    Ok(Plan {
        steps: vec![Step { label: "Rendering the video", args, output_secs: duration, weight: 1.0 }],
        duration,
        width: fmt.width,
        height: fmt.height,
        inputs: g.inputs.len(),
        video,
        audio,
        graph_file,
    })
}

/// The request's graphics as sources, and the files to write for them in `dir` before running
/// the plan. A graphic that never changes is one still picture. One that changes is a list of
/// pictures, each shown for its frames at `fps` (the edit's rate), read as a video.
pub fn graphic_files(req: &ExportRequest, fps: f64, dir: &Path) -> AppResult<(Vec<MediaInfo>, Vec<(PathBuf, Vec<u8>)>)> {
    let fps = if valid_rate(fps) { fps } else { DEFAULT_FPS };
    let broken = || AppError::user("A graphic couldn't be drawn for the export. Export again.");
    let total: usize = req.graphics.iter().map(|g| g.pictures.len()).sum();
    if total > MAX_GRAPHIC_PICTURES {
        return Err(AppError::user(format!(
            "The graphics change {total} times, more than {MAX_GRAPHIC_PICTURES}: a timer to the hundredth changes on every frame. Show it for less time, or count in whole seconds."
        )));
    }
    let mut infos = Vec::with_capacity(req.graphics.len());
    let mut files = Vec::new();
    for (i, g) in req.graphics.iter().enumerate() {
        let pictures = g.pictures.iter().map(|p| base64(p).ok_or_else(broken)).collect::<AppResult<Vec<_>>>()?;
        let size = pictures.first().and_then(|b| png_size(b)).ok_or_else(broken)?;
        if pictures.iter().any(|b| png_size(b) != Some(size)) {
            return Err(broken());
        }
        let (width, height) = size;
        let info = |path: &Path, kind: MediaKind, duration: f64| MediaInfo {
            path: path.to_string_lossy().into_owned(),
            name: format!("graphic {}", i + 1),
            kind,
            duration,
            width,
            height,
            rotation: 0,
            fps: None,
            video_codec: None,
            has_audio: false,
            size_bytes: 0,
        };
        if g.shows.is_empty() {
            let path = dir.join(format!("graphic{i}.png"));
            infos.push(info(&path, MediaKind::Image, 0.0));
            files.push((path, pictures.into_iter().next().unwrap_or_default()));
            continue;
        }
        if g.shows.iter().any(|show| show.picture >= pictures.len() || show.frames == 0) {
            return Err(broken());
        }
        // A picture in a list is read as one frame, at its start. The last one also gets a frame
        // of its own at the very end, so the video reaches it rather than ending where it starts.
        let mut shows = g.shows.clone();
        if let Some(last) = shows.last_mut().filter(|show| show.frames > 1) {
            last.frames -= 1;
            let picture = last.picture;
            shows.push(Shown { picture, frames: 1 });
        }
        let names: Vec<String> = (0..pictures.len()).map(|j| format!("graphic{i}_{j:05}.png")).collect();
        let micro = |secs: f64| (secs * 1e6).round() / 1e6;
        let mut list = String::from("ffconcat version 1.0\n");
        let mut at: u64 = 0;
        for show in &shows {
            // Between times rounded to the microsecond, so the durations add up with no drift.
            let next = at + u64::from(show.frames);
            let secs = micro(next as f64 / fps) - micro(at as f64 / fps);
            // Each picture is read at a microsecond time base (the default is 1/25 s).
            list.push_str(&format!("file '{}'\noption framerate 1000000\nduration {}\n", names[show.picture], num(secs)));
            at = next;
        }
        let path = dir.join(format!("graphic{i}.ffconcat"));
        infos.push(info(&path, MediaKind::Video, at as f64 / fps));
        files.push((path, list.into_bytes()));
        files.extend(names.into_iter().zip(pictures).map(|(name, bytes)| (dir.join(name), bytes)));
    }
    Ok((infos, files))
}

/// The request's text pictures as files to write into `dir` before the export reads them: each
/// one's path and PNG bytes, in order.
pub fn text_files(texts: &[String], dir: &Path) -> AppResult<Vec<(PathBuf, Vec<u8>)>> {
    if texts.len() > MAX_TEXTS {
        return Err(AppError::user("There are too many different texts in the edit to export at once."));
    }
    let broken = || AppError::user("A text's picture is broken. Export again.");
    texts
        .iter()
        .enumerate()
        .map(|(i, text)| {
            let bytes = base64(text).ok_or_else(broken)?;
            png_size(&bytes).ok_or_else(broken)?;
            Ok((dir.join(format!("text-{i}.png")), bytes))
        })
        .collect()
}

/// The size and frame rate asked for, else the first video's, else the usual ones.
fn format(req: &ExportRequest, sources: &[MediaInfo]) -> Format {
    let first = sources.iter().find(|s| s.kind == MediaKind::Video);
    let (width, height) = if req.width >= 2 && req.height >= 2 {
        (req.width, req.height)
    } else {
        first.map(|v| (v.width, v.height)).filter(|&(w, h)| w >= 2 && h >= 2).unwrap_or(DEFAULT_SIZE)
    };
    let fps = Some(req.fps)
        .filter(|f| valid_rate(*f))
        .or_else(|| first.and_then(|v| v.fps).filter(|f| valid_rate(*f)))
        .unwrap_or(DEFAULT_FPS);
    Format { width: even(width.min(MAX_SIDE)), height: even(height.min(MAX_SIDE)), fps }
}

fn valid_rate(fps: f64) -> bool {
    fps.is_finite() && (1.0..=300.0).contains(&fps)
}

/// Each track's clips tidied (see `tidy`), leaving out tracks with nothing on them.
fn tracks(list: &[Vec<Piece>], sources: &[MediaInfo], frame: f64, picture: bool) -> AppResult<Vec<Vec<Piece>>> {
    let mut out = Vec::new();
    for pieces in list {
        let track = tidy(pieces, sources, frame, picture)?;
        if !track.is_empty() {
            out.push(track);
        }
    }
    Ok(out)
}

/// A track's clips: inside their files, at least half a frame long, in timeline order, and
/// joined where one follows straight on from the other in the edit and in the file. Clips with
/// nothing to give the track (sound from a silent video) are left out.
fn tidy(pieces: &[Piece], sources: &[MediaInfo], frame: f64, picture: bool) -> AppResult<Vec<Piece>> {
    let tolerance = frame / 2.0;
    let mut list = Vec::new();
    for p in pieces {
        let source = sources
            .get(p.source)
            .ok_or_else(|| AppError::user("A clip's file is missing from the edit. Import it again."))?;
        let usable = if picture { matches!(source.kind, MediaKind::Video | MediaKind::Image) } else { source.has_audio };
        if !usable {
            continue;
        }
        let (start, end) = if source.kind == MediaKind::Image {
            (finite(p.start), finite(p.end))
        } else {
            (finite(p.start).clamp(0.0, source.duration), finite(p.end).clamp(0.0, source.duration))
        };
        if end - start < tolerance {
            continue;
        }
        // Fades longer than the clip share it, as the viewer shows them. Sound doesn't fade.
        let (mut fade_in, mut fade_out) = if picture { (finite(p.fade_in).max(0.0), finite(p.fade_out).max(0.0)) } else { (0.0, 0.0) };
        let length = end - start;
        if fade_in + fade_out > length {
            let k = length / (fade_in + fade_out);
            (fade_in, fade_out) = (fade_in * k, fade_out * k);
        }
        list.push(Piece {
            source: p.source,
            at: finite(p.at).max(0.0),
            start,
            end,
            x: finite(p.x).clamp(-10.0, 10.0),
            y: finite(p.y).clamp(-10.0, 10.0),
            // Text is placed by scaling down from the frame's size, so small scales are fine.
            scale: if p.scale.is_finite() { p.scale.clamp(0.001, 20.0) } else { 1.0 },
            opacity: if p.opacity.is_finite() { p.opacity.clamp(0.0, 1.0) } else { 1.0 },
            volume: if p.volume.is_finite() { p.volume.clamp(0.0, 4.0) } else { 1.0 },
            fade_in,
            fade_out,
        });
    }
    list.sort_by(|a, b| a.at.total_cmp(&b.at));
    let mut out: Vec<Piece> = Vec::new();
    for p in list {
        match out.last_mut() {
            Some(prev) if p.at < prev.finish() - tolerance => {
                return Err(AppError::user("Two clips on one track overlap. Undo the last change and export again."))
            }
            // One clip, so the sound doesn't dip where it was split, unless it fades where they
            // meet (each half of a split text fades at both of its ends).
            Some(prev)
                if p.source == prev.source
                    && p.same_look(prev)
                    && prev.fade_out == 0.0
                    && p.fade_in == 0.0
                    && p.at - prev.finish() < tolerance
                    && (p.start - prev.end).abs() < tolerance =>
            {
                prev.end = p.end;
                prev.fade_out = p.fade_out;
            }
            _ => out.push(p),
        }
    }
    Ok(out)
}

/// A track from start to end: its clips, and gaps (black, see-through or silence) before,
/// between and after them.
enum Segment {
    Clip(usize),
    Gap(f64),
}

fn segments(pieces: &[Piece], duration: f64, tolerance: f64) -> Vec<Segment> {
    let mut out = Vec::new();
    let mut t = 0.0;
    for (i, p) in pieces.iter().enumerate() {
        if p.at - t > tolerance {
            out.push(Segment::Gap(p.at - t));
        }
        out.push(Segment::Clip(i));
        t = p.finish();
    }
    if duration - t > tolerance {
        out.push(Segment::Gap(duration - t));
    }
    out
}

/// Groups clips (in timeline order) into chains that each move forward through the file, so one
/// opening can read a whole chain in a single pass. A clip joins the chain that has read least
/// beyond its start, unless that means reading through more than `skip` seconds (when it's
/// quicker to open the file again and jump), or there are already `max` chains.
fn chains(pieces: &[Piece], skip: f64, max: usize, tolerance: f64) -> Vec<Vec<usize>> {
    let mut chains: Vec<(Vec<usize>, f64)> = Vec::new();
    for (i, p) in pieces.iter().enumerate() {
        let full = chains.len() >= max;
        let best = chains
            .iter_mut()
            .filter(|(_, read_to)| *read_to <= p.start + tolerance)
            .max_by(|a, b| a.1.total_cmp(&b.1));
        match best {
            Some(chain) if full || p.start - chain.1 <= skip => {
                chain.0.push(i);
                chain.1 = p.end;
            }
            _ => chains.push((vec![i], p.end)),
        }
    }
    chains.into_iter().map(|(list, _)| list).collect()
}

/// One opening of a file, and the clips of a track (by index) read from it.
struct Reading {
    source: usize,
    pieces: Vec<usize>,
}

/// How a track's clips are read: chains for each video or song, one opening for each clip of a
/// still picture.
fn readings(pieces: &[Piece], sources: &[MediaInfo], skip: f64, max: usize, tolerance: f64) -> Vec<Reading> {
    let mut out = Vec::new();
    let mut seen = Vec::new();
    for p in pieces {
        if seen.contains(&p.source) {
            continue;
        }
        seen.push(p.source);
        let mine: Vec<usize> = (0..pieces.len()).filter(|&i| pieces[i].source == p.source).collect();
        if sources[p.source].kind == MediaKind::Image {
            out.extend(mine.into_iter().map(|i| Reading { source: p.source, pieces: vec![i] }));
            continue;
        }
        let list: Vec<Piece> = mine.iter().map(|&i| pieces[i]).collect();
        for chain in chains(&list, skip, max, tolerance) {
            out.push(Reading { source: p.source, pieces: chain.into_iter().map(|j| mine[j]).collect() });
        }
    }
    out
}

/// The FFmpeg inputs and filters being put together.
struct Graph<'a> {
    sources: &'a [MediaInfo],
    /// Which sources are lists of pictures (graphics that change).
    lists: &'a [bool],
    fmt: Format,
    half: f64,
    inputs: Vec<Vec<String>>,
    lines: Vec<String>,
}

impl Graph<'_> {
    /// Opens file `source` once more, reading from just before `from` to `to` (seconds), and only
    /// its picture or only its sound. Returns the input's number and where its reading starts.
    fn open(&mut self, source: usize, from: f64, to: f64, picture: bool, threads: Option<u32>) -> (usize, f64) {
        let file = &self.sources[source];
        // FFmpeg jumps to `seek` without decoding what comes before; times inside the filters
        // count from there.
        let seek = (from - self.half).max(0.0);
        let mut args = Vec::new();
        if seek > 0.0 {
            args.extend(strings(&["-ss", &num(seek)]));
        }
        if to + READ_MARGIN < file.duration {
            args.extend(strings(&["-t", &num(to - seek + READ_MARGIN)]));
        }
        args.extend(strings(if picture { &["-an", "-sn", "-dn"] } else { &["-vn", "-sn", "-dn"] }));
        if let Some(n) = threads {
            args.extend(strings(&["-threads", &n.to_string()]));
        }
        if self.lists[source] {
            args.extend(strings(&["-f", "concat", "-safe", "0"]));
        }
        args.extend(strings(&["-i", &file.path]));
        self.inputs.push(args);
        (self.inputs.len() - 1, seek)
    }

    /// Opens a still picture as a video `secs` long at the edit's frame rate.
    fn open_still(&mut self, source: usize, secs: f64) -> usize {
        let fps = rate(self.fmt.fps);
        let file = &self.sources[source].path;
        self.inputs.push(strings(&["-loop", "1", "-framerate", &fps, "-t", &num(secs), "-i", file]));
        self.inputs.len() - 1
    }

    /// `n` copies of stream `stream` (one per clip of a chain): itself when one is enough.
    fn copies(&mut self, stream: String, filter: &str, n: usize, prefix: &str) -> Vec<String> {
        if n == 1 {
            return vec![stream];
        }
        let labels: Vec<String> = (0..n).map(|j| format!("[{prefix}{j}]")).collect();
        self.lines.push(format!("{stream}{filter}={n}{}", labels.concat()));
        labels
    }

    /// Frames in `secs` at the edit's rate.
    fn frames(&self, secs: f64) -> f64 {
        (secs * self.fmt.fps).round().max(1.0)
    }
}

/// Where a clip's picture lands in the frame, in pixels: scaled to `w`×`h`, cut to `crop` (width,
/// height, left, top) where it reaches past the frame's edges, with its top-left at `x`, `y`.
#[derive(Debug, PartialEq)]
struct Place {
    w: u32,
    h: u32,
    crop: Option<(u32, u32, u32, u32)>,
    x: u32,
    y: u32,
    /// It fills the frame exactly.
    full: bool,
}

/// Where clip `p` of `source` shows in a frame of `fmt`, or None when none of it shows.
fn place(p: &Piece, source: &MediaInfo, fmt: &Format) -> Option<Place> {
    if p.opacity < 0.002 {
        return None;
    }
    let (fw, fh) = (f64::from(fmt.width), f64::from(fmt.height));
    let (sw, sh) = (f64::from(source.width.max(1)), f64::from(source.height.max(1)));
    // Pictures with nearly the frame's shape fill it, rather than leave a sliver of black.
    let same_shape = ((sw / sh) / (fw / fh) - 1.0).abs() < 0.01;
    if p.plain() && same_shape {
        return Some(Place { w: fmt.width, h: fmt.height, crop: None, x: 0, y: 0, full: true });
    }
    let fit = (fw / sw).min(fh / sh) * p.scale;
    let (w, h) = (even_round(sw * fit).max(2.0), even_round(sh * fit).max(2.0));
    let left = even_round((fw - w) / 2.0 + p.x * fw);
    let top = even_round((fh - h) / 2.0 + p.y * fh);
    let (x0, x1) = (left.max(0.0), (left + w).min(fw));
    let (y0, y1) = (top.max(0.0), (top + h).min(fh));
    if x1 - x0 < 2.0 || y1 - y0 < 2.0 {
        return None;
    }
    let crop = (x0 > left || x1 < left + w || y0 > top || y1 < top + h)
        .then(|| ((x1 - x0) as u32, (y1 - y0) as u32, (x0 - left) as u32, (y0 - top) as u32));
    Some(Place { w: w as u32, h: h as u32, crop, x: x0 as u32, y: y0 as u32, full: false })
}

/// The picture tracks laid over each other as `[vout]`.
fn pictures(g: &mut Graph, video: &[Vec<Piece>], duration: f64) {
    // What shows of each track: clips wholly outside the frame (or see-through) are gaps.
    let shown: Vec<Vec<(Piece, Place)>> = video
        .iter()
        .map(|track| track.iter().filter_map(|p| place(p, &g.sources[p.source], &g.fmt).map(|at| (*p, at))).collect())
        .filter(|track: &Vec<(Piece, Place)>| !track.is_empty())
        .collect();
    let (w, h, fps) = (g.fmt.width, g.fmt.height, rate(g.fmt.fps));
    if shown.is_empty() {
        let frames = g.frames(duration);
        g.lines.push(format!("color=c=black:s={w}x{h}:r={fps},trim=end_frame={frames},setsar=1,format=yuv420p[vout]"));
        return;
    }

    // The bottom track can be built without see-through parts when every clip on it is a plain
    // video: it's quicker, and nothing needs laying over black.
    let opaque = shown[0].iter().all(|(p, _)| p.plain() && !p.faded() && g.sources[p.source].kind == MediaKind::Video);
    let layers = shown.len() - usize::from(opaque);
    let video_openings: usize = shown
        .iter()
        .map(|track| {
            let pieces: Vec<Piece> = track.iter().map(|(p, _)| *p).collect();
            readings(&pieces, g.sources, PICTURE_SKIP, MAX_PICTURE_INPUTS, g.half)
                .iter()
                .filter(|r| g.sources[r.source].kind == MediaKind::Video)
                .count()
        })
        .sum();
    let threads = (video_openings > FEW_INPUTS).then_some(2);

    let mut below = if opaque {
        let label = if layers == 0 { "[vout]".to_owned() } else { "[vt0]".to_owned() };
        picture_track(g, 0, &shown[0], duration, true, threads, &label);
        label
    } else {
        let frames = g.frames(duration);
        g.lines.push(format!("color=c=black:s={w}x{h}:r={fps},trim=end_frame={frames},setsar=1[vbase]"));
        "[vbase]".to_owned()
    };
    let first_layer = usize::from(opaque);
    for k in first_layer..shown.len() {
        let label = format!("[vt{k}]");
        picture_track(g, k, &shown[k], duration, false, threads, &label);
        let last = k == shown.len() - 1;
        let out = if last { "[vout]".to_owned() } else { format!("[o{k}]") };
        let tail = if last { ",format=yuv420p" } else { "" };
        let when = enable(&shown[k], g.half);
        g.lines.push(format!("{below}{label}overlay=eof_action=pass{when}{tail}{out}"));
        below = out;
    }
}

/// `:enable='…'` so an overlay is only worked out where its track has clips; empty when the
/// list would be too long.
fn enable(track: &[(Piece, Place)], half: f64) -> String {
    let mut spans: Vec<(f64, f64)> = Vec::new();
    for (p, _) in track {
        match spans.last_mut() {
            Some(last) if p.at - last.1 < half => last.1 = p.finish(),
            _ => spans.push((p.at, p.finish())),
        }
    }
    if spans.len() > MAX_SPANS {
        return String::new();
    }
    // Half a frame early, as the cuts are, so each clip's first and last frames are both inside.
    let list: Vec<String> = spans
        .iter()
        .map(|&(a, b)| format!("between(t,{},{})", num((a - half).max(0.0)), num(b - half)))
        .collect();
    format!(":enable='{}'", list.join("+"))
}

/// One picture track: each clip read, cut and placed in the frame, joined with gaps between.
/// `opaque`: black gaps, and no see-through parts; otherwise gaps are see-through.
fn picture_track(g: &mut Graph, k: usize, track: &[(Piece, Place)], duration: f64, opaque: bool, threads: Option<u32>, label: &str) {
    let half = g.half;
    let pieces: Vec<Piece> = track.iter().map(|(p, _)| *p).collect();
    for reading in readings(&pieces, g.sources, PICTURE_SKIP, MAX_PICTURE_INPUTS, half) {
        let source = &g.sources[reading.source];
        let first = pieces[reading.pieces[0]];
        let last = pieces[reading.pieces[reading.pieces.len() - 1]];
        let (streams, seek) = if source.kind == MediaKind::Image {
            // Two frames over, so it can't come up short.
            let k = g.open_still(reading.source, first.length() + 2.0 / g.fmt.fps);
            (vec![format!("[{k}:v:0]")], 0.0)
        } else {
            let (k, seek) = g.open(reading.source, first.start, last.end, true, threads);
            (g.copies(format!("[{k}:V:0]"), "split", reading.pieces.len(), &format!("s{k}_")), seek)
        };
        for (stream, &i) in streams.iter().zip(&reading.pieces) {
            let filter = picture_filter(g, &track[i].0, &track[i].1, seek, opaque);
            g.lines.push(format!("{stream}{filter}[v{k}_{i}]"));
        }
    }

    let (w, h, fps) = (g.fmt.width, g.fmt.height, rate(g.fmt.fps));
    let mut joined = String::new();
    let list = segments(&pieces, duration, half);
    for (n, segment) in list.iter().enumerate() {
        match segment {
            Segment::Clip(i) => joined.push_str(&format!("[v{k}_{i}]")),
            Segment::Gap(secs) => {
                let frames = g.frames(*secs);
                let fill = if opaque { "black".to_owned() } else { "black@0".to_owned() };
                let alpha = if opaque { "" } else { ",format=yuva420p" };
                g.lines.push(format!("color=c={fill}:s={w}x{h}:r={fps}{alpha},trim=end_frame={frames},setsar=1[vg{k}_{n}]"));
                joined.push_str(&format!("[vg{k}_{n}]"));
            }
        }
    }
    let pixels = if opaque { "yuv420p" } else { "yuva420p" };
    g.lines.push(format!("{joined}concat=n={}:v=1:a=0,format={pixels}{label}", list.len()));
}

/// The filters that turn one clip, read from a file opened at `seek`, into frames of the edit.
fn picture_filter(g: &Graph, p: &Piece, at: &Place, seek: f64, opaque: bool) -> String {
    let source = &g.sources[p.source];
    let frames = g.frames(p.length());
    let fps = rate(g.fmt.fps);
    let mut f = if source.kind == MediaKind::Image {
        format!("trim=end_frame={frames},setpts=PTS-STARTPTS")
    } else if source.fps.is_some_and(|r| (r - g.fmt.fps).abs() < 0.01) {
        format!("{},setpts=PTS-STARTPTS", trim("trim", p.start - g.half - seek, p.end - g.half - seek))
    } else {
        // Another frame rate: cut on the edit's frames, then match its rate, exactly `frames` long.
        format!(
            "{},setpts=PTS-STARTPTS,fps={fps},tpad=stop_mode=clone:stop=2,trim=end_frame={frames}",
            trim("trim", p.start - seek, p.end - seek)
        )
    };
    let (w, h) = (g.fmt.width, g.fmt.height);
    if at.full && opaque {
        // Square pixels at the frame's size, so every clip and gap matches.
        f.push_str(&format!(",scale={w}:{h},setsar=1"));
        return f;
    }
    f.push_str(&format!(",scale={}:{},setsar=1", at.w, at.h));
    if opaque {
        f.push_str(&format!(",pad={w}:{h}:{}:{}:color=black", at.x, at.y));
        return f;
    }
    f.push_str(",format=yuva420p");
    if p.opacity < 1.0 {
        f.push_str(&format!(",lut=a=val*{}", num(p.opacity)));
    }
    // Fading in and out: from see-through, and back (its time counts from its first frame).
    if p.fade_in > 0.0 {
        f.push_str(&format!(",fade=t=in:st=0:d={}:alpha=1", num(p.fade_in)));
    }
    if p.fade_out > 0.0 {
        f.push_str(&format!(",fade=t=out:st={}:d={}:alpha=1", num(p.length() - p.fade_out), num(p.fade_out)));
    }
    if let Some((cw, ch, cx, cy)) = at.crop {
        f.push_str(&format!(",crop={cw}:{ch}:{cx}:{cy}"));
    }
    if !at.full {
        f.push_str(&format!(",pad={w}:{h}:{}:{}:color=black@0", at.x, at.y));
    }
    f
}

/// The sound tracks mixed as `[aout]` (nothing when there are none).
fn sounds(g: &mut Graph, audio: &[Vec<Piece>], duration: f64) {
    if audio.len() == 1 {
        return sound_track(g, 0, &audio[0], duration, "[aout]");
    }
    let mut labels = String::new();
    for (k, track) in audio.iter().enumerate() {
        let label = format!("[at{k}]");
        sound_track(g, k, track, duration, &label);
        labels.push_str(&label);
    }
    if !audio.is_empty() {
        // Added together, as every editor does: as loud as each track, not each turned down.
        g.lines.push(format!("{labels}amix=inputs={}:normalize=0:duration=longest[aout]", audio.len()));
    }
}

/// One sound track: each clip trimmed out of its chain, silence where there's none, joined.
fn sound_track(g: &mut Graph, k: usize, pieces: &[Piece], duration: f64, label: &str) {
    let tolerance = g.half;
    for reading in readings(pieces, g.sources, SOUND_SKIP, usize::MAX, tolerance) {
        let first = pieces[reading.pieces[0]];
        let last = pieces[reading.pieces[reading.pieces.len() - 1]];
        let (input, seek) = g.open(reading.source, first.start, last.end, false, None);
        let streams = g.copies(format!("[{input}:a:0]"), "asplit", reading.pieces.len(), &format!("t{input}_"));
        let source_duration = g.sources[reading.source].duration;
        for (stream, &i) in streams.iter().zip(&reading.pieces) {
            let p = pieces[i];
            let trim = trim("atrim", p.start - seek, p.end - seek);
            let mut line = format!("{stream}{trim},asetpts=PTS-STARTPTS,{STEREO_48K}");
            if p.volume != 1.0 {
                line.push_str(&format!(",volume={}", num(p.volume)));
            }
            // Fade wherever the sound jumps: everywhere but the very start, or the very end, of
            // both the file and the edit.
            let fade = CUT_FADE.min(p.length() / 3.0);
            if p.start > 0.0005 || p.at > 0.0005 {
                line.push_str(&format!(",afade=t=in:d={}", num(fade)));
            }
            if p.end < source_duration - 0.0005 || p.finish() < duration - 0.0005 {
                line.push_str(&format!(",afade=t=out:st={}:d={}", num(p.length() - fade), num(fade)));
            }
            g.lines.push(format!("{line}[a{k}_{i}]"));
        }
    }
    let mut joined = String::new();
    let list = segments(pieces, duration, tolerance);
    for (n, segment) in list.iter().enumerate() {
        match segment {
            Segment::Clip(i) => joined.push_str(&format!("[a{k}_{i}]")),
            Segment::Gap(secs) => {
                let samples = (secs * 48_000.0).round().max(1.0);
                g.lines.push(format!("anullsrc=r=48000:cl=stereo,atrim=end_sample={samples}[ag{k}_{n}]"));
                joined.push_str(&format!("[ag{k}_{n}]"));
            }
        }
    }
    g.lines.push(format!("{joined}concat=n={}:v=0:a=1{label}", list.len()));
}

/// `trim=start=…:end=…`, leaving out a start at (or a hair from) the beginning.
fn trim(filter: &str, start: f64, end: f64) -> String {
    if start > 0.000_001 {
        format!("{filter}=start={}:end={}", num(start), num(end))
    } else {
        format!("{filter}=end={}", num(end))
    }
}

/// A frame rate as FFmpeg reads it exactly: 29.97 and friends as fractions.
fn rate(fps: f64) -> String {
    for whole in [24.0, 30.0, 48.0, 60.0, 120.0] {
        if (fps - whole * 1000.0 / 1001.0).abs() < 0.002 {
            return format!("{}/1001", whole * 1000.0);
        }
    }
    if (fps - fps.round()).abs() < 0.002 {
        format!("{}", fps.round())
    } else {
        num(fps)
    }
}

fn even(x: u32) -> u32 {
    (x & !1).max(2)
}

/// The nearest even number: picture sizes and positions in 4:2:0 video must be even.
fn even_round(x: f64) -> f64 {
    (x / 2.0).round() * 2.0
}

fn finite(v: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

/// Seconds, to the microsecond.
fn num(x: f64) -> String {
    format!("{x:.6}")
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video(duration: f64, fps: Option<f64>, audio: bool) -> MediaInfo {
        MediaInfo {
            path: "clip.mp4".into(),
            name: "clip.mp4".into(),
            kind: MediaKind::Video,
            duration,
            width: 1920,
            height: 1080,
            rotation: 0,
            fps,
            video_codec: Some("h264".into()),
            has_audio: audio,
            size_bytes: 1,
        }
    }

    fn picture(name: &str, width: u32, height: u32) -> MediaInfo {
        MediaInfo {
            path: name.into(),
            name: name.into(),
            kind: MediaKind::Image,
            duration: 0.0,
            width,
            height,
            rotation: 0,
            fps: None,
            video_codec: Some("png".into()),
            has_audio: false,
            size_bytes: 1,
        }
    }

    fn song(name: &str, duration: f64) -> MediaInfo {
        MediaInfo {
            path: name.into(),
            name: name.into(),
            kind: MediaKind::Audio,
            duration,
            width: 0,
            height: 0,
            rotation: 0,
            fps: None,
            video_codec: None,
            has_audio: true,
            size_bytes: 1,
        }
    }

    /// Clips one after another from the start of the edit, from (start, end) pairs.
    fn back_to_back(clips: &[(f64, f64)]) -> Vec<Piece> {
        let mut at = 0.0;
        clips
            .iter()
            .map(|&(start, end)| {
                let p = Piece::new(at, start, end);
                at += end - start;
                p
            })
            .collect()
    }

    /// One picture track and one sound track, from the files `sources`.
    fn request(sources: &[&MediaInfo], video: Vec<Piece>, audio: Vec<Piece>) -> ExportRequest {
        layered(sources, vec![video], vec![audio])
    }

    fn layered(sources: &[&MediaInfo], video: Vec<Vec<Piece>>, audio: Vec<Vec<Piece>>) -> ExportRequest {
        ExportRequest {
            output_path: "out.mp4".into(),
            sources: sources.iter().map(|s| s.path.clone()).collect(),
            texts: Vec::new(),
            width: 0,
            height: 0,
            fps: 0.0,
            duration: 0.0,
            video,
            audio,
            graphics: vec![],
        }
    }

    fn plan_of(req: &ExportRequest, sources: &[&MediaInfo]) -> AppResult<Plan> {
        let target = Target { write_to: Path::new("out.mp4.part"), aac_encoder: "aac_mf", graph_path: Path::new("graph.txt") };
        let infos: Vec<MediaInfo> = sources.iter().map(|s| (*s).clone()).collect();
        build(req, &infos, &target)
    }

    /// The same clips on both tracks, as the timeline starts out.
    fn plan(clips: &[(f64, f64)], source: &MediaInfo) -> AppResult<Plan> {
        plan_of(&request(&[source], back_to_back(clips), back_to_back(clips)), &[source])
    }

    fn arg_after<'a>(p: &'a Plan, flag: &str) -> Vec<&'a str> {
        p.steps[0].args.windows(2).filter(|w| w[0] == flag).map(|w| w[1].as_str()).collect()
    }

    fn graph(p: &Plan) -> &str {
        p.graph_file.as_deref().unwrap_or_else(|| arg_after(p, "-filter_complex")[0])
    }

    fn with(p: Piece, f: impl FnOnce(&mut Piece)) -> Piece {
        let mut p = p;
        f(&mut p);
        p
    }

    #[test]
    fn one_clip_jumps_to_it_and_cuts_on_its_frames() {
        // 30 fps: half a frame is 1/60 s.
        let p = plan(&[(2.0, 5.0)], &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.duration, 3.0);
        // Opened twice: once for the picture, once for the sound.
        assert_eq!(p.inputs, 2);
        assert_eq!(arg_after(&p, "-ss"), ["1.983333", "1.983333"]);
        assert_eq!(arg_after(&p, "-t"), ["4.016667", "4.016667"]);
        let args = p.steps[0].args.join(" ");
        assert!(args.contains("-an -sn -dn -i clip.mp4") && args.contains("-vn -sn -dn -i clip.mp4"), "{args}");
        let g = graph(&p);
        assert!(g.contains("[0:V:0]trim=end=3.000000,setpts=PTS-STARTPTS,scale=1920:1080,setsar=1[v0_0]"), "{g}");
        assert!(g.contains("[1:a:0]atrim=start=0.016667:end=3.016667,asetpts=PTS-STARTPTS"), "{g}");
        assert!(g.contains("afade=t=in:d=0.012000"), "{g}");
        assert!(g.contains("afade=t=out:st=2.988000:d=0.012000[a0_0]"), "{g}");
        // One plain track: nothing laid over anything.
        assert!(g.contains("[v0_0]concat=n=1:v=1:a=0,format=yuv420p[vout]"), "{g}");
        assert!(!g.contains("overlay"), "{g}");
        assert!(g.contains("[a0_0]concat=n=1:v=0:a=1[aout]"), "{g}");
        assert_eq!(arg_after(&p, "-map"), ["[vout]", "[aout]"]);
        assert_eq!(arg_after(&p, "-c:v"), ["libx264"]);
        assert_eq!(arg_after(&p, "-c:a"), ["aac_mf"]);
        assert_eq!(p.steps[0].args.last().unwrap(), "out.mp4.part");
        assert_eq!(p.steps[0].output_secs, 3.0);
    }

    #[test]
    fn cutting_out_the_middle_reads_the_video_once_per_track() {
        let p = plan(&[(0.0, 3.0), (5.0, 10.0)], &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.video[0].len(), 2);
        assert_eq!(p.inputs, 2);
        assert_eq!(p.duration, 8.0);
        // Starts at the beginning and runs to the end: no jump, no limit.
        assert!(arg_after(&p, "-ss").is_empty());
        assert!(arg_after(&p, "-t").is_empty());
        let g = graph(&p);
        assert!(g.contains("[0:V:0]split=2[s0_0][s0_1]"), "{g}");
        assert!(g.contains("[s0_0]trim=end=2.983333,setpts=PTS-STARTPTS"), "{g}");
        assert!(g.contains("[s0_1]trim=start=4.983333:end=9.983333,setpts=PTS-STARTPTS"), "{g}");
        assert!(g.contains("[1:a:0]asplit=2[t1_0][t1_1]"), "{g}");
        // Fades only at the cut: out at the end of the first part, in at the start of the second.
        assert!(g.contains("[t1_0]atrim=end=3.000000,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=out:st=2.988000:d=0.012000[a0_0]"), "{g}");
        assert!(g.contains("[t1_1]atrim=start=5.000000:end=10.000000,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:d=0.012000[a0_1]"), "{g}");
        assert!(g.contains("[v0_0][v0_1]concat=n=2:v=1:a=0"), "{g}");
        assert!(g.contains("[a0_0][a0_1]concat=n=2:v=0:a=1[aout]"), "{g}");
    }

    #[test]
    fn clips_that_follow_on_are_read_as_one() {
        // A cut that removed nothing: the sound must not dip there.
        let p = plan(&[(0.0, 2.0), (2.0, 4.0), (6.0, 8.0)], &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.video[0], vec![Piece::new(0.0, 0.0, 4.0), Piece::new(4.0, 6.0, 8.0)]);
        assert!(graph(&p).contains("concat=n=2:v=1"));
        // Unless the two halves look different.
        let halves = vec![Piece::new(0.0, 0.0, 2.0), with(Piece::new(2.0, 2.0, 4.0), |p| p.volume = 0.5)];
        let source = video(10.0, Some(30.0), true);
        let p = plan_of(&request(&[&source], vec![], halves), &[&source]).unwrap();
        assert_eq!(p.audio[0].len(), 2);
    }

    #[test]
    fn reordered_clips_open_the_video_again() {
        // The end of the video first, then its start.
        let p = plan(&[(5.0, 6.0), (1.0, 2.0)], &video(10.0, Some(30.0), false)).unwrap();
        assert_eq!(p.inputs, 2);
        assert_eq!(arg_after(&p, "-ss"), ["4.983333", "0.983333"]);
        let g = graph(&p);
        assert!(g.contains("[0:V:0]trim=end=1.000000"), "{g}");
        assert!(g.contains("[1:V:0]trim=end=1.000000"), "{g}");
        assert!(g.contains("[v0_0][v0_1]concat=n=2"), "{g}");
    }

    #[test]
    fn chains_move_forward_and_jump_far_gaps() {
        let tol = 0.01;
        let at = |list: &[(f64, f64)]| back_to_back(list);
        // In order: one chain. Back to an earlier part: another. On from there: back to the first.
        assert_eq!(chains(&at(&[(0.0, 1.0), (2.0, 3.0)]), 10.0, 8, tol), vec![vec![0, 1]]);
        assert_eq!(chains(&at(&[(5.0, 6.0), (1.0, 2.0), (7.0, 8.0)]), 10.0, 8, tol), vec![vec![0, 2], vec![1]]);
        // The same part twice needs two readings.
        assert_eq!(chains(&at(&[(1.0, 2.0), (1.0, 2.0)]), 10.0, 8, tol), vec![vec![0], vec![1]]);
        // Far ahead: quicker to jump, unless there are already enough openings.
        assert_eq!(chains(&at(&[(0.0, 1.0), (50.0, 51.0)]), 10.0, 8, tol), vec![vec![0], vec![1]]);
        assert_eq!(chains(&at(&[(0.0, 1.0), (50.0, 51.0)]), 10.0, 1, tol), vec![vec![0, 1]]);
    }

    #[test]
    fn many_openings_use_fewer_threads_each() {
        let p = plan(&[(8.0, 9.0), (6.0, 7.0), (4.0, 5.0)], &video(10.0, Some(30.0), false)).unwrap();
        assert_eq!(p.inputs, 3);
        assert_eq!(arg_after(&p, "-threads"), ["2", "2", "2"]);
        let few = plan(&[(8.0, 9.0), (6.0, 7.0)], &video(10.0, Some(30.0), false)).unwrap();
        assert!(arg_after(&few, "-threads").is_empty());
    }

    #[test]
    fn gaps_are_black_and_silent() {
        // Picture from 1 s to 2 s; sound from the start to 3 s.
        let source = video(10.0, Some(30.0), true);
        let p = plan_of(&request(&[&source], vec![Piece::new(1.0, 2.0, 3.0)], vec![Piece::new(0.0, 0.0, 3.0)]), &[&source]).unwrap();
        assert_eq!(p.duration, 3.0);
        let g = graph(&p);
        assert!(g.contains("color=c=black:s=1920x1080:r=30,trim=end_frame=30,setsar=1[vg0_0]"), "{g}");
        assert!(g.contains("color=c=black:s=1920x1080:r=30,trim=end_frame=30,setsar=1[vg0_2]"), "{g}");
        assert!(g.contains("[vg0_0][v0_0][vg0_2]concat=n=3:v=1:a=0"), "{g}");
        assert!(g.contains("[a0_0]concat=n=1:v=0:a=1[aout]"), "{g}");

        // Sound that starts later: silence first.
        let late = vec![Piece::new(0.5, 0.0, 1.0)];
        let p = plan_of(&request(&[&source], back_to_back(&[(0.0, 2.0)]), late), &[&source]).unwrap();
        let g = graph(&p);
        assert!(g.contains("anullsrc=r=48000:cl=stereo,atrim=end_sample=24000[ag0_0]"), "{g}");
        assert!(g.contains("anullsrc=r=48000:cl=stereo,atrim=end_sample=24000[ag0_2]"), "{g}");
        assert!(g.contains("[ag0_0][a0_0][ag0_2]concat=n=3:v=0:a=1[aout]"), "{g}");
        // It jumps into the sound at the start of the video, after silence: it fades in.
        assert!(g.contains("afade=t=in"), "{g}");
    }

    #[test]
    fn the_edit_is_as_long_as_the_timeline() {
        // A hidden track reached to 5 s: black after the last clip that shows.
        let source = video(10.0, Some(30.0), true);
        let mut req = request(&[&source], back_to_back(&[(0.0, 2.0)]), vec![]);
        req.duration = 5.0;
        let p = plan_of(&req, &[&source]).unwrap();
        assert_eq!(p.duration, 5.0);
        assert!(graph(&p).contains("trim=end_frame=90,setsar=1[vg0_1]"), "{}", graph(&p));
    }

    #[test]
    fn sound_on_its_own_still_makes_a_video() {
        let source = video(10.0, Some(30.0), true);
        let p = plan_of(&request(&[&source], vec![], back_to_back(&[(1.0, 2.0)])), &[&source]).unwrap();
        assert_eq!(p.inputs, 1);
        let g = graph(&p);
        assert!(g.contains("color=c=black:s=1920x1080:r=30,trim=end_frame=30,setsar=1,format=yuv420p[vout]"), "{g}");
        assert_eq!(arg_after(&p, "-map"), ["[vout]", "[aout]"]);
    }

    #[test]
    fn a_silent_video_stays_silent() {
        let p = plan(&[(1.0, 2.0), (3.0, 4.0)], &video(10.0, Some(25.0), false)).unwrap();
        let g = graph(&p);
        assert!(!g.contains("atrim") && !g.contains(":a:0]"), "{g}");
        assert!(g.contains("[v0_0][v0_1]concat=n=2:v=1:a=0"), "{g}");
        assert_eq!(arg_after(&p, "-map"), ["[vout]"]);
        assert!(arg_after(&p, "-c:a").is_empty());
        assert!(p.audio.is_empty());
    }

    #[test]
    fn unusual_frame_rates() {
        let p = plan(&[(1.0, 2.0)], &video(10.0, None, true)).unwrap();
        assert_eq!(arg_after(&p, "-ss")[0], "0.983333");
        assert_eq!(rate(30000.0 / 1001.0), "30000/1001");
        assert_eq!(rate(23.976), "24000/1001");
        assert_eq!(rate(25.0), "25");
        assert_eq!(rate(12.5), "12.500000");
    }

    #[test]
    fn clips_are_kept_inside_the_video() {
        let clips = vec![Piece::new(0.0, -3.0, 1.0), Piece::new(1.0, 9.5, 40.0), Piece::new(9.0, f64::NAN, f64::INFINITY)];
        let source = video(10.0, Some(30.0), true);
        let p = plan_of(&request(&[&source], clips, vec![]), &[&source]).unwrap();
        assert_eq!(p.video[0], vec![Piece::new(0.0, 0.0, 1.0), Piece::new(1.0, 9.5, 10.0)]);
    }

    #[test]
    fn an_empty_timeline_is_refused() {
        assert!(plan(&[], &video(10.0, Some(30.0), true)).is_err());
        // Shorter than a frame.
        assert!(plan(&[(1.0, 1.01)], &video(10.0, Some(30.0), true)).is_err());
    }

    #[test]
    fn overlapping_clips_on_a_track_are_refused() {
        let source = video(10.0, Some(30.0), true);
        let clips = vec![Piece::new(0.0, 0.0, 5.0), Piece::new(4.0, 6.0, 7.0)];
        assert!(plan_of(&request(&[&source], clips, vec![]), &[&source]).is_err());
    }

    #[test]
    fn a_clip_of_a_missing_file_is_refused() {
        let source = video(10.0, Some(30.0), true);
        let clips = vec![with(Piece::new(0.0, 0.0, 1.0), |p| p.source = 3)];
        assert!(plan_of(&request(&[&source], clips, vec![]), &[&source]).is_err());
    }

    #[test]
    fn a_long_edit_puts_its_graph_in_a_file() {
        // 300 jump cuts: far too long for one command line.
        let clips: Vec<(f64, f64)> = (0..300).map(|i| (i as f64 * 2.0, i as f64 * 2.0 + 1.0)).collect();
        let p = plan(&clips, &video(700.0, Some(30.0), true)).unwrap();
        assert!(arg_after(&p, "-filter_complex").is_empty());
        assert_eq!(arg_after(&p, "-/filter_complex"), ["graph.txt"]);
        let g = p.graph_file.as_deref().unwrap();
        assert!(g.contains("concat=n=300:v=1:a=0"));
        assert!(p.steps[0].args.join(" ").len() < 8_000);
    }

    #[test]
    fn refuses_to_overwrite_an_original() {
        let source = video(10.0, Some(30.0), true);
        let logo = picture("logo.png", 100, 100);
        let mut req = request(&[&source, &logo], back_to_back(&[(0.0, 1.0)]), vec![]);
        req.output_path = "LOGO.PNG".into();
        assert!(plan_of(&req, &[&source, &logo]).is_err());
    }

    #[test]
    fn the_frame_comes_from_the_request_or_the_first_video() {
        let mut source = video(10.0, Some(30.0), true);
        (source.width, source.height) = (641, 361);
        let p = plan(&[(0.0, 1.0)], &source).unwrap();
        assert_eq!((p.width, p.height), (640, 360));
        assert!(graph(&p).contains("scale=640:360,setsar=1"));

        let mut req = request(&[&source], back_to_back(&[(0.0, 1.0)]), vec![]);
        (req.width, req.height, req.fps) = (1080, 1920, 25.0);
        let p = plan_of(&req, &[&source]).unwrap();
        assert_eq!((p.width, p.height), (1080, 1920));
        let g = graph(&p);
        // A wide video in a tall frame: fitted across it, with black above and below.
        assert!(g.contains("scale=1080:608,setsar=1,pad=1080:1920:0:656:color=black"), "{g}");
        // Its 30 fps changed to the edit's 25.
        assert!(g.contains("trim=end=1.000000,setpts=PTS-STARTPTS,fps=25,tpad=stop_mode=clone:stop=2,trim=end_frame=25"), "{g}");
    }

    #[test]
    fn an_overlay_is_laid_over_the_track_below() {
        let source = video(10.0, Some(30.0), true);
        let logo = picture("logo.png", 400, 400);
        // A square logo at half size, a quarter of the width right of centre, from 1 s to 3 s.
        let over = with(Piece::new(1.0, 0.0, 2.0), |p| {
            p.source = 1;
            p.scale = 0.5;
            p.x = 0.25;
        });
        let req = layered(&[&source, &logo], vec![back_to_back(&[(0.0, 5.0)]), vec![over]], vec![]);
        let p = plan_of(&req, &[&source, &logo]).unwrap();
        assert_eq!(p.inputs, 2);
        let args = p.steps[0].args.join(" ");
        assert!(args.contains("-loop 1 -framerate 30 -t 2.066667 -i logo.png"), "{args}");
        let g = graph(&p);
        // The bottom track as before, but kept apart to lay the logo over.
        assert!(g.contains("[v0_0]concat=n=1:v=1:a=0,format=yuv420p[vt0]"), "{g}");
        // Fitted is 1080×1080; half is 540, its left edge 960 − 270 + 480 = 1170.
        assert!(g.contains("[1:v:0]trim=end_frame=60,setpts=PTS-STARTPTS,scale=540:540,setsar=1,format=yuva420p,pad=1920:1080:1170:270:color=black@0[v1_0]"), "{g}");
        // See-through around it.
        assert!(g.contains("color=c=black@0:s=1920x1080:r=30,format=yuva420p,trim=end_frame=30,setsar=1[vg1_0]"), "{g}");
        assert!(g.contains("[vg1_0][v1_0][vg1_2]concat=n=3:v=1:a=0,format=yuva420p[vt1]"), "{g}");
        assert!(g.contains("[vt0][vt1]overlay=eof_action=pass:enable='between(t,0.983333,2.983333)',format=yuv420p[vout]"), "{g}");
    }

    #[test]
    fn overlays_fade_and_are_cut_at_the_frame_edge() {
        let source = video(10.0, Some(30.0), false);
        // Half see-through, and moved so its right half is past the frame's right edge.
        let over = with(Piece::new(0.0, 2.0, 4.0), |p| {
            p.scale = 0.5;
            p.x = 0.5;
            p.opacity = 0.5;
        });
        let req = layered(&[&source], vec![back_to_back(&[(0.0, 2.0)]), vec![over]], vec![]);
        let g = graph(&plan_of(&req, &[&source]).unwrap()).to_owned();
        // 960×540 with its left edge at 1440: 480 of it shows.
        assert!(g.contains("scale=960:540,setsar=1,format=yuva420p,lut=a=val*0.500000,crop=480:540:0:0,pad=1920:1080:1440:270:color=black@0"), "{g}");

        // Wholly outside the frame, or invisible: nothing to read, and no overlay.
        let gone = with(Piece::new(0.0, 2.0, 4.0), |p| p.x = 1.5);
        let faded = with(Piece::new(0.0, 2.0, 4.0), |p| p.opacity = 0.0);
        for piece in [gone, faded] {
            let req = layered(&[&source], vec![back_to_back(&[(0.0, 2.0)]), vec![piece]], vec![]);
            let p = plan_of(&req, &[&source]).unwrap();
            assert_eq!(p.inputs, 1);
            assert!(!graph(&p).contains("overlay"));
        }
    }

    #[test]
    fn pictures_fade_in_and_out_over_what_is_below() {
        let source = video(10.0, Some(30.0), false);
        // The only clip, fading in over 0.5 s and out over 1 s: laid over black, so it fades from
        // and to black.
        let faded = with(Piece::new(0.0, 0.0, 4.0), |p| {
            p.fade_in = 0.5;
            p.fade_out = 1.0;
        });
        let p = plan_of(&request(&[&source], vec![faded], vec![]), &[&source]).unwrap();
        let g = graph(&p);
        assert!(g.contains("color=c=black:s=1920x1080:r=30,trim=end_frame=120,setsar=1[vbase]"), "{g}");
        assert!(g.contains("format=yuva420p,fade=t=in:st=0:d=0.500000:alpha=1,fade=t=out:st=3.000000:d=1.000000:alpha=1"), "{g}");

        // Fades are kept within the clip, and two parts of one clip are read as one only where
        // there's no fade between them.
        let long = with(Piece::new(0.0, 0.0, 1.0), |p| p.fade_in = 5.0);
        let first = with(Piece::new(1.0, 1.0, 2.0), |p| p.fade_out = 0.5);
        let second = with(Piece::new(2.0, 2.0, 3.0), |p| p.fade_in = 0.5);
        let p = plan_of(&request(&[&source], vec![long, first, second], vec![]), &[&source]).unwrap();
        // The first two follow on with no fade between: one, fading in (over at most its first
        // second) and out. The third fades in, so it stays apart.
        assert_eq!(p.video[0].len(), 2);
        assert_eq!((p.video[0][0].fade_in, p.video[0][0].fade_out, p.video[0][0].end), (1.0, 0.5, 2.0));
        assert_eq!(p.video[0][1].fade_in, 0.5);
        let joined = vec![with(Piece::new(0.0, 0.0, 1.0), |p| p.fade_in = 0.25), with(Piece::new(1.0, 1.0, 2.0), |p| p.fade_out = 0.25)];
        let p = plan_of(&request(&[&source], joined, vec![]), &[&source]).unwrap();
        assert_eq!(p.video[0].len(), 1);
        assert_eq!((p.video[0][0].fade_in, p.video[0][0].fade_out, p.video[0][0].end), (0.25, 0.25, 2.0));
    }

    fn png(w: u32, h: u32) -> String {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend(w.to_be_bytes());
        bytes.extend(h.to_be_bytes());
        bytes.extend([8, 6, 0, 0, 0]);
        crate::engine::png::encode(&bytes)
    }

    #[test]
    fn a_still_graphic_is_a_picture_and_a_timer_a_list_of_them() {
        let source = video(10.0, Some(30.0), false);
        let mut req = layered(&[&source], vec![back_to_back(&[(0.0, 4.0)])], vec![]);
        req.fps = 30.0;
        req.graphics = vec![
            GraphicSource { pictures: vec![png(200, 80)], shows: vec![] },
            // 3, 2, 1, 0 over 3.5 s: the last for half a second.
            GraphicSource {
                pictures: (0..4).map(|_| png(300, 100)).collect(),
                shows: vec![
                    Shown { picture: 0, frames: 30 },
                    Shown { picture: 1, frames: 30 },
                    Shown { picture: 2, frames: 30 },
                    Shown { picture: 3, frames: 15 },
                ],
            },
        ];
        let (infos, files) = graphic_files(&req, req.fps, Path::new("tmp")).unwrap();
        assert_eq!((infos[0].kind, infos[0].width, infos[0].height), (MediaKind::Image, 200, 80));
        assert_eq!((infos[1].kind, infos[1].width, infos[1].duration), (MediaKind::Video, 300, 3.5));
        assert!(infos[1].path.ends_with("graphic1.ffconcat"));
        let list = files.iter().find(|(p, _)| p.ends_with("graphic1.ffconcat")).map(|(_, b)| String::from_utf8(b.clone()).unwrap()).unwrap();
        let durations: Vec<&str> = list.lines().filter_map(|l| l.strip_prefix("duration ")).collect();
        // The last picture also has its own last frame, so the video reaches the end.
        assert_eq!(durations, ["1.000000", "1.000000", "1.000000", "0.466667", "0.033333"]);
        assert!(list.contains("file 'graphic1_00003.png'\noption framerate 1000000\nduration 0.466667"), "{list}");
        assert_eq!(files.len(), 1 + 1 + 4);

        // On V2 and V3: the still one as a picture, the timer read as a video from its list.
        let still = with(Piece::new(0.5, 0.0, 2.0), |p| {
            p.source = 1;
            p.scale = 0.2;
        });
        let timer = with(Piece::new(0.0, 0.0, 3.5), |p| {
            p.source = 2;
            p.scale = 0.3;
            p.fade_out = 0.5;
        });
        req.video = vec![back_to_back(&[(0.0, 4.0)]), vec![still], vec![timer]];
        let mut sources = vec![source.clone()];
        sources.extend(infos);
        let target = Target { write_to: Path::new("out.mp4.part"), aac_encoder: "aac_mf", graph_path: Path::new("graph.txt") };
        let p = build(&req, &sources, &target).unwrap();
        let args = p.steps[0].args.join(" ");
        assert!(args.contains("-loop 1 -framerate 30 -t 2.066667 -i tmp"), "{args}");
        assert!(args.contains("-an -sn -dn -f concat -safe 0 -i tmp"), "{args}");
        let g = graph(&p);
        // Read at the edit's rate, from its first picture.
        assert!(g.contains("[2:V:0]trim=end=3.500000,setpts=PTS-STARTPTS,fps=30,tpad=stop_mode=clone:stop=2,trim=end_frame=105"), "{g}");
        assert!(g.contains("fade=t=out:st=3.000000:d=0.500000:alpha=1"), "{g}");

        // A request whose graphics weren't all given is refused.
        assert!(build(&req, &sources[..2], &target).is_err());
        let mut bad = req.clone();
        bad.graphics[1].shows[0].picture = 9;
        assert!(graphic_files(&bad, 30.0, Path::new("tmp")).is_err());
        bad.graphics[1].pictures[1] = png(301, 100);
        assert!(graphic_files(&bad, 30.0, Path::new("tmp")).is_err());
    }

    #[test]
    fn a_bottom_track_that_isnt_plain_is_laid_over_black() {
        let source = video(10.0, Some(30.0), false);
        let small = with(Piece::new(0.0, 0.0, 2.0), |p| p.scale = 0.5);
        let p = plan_of(&request(&[&source], vec![small], vec![]), &[&source]).unwrap();
        let g = graph(&p);
        assert!(g.contains("color=c=black:s=1920x1080:r=30,trim=end_frame=60,setsar=1[vbase]"), "{g}");
        assert!(g.contains("[vbase][vt0]overlay=eof_action=pass:enable='between(t,0.000000,1.983333)',format=yuv420p[vout]"), "{g}");
        // A still picture on its own: the same.
        let logo = picture("logo.png", 1920, 1080);
        let still = with(Piece::new(0.0, 0.0, 3.0), |p| p.source = 1);
        let p = plan_of(&request(&[&source, &logo], vec![still], vec![]), &[&source, &logo]).unwrap();
        let g = graph(&p);
        assert!(g.contains("[0:v:0]trim=end_frame=90,setpts=PTS-STARTPTS,scale=1920:1080,setsar=1,format=yuva420p[v0_0]"), "{g}");
        assert!(g.contains("[vbase][vt0]overlay"), "{g}");
    }

    #[test]
    fn three_layers_are_laid_bottom_up() {
        let source = video(10.0, Some(30.0), false);
        let a = with(Piece::new(0.0, 0.0, 1.0), |p| p.scale = 0.5);
        let b = with(Piece::new(0.5, 0.0, 1.0), |p| p.scale = 0.25);
        let req = layered(&[&source], vec![back_to_back(&[(0.0, 2.0)]), vec![a], vec![b]], vec![]);
        let g = graph(&plan_of(&req, &[&source]).unwrap()).to_owned();
        assert!(g.contains("[vt0][vt1]overlay=eof_action=pass:enable='between(t,0.000000,0.983333)'[o1]"), "{g}");
        assert!(g.contains("[o1][vt2]overlay=eof_action=pass:enable='between(t,0.483333,1.483333)',format=yuv420p[vout]"), "{g}");
    }

    #[test]
    fn sound_tracks_are_mixed() {
        let source = video(10.0, Some(30.0), true);
        let music = song("music.mp3", 60.0);
        let quiet = with(Piece::new(0.0, 10.0, 12.0), |p| {
            p.source = 1;
            p.volume = 0.5;
        });
        let req = layered(&[&source, &music], vec![back_to_back(&[(0.0, 2.0)])], vec![back_to_back(&[(0.0, 2.0)]), vec![quiet]]);
        let p = plan_of(&req, &[&source, &music]).unwrap();
        assert_eq!(p.inputs, 3);
        let args = p.steps[0].args.join(" ");
        assert!(args.contains("-ss 9.983333 -t 3.016667 -vn -sn -dn -i music.mp3"), "{args}");
        let g = graph(&p);
        assert!(g.contains("[2:a:0]atrim=start=0.016667:end=2.016667,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume=0.500000,afade=t=in"), "{g}");
        assert!(g.contains("concat=n=1:v=0:a=1[at0]"), "{g}");
        assert!(g.contains("concat=n=1:v=0:a=1[at1]"), "{g}");
        assert!(g.contains("[at0][at1]amix=inputs=2:normalize=0:duration=longest[aout]"), "{g}");
        assert_eq!(arg_after(&p, "-map"), ["[vout]", "[aout]"]);
    }

    #[test]
    fn a_song_alone_makes_a_black_video() {
        let music = song("music.mp3", 60.0);
        let p = plan_of(&request(&[&music], vec![], vec![Piece::new(0.0, 0.0, 4.0)]), &[&music]).unwrap();
        assert_eq!((p.width, p.height), (1920, 1080));
        assert!(graph(&p).contains("color=c=black:s=1920x1080:r=30,trim=end_frame=120,setsar=1,format=yuv420p[vout]"));
        // A song on a picture track, or a picture on a sound track, is left out.
        let p = plan_of(&request(&[&music], vec![Piece::new(0.0, 0.0, 4.0)], vec![Piece::new(0.0, 0.0, 4.0)]), &[&music]).unwrap();
        assert!(p.video.is_empty());
    }

    /// A text clip's picture, `w`×`h`, as the export reads it once written to a file.
    fn text_picture(w: u32, h: u32) -> MediaInfo {
        picture("text-0.png", w, h)
    }

    /// A text clip from 1 s to 4 s at its own size (the UI scales it down from fitting the
    /// frame), fading in and out over `fade` seconds.
    fn text_clip(source: usize, fade: f64) -> Piece {
        with(Piece::new(1.0, 0.0, 3.0), |p| {
            p.source = source;
            // 400×100 fitted in 1920×1080 is 1920 wide: 400/1920 of that is its own size.
            p.scale = 400.0 / 1920.0;
            p.y = 0.3;
            p.fade_in = fade;
            p.fade_out = fade;
        })
    }

    #[test]
    fn text_is_laid_over_the_video_and_fades() {
        let source = video(10.0, Some(30.0), true);
        let text = text_picture(400, 100);
        let req = layered(&[&source, &text], vec![back_to_back(&[(0.0, 5.0)]), vec![text_clip(1, 0.5)]], vec![]);
        let p = plan_of(&req, &[&source, &text]).unwrap();
        let args = p.steps[0].args.join(" ");
        assert!(args.contains("-loop 1 -framerate 30 -t 3.066667 -i text-0.png"), "{args}");
        let g = graph(&p);
        // At its own size, 400×100, centred across and 30% of the height below the middle.
        assert!(
            g.contains("[1:v:0]trim=end_frame=90,setpts=PTS-STARTPTS,scale=400:100,setsar=1,format=yuva420p,fade=t=in:st=0:d=0.500000:alpha=1,fade=t=out:st=2.500000:d=0.500000:alpha=1,pad=1920:1080:760:814:color=black@0[v1_0]"),
            "{g}"
        );
        assert!(g.contains("[vt0][vt1]overlay=eof_action=pass:enable='between(t,0.983333,3.983333)',format=yuv420p[vout]"), "{g}");
    }

    #[test]
    fn text_alone_shows_over_black() {
        let text = text_picture(400, 100);
        let req = layered(&[&text], vec![vec![text_clip(0, 0.0)]], vec![]);
        let p = plan_of(&req, &[&text]).unwrap();
        assert_eq!(p.duration, 4.0);
        let g = graph(&p);
        assert!(g.contains("color=c=black:s=1920x1080:r=30,trim=end_frame=120,setsar=1[vbase]"), "{g}");
        assert!(!g.contains("fade=t="), "{g}");
        assert!(g.contains("[vbase][vt0]overlay"), "{g}");
    }

    #[test]
    fn split_text_that_fades_stays_two_clips() {
        let source = video(10.0, Some(30.0), false);
        let text = text_picture(400, 100);
        let halves = |fade: f64| {
            let first = with(text_clip(1, fade), |p| p.end = 1.5);
            let second = with(text_clip(1, fade), |p| {
                p.at = 2.5;
                p.start = 1.5;
            });
            layered(&[&source, &text], vec![back_to_back(&[(0.0, 5.0)]), vec![first, second]], vec![])
        };
        // Each half fades at its own ends, as in the viewer.
        let p = plan_of(&halves(0.3), &[&source, &text]).unwrap();
        assert_eq!(p.video[1].len(), 2);
        // Without fades, they are one clip again.
        let p = plan_of(&halves(0.0), &[&source, &text]).unwrap();
        assert_eq!(p.video[1].len(), 1);
    }

    #[test]
    fn fades_longer_than_the_clip_share_it() {
        let source = video(10.0, Some(30.0), false);
        let text = text_picture(400, 100);
        let long = with(text_clip(1, 0.0), |p| {
            p.fade_in = 3.0;
            p.fade_out = 1.0;
        });
        let req = layered(&[&source, &text], vec![back_to_back(&[(0.0, 5.0)]), vec![long]], vec![]);
        let p = plan_of(&req, &[&source, &text]).unwrap();
        assert_eq!((p.video[1][0].fade_in, p.video[1][0].fade_out), (2.25, 0.75));
        assert!(graph(&p).contains("fade=t=out:st=2.250000:d=0.750000:alpha=1"), "{}", graph(&p));
    }

    #[test]
    fn text_pictures_become_files() {
        use crate::engine::png::{encode, png_header};
        let files = text_files(&[png_header(400, 100), png_header(10, 10)], Path::new("scratch")).unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[1].0, Path::new("scratch").join("text-1.png"));
        assert_eq!(files[0].1[..8], b"\x89PNG\r\n\x1a\n"[..]);
        assert!(text_files(&["not base64!".into()], Path::new("scratch")).is_err());
        assert!(text_files(&[encode(b"GIF89a, not a PNG at all")], Path::new("scratch")).is_err());
        assert!(text_files(&[], Path::new("scratch")).unwrap().is_empty());
    }

    #[test]
    fn places_are_worked_out_in_whole_even_pixels() {
        let fmt = Format { width: 1920, height: 1080, fps: 30.0 };
        let wide = video(1.0, Some(30.0), false);
        assert_eq!(place(&Piece::new(0.0, 0.0, 1.0), &wide, &fmt).unwrap(), Place { w: 1920, h: 1080, crop: None, x: 0, y: 0, full: true });
        // A 4:3 picture: fitted to the height, in the middle.
        let square = picture("a.png", 1440, 1080);
        assert_eq!(place(&Piece::new(0.0, 0.0, 1.0), &square, &fmt).unwrap(), Place { w: 1440, h: 1080, crop: None, x: 240, y: 0, full: false });
        // Up and left past the corner.
        let corner = with(Piece::new(0.0, 0.0, 1.0), |p| {
            p.x = -0.5;
            p.y = -0.5;
        });
        assert_eq!(
            place(&corner, &square, &fmt).unwrap(),
            Place { w: 1440, h: 1080, crop: Some((720, 540, 720, 540)), x: 0, y: 0, full: false }
        );
    }
}
