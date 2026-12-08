//! Turns the timeline (clips of one video on a picture track and a sound track) into one FFmpeg
//! run.
//!
//! Each clip starts and ends exactly on the frames chosen on the timeline, so the picture is
//! re-encoded (H.264 at high quality; YouTube re-encodes uploads anyway). Clips can sit in any
//! order, with gaps (black, silent) between them, and the sound can be out of step with the
//! picture, so each track is built on its own and both are joined at the end.
//!
//! Reading: the video is opened once for each "chain" of clips that moves forward through it in
//! timeline order. A chain is read in one pass from just before its first frame, and each clip is
//! trimmed out of it; nothing is held in memory waiting for a later clip. A clip that jumps back
//! (or far ahead) starts a new chain, which jumps straight to it. Only the picture or only the sound
//! is read from each opening.
//!
//! Video cuts sit half a frame before each chosen frame. A frame's timestamp then can't land a
//! hair either side of the cut through rounding, so exactly the frames shown on the timeline are
//! kept. Sound is cut to the sample, with tiny fades at each cut so it doesn't click.
//!
//! Pure: no files are touched, so every case is easy to test.

use std::path::Path;

use serde::Deserialize;

use crate::{
    engine::{
        probe::{MediaInfo, MediaKind},
        render::{check_output, Step},
    },
    error::{AppError, AppResult},
};

/// Frame rate assumed when a video doesn't say what it has.
const DEFAULT_FPS: f64 = 30.0;
/// Fade at each cut, in seconds: too short to hear, long enough to stop a click.
const CUT_FADE: f64 = 0.012;
/// Extra seconds read past a chain's last frame, so nothing at the end is cut short.
const READ_MARGIN: f64 = 1.0;
/// A chain reads through gaps in the video up to this long (seconds); past it, jumping is quicker.
const PICTURE_SKIP: f64 = 10.0;
/// Sound decodes so fast that reading through is almost always quicker than opening again.
const SOUND_SKIP: f64 = 120.0;
/// Past this many openings for the picture, chains read through longer gaps instead.
const MAX_PICTURE_INPUTS: usize = 8;
/// With more openings than this, each decodes with fewer threads, to keep memory down.
const FEW_INPUTS: usize = 2;
/// A filter graph longer than this goes in a file: Windows limits a command line to 32,767 characters.
const LONG_GRAPH: usize = 12_000;
/// AAC at 192 kbps: plenty for YouTube, which re-encodes sound to about 128 kbps.
const AUDIO_BITRATE: &str = "192k";
const STEREO_48K: &str = "aformat=sample_rates=48000:channel_layouts=stereo";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub source_path: String,
    pub output_path: String,
    /// Clips on the picture track.
    #[serde(default)]
    pub video: Vec<Piece>,
    /// Clips on the sound track.
    #[serde(default)]
    pub audio: Vec<Piece>,
}

/// A clip: seconds `start` up to `end` of the original video, placed `at` seconds into the edit.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Piece {
    pub at: f64,
    pub start: f64,
    pub end: f64,
}

impl Piece {
    fn length(&self) -> f64 {
        self.end - self.start
    }

    /// Seconds into the edit where it ends.
    fn finish(&self) -> f64 {
        self.at + self.length()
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
    pub video: Vec<Piece>,
    #[cfg_attr(not(test), allow(dead_code))]
    pub audio: Vec<Piece>,
    /// How many times the video is opened (read by the tests).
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

pub fn build(req: &ExportRequest, source: &MediaInfo, target: &Target) -> AppResult<Plan> {
    check_output(&req.output_path, &[&req.source_path])?;
    if source.kind != MediaKind::Video {
        return Err(AppError::user(format!("{} isn't a video.", source.name)));
    }
    let fps = frame_rate(source);
    let frame = 1.0 / fps;
    let video = tidy(&req.video, source.duration, frame)?;
    let audio = if source.has_audio { tidy(&req.audio, source.duration, frame)? } else { Vec::new() };
    let duration = video.iter().chain(&audio).map(Piece::finish).fold(0.0, f64::max);
    if duration < frame / 2.0 {
        return Err(AppError::user("There's nothing on the timeline to export."));
    }

    let mut g = Graph { source, half: frame / 2.0, inputs: Vec::new(), lines: Vec::new() };
    let (width, height) = (even(source.width), even(source.height));
    picture_track(&mut g, &video, duration, fps, width, height);
    if !audio.is_empty() {
        sound_track(&mut g, &audio, duration, source.duration);
    }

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
        steps: vec![Step { label: "Cutting the video", args, output_secs: duration, weight: 1.0 }],
        duration,
        width,
        height,
        inputs: g.inputs.len(),
        video,
        audio,
        graph_file,
    })
}

/// The video's frame rate, or a usual one if it doesn't say.
fn frame_rate(source: &MediaInfo) -> f64 {
    source.fps.filter(|f| f.is_finite() && (1.0..=300.0).contains(f)).unwrap_or(DEFAULT_FPS)
}

/// A track's clips: inside the video, at least half a frame long, in timeline order, and joined
/// where one follows straight on from the other in the edit and in the video.
fn tidy(pieces: &[Piece], duration: f64, frame: f64) -> AppResult<Vec<Piece>> {
    let tolerance = frame / 2.0;
    let mut list: Vec<Piece> = pieces
        .iter()
        .filter_map(|p| {
            let start = finite(p.start).clamp(0.0, duration);
            let end = finite(p.end).clamp(0.0, duration);
            (end - start >= tolerance).then_some(Piece { at: finite(p.at).max(0.0), start, end })
        })
        .collect();
    list.sort_by(|a, b| a.at.total_cmp(&b.at));
    let mut out: Vec<Piece> = Vec::new();
    for p in list {
        match out.last_mut() {
            Some(prev) if p.at < prev.finish() - tolerance => {
                return Err(AppError::user("Two clips on one track overlap. Undo the last change and export again."))
            }
            // One clip, so the sound doesn't dip where it was split.
            Some(prev) if p.at - prev.finish() < tolerance && (p.start - prev.end).abs() < tolerance => prev.end = p.end,
            _ => out.push(p),
        }
    }
    Ok(out)
}

/// A track from start to end: its clips, and gaps (black or silence) before, between and after them.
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

/// Groups clips (in timeline order) into chains that each move forward through the video, so one
/// opening can read a whole chain in a single pass. A clip joins the chain that has read least
/// beyond its start, unless that means reading through more than `skip` seconds (when it's
/// quicker to open the video again and jump), or there are already `max` chains.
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

/// The FFmpeg inputs and filters being put together.
struct Graph<'a> {
    source: &'a MediaInfo,
    half: f64,
    inputs: Vec<Vec<String>>,
    lines: Vec<String>,
}

impl Graph<'_> {
    /// Opens the video once more, reading from just before `from` to `to` (seconds), and only its
    /// picture or only its sound. Returns the input's number and where its reading starts.
    fn open(&mut self, from: f64, to: f64, picture: bool, threads: Option<u32>) -> (usize, f64) {
        // FFmpeg jumps to `seek` without decoding what comes before; times inside the filters
        // count from there.
        let seek = (from - self.half).max(0.0);
        let mut args = Vec::new();
        if seek > 0.0 {
            args.extend(strings(&["-ss", &num(seek)]));
        }
        if to + READ_MARGIN < self.source.duration {
            args.extend(strings(&["-t", &num(to - seek + READ_MARGIN)]));
        }
        args.extend(strings(if picture { &["-an", "-sn", "-dn"] } else { &["-vn", "-sn", "-dn"] }));
        if let Some(n) = threads {
            args.extend(strings(&["-threads", &n.to_string()]));
        }
        args.extend(strings(&["-i", &self.source.path]));
        self.inputs.push(args);
        (self.inputs.len() - 1, seek)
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
}

/// The picture: each clip trimmed out of its chain, black where there's none, joined as `[vout]`.
fn picture_track(g: &mut Graph, pieces: &[Piece], duration: f64, fps: f64, width: u32, height: u32) {
    let half = g.half;
    let chains = chains(pieces, PICTURE_SKIP, MAX_PICTURE_INPUTS, half);
    let threads = (chains.len() > FEW_INPUTS).then_some(2);
    for chain in &chains {
        let (k, seek) = g.open(pieces[chain[0]].start, pieces[chain[chain.len() - 1]].end, true, threads);
        let streams = g.copies(format!("[{k}:V:0]"), "split", chain.len(), &format!("s{k}_"));
        for (stream, &i) in streams.iter().zip(chain) {
            let p = pieces[i];
            let trim = trim("trim", p.start - half - seek, p.end - half - seek);
            // Square pixels at the size it's shown, so every clip and gap matches.
            g.lines.push(format!("{stream}{trim},setpts=PTS-STARTPTS,scale={width}:{height},setsar=1[v{i}]"));
        }
    }
    let mut joined = String::new();
    let list = segments(pieces, duration, half);
    for (n, segment) in list.iter().enumerate() {
        match segment {
            Segment::Clip(i) => joined.push_str(&format!("[v{i}]")),
            Segment::Gap(secs) => {
                let frames = (secs * fps).round().max(1.0);
                g.lines.push(format!(
                    "color=c=black:s={width}x{height}:r={},trim=end_frame={frames},setsar=1[vg{n}]",
                    rate(fps)
                ));
                joined.push_str(&format!("[vg{n}]"));
            }
        }
    }
    g.lines.push(format!("{joined}concat=n={}:v=1:a=0,format=yuv420p[vout]", list.len()));
}

/// The sound: each clip trimmed out of its chain, silence where there's none, joined as `[aout]`.
fn sound_track(g: &mut Graph, pieces: &[Piece], duration: f64, source_duration: f64) {
    let tolerance = g.half;
    for chain in chains(pieces, SOUND_SKIP, usize::MAX, tolerance) {
        let (k, seek) = g.open(pieces[chain[0]].start, pieces[chain[chain.len() - 1]].end, false, None);
        let streams = g.copies(format!("[{k}:a:0]"), "asplit", chain.len(), &format!("t{k}_"));
        for (stream, &i) in streams.iter().zip(&chain) {
            let p = pieces[i];
            let trim = trim("atrim", p.start - seek, p.end - seek);
            let mut line = format!("{stream}{trim},asetpts=PTS-STARTPTS,{STEREO_48K}");
            // Fade wherever the sound jumps: everywhere but the very start, or the very end, of
            // both the video and the edit.
            let fade = CUT_FADE.min(p.length() / 3.0);
            if p.start > 0.0005 || p.at > 0.0005 {
                line.push_str(&format!(",afade=t=in:d={}", num(fade)));
            }
            if p.end < source_duration - 0.0005 || p.finish() < duration - 0.0005 {
                line.push_str(&format!(",afade=t=out:st={}:d={}", num(p.length() - fade), num(fade)));
            }
            g.lines.push(format!("{line}[a{i}]"));
        }
    }
    let mut joined = String::new();
    let list = segments(pieces, duration, tolerance);
    for (n, segment) in list.iter().enumerate() {
        match segment {
            Segment::Clip(i) => joined.push_str(&format!("[a{i}]")),
            Segment::Gap(secs) => {
                let samples = (secs * 48_000.0).round().max(1.0);
                g.lines.push(format!("anullsrc=r=48000:cl=stereo,atrim=end_sample={samples}[ag{n}]"));
                joined.push_str(&format!("[ag{n}]"));
            }
        }
    }
    g.lines.push(format!("{joined}concat=n={}:v=0:a=1[aout]", list.len()));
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

    /// Clips one after another from the start of the edit, from (start, end) pairs.
    fn back_to_back(clips: &[(f64, f64)]) -> Vec<Piece> {
        let mut at = 0.0;
        clips
            .iter()
            .map(|&(start, end)| {
                let p = Piece { at, start, end };
                at += end - start;
                p
            })
            .collect()
    }

    fn request(video: Vec<Piece>, audio: Vec<Piece>) -> ExportRequest {
        ExportRequest { source_path: "clip.mp4".into(), output_path: "out.mp4".into(), video, audio }
    }

    fn plan_of(req: &ExportRequest, source: &MediaInfo) -> AppResult<Plan> {
        let target = Target { write_to: Path::new("out.mp4.part"), aac_encoder: "aac_mf", graph_path: Path::new("graph.txt") };
        build(req, source, &target)
    }

    /// The same clips on both tracks, as the timeline starts out.
    fn plan(clips: &[(f64, f64)], source: &MediaInfo) -> AppResult<Plan> {
        plan_of(&request(back_to_back(clips), back_to_back(clips)), source)
    }

    fn arg_after<'a>(p: &'a Plan, flag: &str) -> Vec<&'a str> {
        p.steps[0].args.windows(2).filter(|w| w[0] == flag).map(|w| w[1].as_str()).collect()
    }

    fn graph(p: &Plan) -> &str {
        p.graph_file.as_deref().unwrap_or_else(|| arg_after(p, "-filter_complex")[0])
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
        assert!(g.contains("[0:V:0]trim=end=3.000000,setpts=PTS-STARTPTS,scale=1920:1080,setsar=1[v0]"), "{g}");
        assert!(g.contains("[1:a:0]atrim=start=0.016667:end=3.016667,asetpts=PTS-STARTPTS"), "{g}");
        assert!(g.contains("afade=t=in:d=0.012000"), "{g}");
        assert!(g.contains("afade=t=out:st=2.988000:d=0.012000[a0]"), "{g}");
        assert!(g.contains("[v0]concat=n=1:v=1:a=0,format=yuv420p[vout]"), "{g}");
        assert!(g.contains("[a0]concat=n=1:v=0:a=1[aout]"), "{g}");
        assert_eq!(arg_after(&p, "-map"), ["[vout]", "[aout]"]);
        assert_eq!(arg_after(&p, "-c:v"), ["libx264"]);
        assert_eq!(arg_after(&p, "-c:a"), ["aac_mf"]);
        assert_eq!(p.steps[0].args.last().unwrap(), "out.mp4.part");
        assert_eq!(p.steps[0].output_secs, 3.0);
    }

    #[test]
    fn cutting_out_the_middle_reads_the_video_once_per_track() {
        let p = plan(&[(0.0, 3.0), (5.0, 10.0)], &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.video.len(), 2);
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
        assert!(g.contains("[t1_0]atrim=end=3.000000,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=out:st=2.988000:d=0.012000[a0]"), "{g}");
        assert!(g.contains("[t1_1]atrim=start=5.000000:end=10.000000,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:d=0.012000[a1]"), "{g}");
        assert!(g.contains("[v0][v1]concat=n=2:v=1:a=0"), "{g}");
        assert!(g.contains("[a0][a1]concat=n=2:v=0:a=1[aout]"), "{g}");
    }

    #[test]
    fn clips_that_follow_on_are_read_as_one() {
        // A cut that removed nothing: the sound must not dip there.
        let p = plan(&[(0.0, 2.0), (2.0, 4.0), (6.0, 8.0)], &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(
            p.video,
            vec![Piece { at: 0.0, start: 0.0, end: 4.0 }, Piece { at: 4.0, start: 6.0, end: 8.0 }]
        );
        assert!(graph(&p).contains("concat=n=2:v=1"));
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
        assert!(g.contains("[v0][v1]concat=n=2"), "{g}");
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
        let video_clip = vec![Piece { at: 1.0, start: 2.0, end: 3.0 }];
        let sound = vec![Piece { at: 0.0, start: 0.0, end: 3.0 }];
        let p = plan_of(&request(video_clip, sound), &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.duration, 3.0);
        let g = graph(&p);
        assert!(g.contains("color=c=black:s=1920x1080:r=30,trim=end_frame=30,setsar=1[vg0]"), "{g}");
        assert!(g.contains("color=c=black:s=1920x1080:r=30,trim=end_frame=30,setsar=1[vg2]"), "{g}");
        assert!(g.contains("[vg0][v0][vg2]concat=n=3:v=1:a=0"), "{g}");
        assert!(g.contains("[a0]concat=n=1:v=0:a=1[aout]"), "{g}");

        // Sound that starts later: silence first.
        let late = vec![Piece { at: 0.5, start: 0.0, end: 1.0 }];
        let p = plan_of(&request(back_to_back(&[(0.0, 2.0)]), late), &video(10.0, Some(30.0), true)).unwrap();
        let g = graph(&p);
        assert!(g.contains("anullsrc=r=48000:cl=stereo,atrim=end_sample=24000[ag0]"), "{g}");
        assert!(g.contains("anullsrc=r=48000:cl=stereo,atrim=end_sample=24000[ag2]"), "{g}");
        assert!(g.contains("[ag0][a0][ag2]concat=n=3:v=0:a=1[aout]"), "{g}");
        // It jumps into the sound at the start of the video, after silence: it fades in.
        assert!(g.contains("afade=t=in"), "{g}");
    }

    #[test]
    fn sound_on_its_own_still_makes_a_video() {
        let p = plan_of(&request(vec![], back_to_back(&[(1.0, 2.0)])), &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.inputs, 1);
        let g = graph(&p);
        assert!(g.contains("color=c=black:s=1920x1080:r=30,trim=end_frame=30,setsar=1[vg0]"), "{g}");
        assert_eq!(arg_after(&p, "-map"), ["[vout]", "[aout]"]);
    }

    #[test]
    fn a_silent_video_stays_silent() {
        let p = plan(&[(1.0, 2.0), (3.0, 4.0)], &video(10.0, Some(25.0), false)).unwrap();
        let g = graph(&p);
        assert!(!g.contains("atrim") && !g.contains(":a:0]"), "{g}");
        assert!(g.contains("[v0][v1]concat=n=2:v=1:a=0"), "{g}");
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
        let clips = vec![
            Piece { at: 0.0, start: -3.0, end: 1.0 },
            Piece { at: 1.0, start: 9.5, end: 40.0 },
            Piece { at: 9.0, start: f64::NAN, end: f64::INFINITY },
        ];
        let p = plan_of(&request(clips, vec![]), &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.video, vec![Piece { at: 0.0, start: 0.0, end: 1.0 }, Piece { at: 1.0, start: 9.5, end: 10.0 }]);
    }

    #[test]
    fn an_empty_timeline_is_refused() {
        assert!(plan(&[], &video(10.0, Some(30.0), true)).is_err());
        // Shorter than a frame.
        assert!(plan(&[(1.0, 1.01)], &video(10.0, Some(30.0), true)).is_err());
    }

    #[test]
    fn overlapping_clips_on_a_track_are_refused() {
        let clips = vec![Piece { at: 0.0, start: 0.0, end: 5.0 }, Piece { at: 4.0, start: 6.0, end: 7.0 }];
        assert!(plan_of(&request(clips, vec![]), &video(10.0, Some(30.0), true)).is_err());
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
    fn refuses_to_overwrite_the_original() {
        let mut req = request(back_to_back(&[(0.0, 1.0)]), vec![]);
        req.output_path = "CLIP.MP4".into();
        assert!(plan_of(&req, &video(10.0, Some(30.0), true)).is_err());
    }

    #[test]
    fn only_videos_can_be_cut() {
        let mut song = video(100.0, None, true);
        song.kind = MediaKind::Audio;
        assert!(plan(&[(0.0, 10.0)], &song).is_err());
    }

    #[test]
    fn odd_sizes_become_even() {
        let mut source = video(10.0, Some(30.0), true);
        (source.width, source.height) = (641, 361);
        let p = plan(&[(0.0, 1.0)], &source).unwrap();
        assert_eq!((p.width, p.height), (640, 360));
        assert!(graph(&p).contains("scale=640:360,setsar=1"));
    }
}
