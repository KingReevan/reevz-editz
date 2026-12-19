//! The waveform drawn under the song: how loud each slice of it is.
//!
//! FFmpeg decodes the song to mono 8 kHz samples, which stream through here without being kept:
//! an hour of sound needs about 450 KB. The exact length comes from counting those samples,
//! which is more precise than the length an MP3 file claims.
//!
//! The edit's timeline zooms in to single frames, so it gets the loudness of every 2 ms instead
//! (`fine`): a byte each, about 1.8 MB for an hour.

use std::{path::Path, process::Stdio};

use serde::Serialize;
use tokio::io::AsyncReadExt;

use super::ffmpeg::{collect_stderr, command, summarize_stderr, tools};
use crate::error::{AppError, AppResult};

const SAMPLE_RATE: u32 = 8_000;
/// Samples per bucket: 32 ms at 8 kHz.
const BUCKET: usize = 256;
/// Samples per bucket of the fine loudness: 2 ms at 8 kHz.
const FINE_BUCKET: usize = 16;

#[derive(Debug, Clone, Serialize)]
pub struct Waveform {
    /// Seconds, counted from the decoded sound.
    pub duration: f64,
    /// Loudness of each slice, 0.0–1.0, scaled so quiet parts are still visible.
    pub peaks: Vec<f32>,
}

pub async fn compute(path: &Path, bins: usize) -> AppResult<Waveform> {
    let (buckets, samples) = decode(path, BUCKET).await?;
    Ok(Waveform {
        duration: samples as f64 / SAMPLE_RATE as f64,
        peaks: reduce(&buckets, bins.clamp(16, 20_000)),
    })
}

/// How loud every 2 ms of the sound is: the length in seconds and the values per second (each a
/// little-endian f64), then one byte per 2 ms, 0–255, scaled as `reduce` scales.
pub async fn fine(path: &Path) -> AppResult<Vec<u8>> {
    let (buckets, samples) = decode(path, FINE_BUCKET).await?;
    let per_second = SAMPLE_RATE as f64 / FINE_BUCKET as f64;
    Ok(encode_fine(&buckets, samples as f64 / SAMPLE_RATE as f64, per_second))
}

/// The average loudness of every `bucket` samples of the sound in `path`, and how many samples it has.
async fn decode(path: &Path, bucket: usize) -> AppResult<(Vec<f32>, u64)> {
    let tools = tools()?;
    let mut child = command(&tools.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-i"])
        .arg(path)
        .args(["-map", "0:a:0", "-ac", "1", "-ar", &SAMPLE_RATE.to_string(), "-f", "f32le", "-"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stderr = collect_stderr(&mut child);
    let mut out = child.stdout.take().expect("stdout is piped");

    let mut acc = Buckets::new(bucket);
    let mut buf = vec![0u8; 1 << 16];
    // Bytes of a sample split across two reads.
    let mut carry: Vec<u8> = Vec::with_capacity(4);
    loop {
        let n = out.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        let mut data = &buf[..n];
        if !carry.is_empty() {
            let take = (4 - carry.len()).min(data.len());
            carry.extend_from_slice(&data[..take]);
            data = &data[take..];
            if carry.len() == 4 {
                acc.push(f32::from_le_bytes([carry[0], carry[1], carry[2], carry[3]]));
                carry.clear();
            }
        }
        let whole = data.len() / 4 * 4;
        for s in data[..whole].chunks_exact(4) {
            acc.push(f32::from_le_bytes([s[0], s[1], s[2], s[3]]));
        }
        carry.extend_from_slice(&data[whole..]);
    }

    let status = child.wait().await?;
    if !status.success() {
        let why = summarize_stderr(&stderr.await.unwrap_or_default());
        return Err(AppError::user(format!("Couldn't read the sound in that file ({why}).")));
    }
    let (buckets, samples) = acc.finish();
    if samples == 0 {
        return Err(AppError::user("That file has no sound in it."));
    }
    Ok((buckets, samples))
}

/// Average loudness of every `size` samples.
struct Buckets {
    size: usize,
    out: Vec<f32>,
    sum: f32,
    count: usize,
    samples: u64,
}

impl Buckets {
    fn new(size: usize) -> Self {
        Self { size: size.max(1), out: Vec::new(), sum: 0.0, count: 0, samples: 0 }
    }

    fn push(&mut self, sample: f32) {
        if sample.is_finite() {
            self.sum += sample.abs();
        }
        self.count += 1;
        self.samples += 1;
        if self.count == self.size {
            self.out.push(self.sum / self.size as f32);
            self.sum = 0.0;
            self.count = 0;
        }
    }

    fn finish(mut self) -> (Vec<f32>, u64) {
        if self.count > 0 {
            self.out.push(self.sum / self.count as f32);
        }
        (self.out, self.samples)
    }
}

/// Squeezes the buckets into `bins` values: the loudest bucket in each bin, scaled 0–1, then
/// square-rooted so quiet parts still show.
fn reduce(buckets: &[f32], bins: usize) -> Vec<f32> {
    if buckets.is_empty() || bins == 0 {
        return vec![0.0; bins];
    }
    let n = buckets.len();
    let mut peaks: Vec<f32> = (0..bins)
        .map(|i| {
            let start = i * n / bins;
            let end = ((i + 1) * n / bins).max(start + 1).min(n);
            buckets[start.min(n - 1)..end].iter().copied().fold(0.0, f32::max)
        })
        .collect();
    let max = peaks.iter().copied().fold(0.0, f32::max);
    for p in &mut peaks {
        *p = if max > 0.0 { (*p / max).sqrt() } else { 0.0 };
    }
    peaks
}

/// The fine loudness as bytes (see `fine`).
fn encode_fine(buckets: &[f32], duration: f64, per_second: f64) -> Vec<u8> {
    let max = buckets.iter().copied().fold(0.0, f32::max);
    let mut out = Vec::with_capacity(16 + buckets.len());
    out.extend_from_slice(&duration.to_le_bytes());
    out.extend_from_slice(&per_second.to_le_bytes());
    out.extend(buckets.iter().map(|&b| if max > 0.0 { ((b / max).sqrt() * 255.0).round() as u8 } else { 0 }));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buckets_average_absolute_loudness() {
        let mut b = Buckets::new(BUCKET);
        for i in 0..(BUCKET + 2) {
            b.push(if i % 2 == 0 { 0.5 } else { -0.5 });
        }
        let (out, samples) = b.finish();
        assert_eq!(samples, (BUCKET + 2) as u64);
        assert_eq!(out, vec![0.5, 0.5]);
    }

    #[test]
    fn reduce_keeps_the_loudest_and_scales_to_one() {
        let peaks = reduce(&[0.0, 0.25, 1.0, 0.04], 2);
        assert_eq!(peaks, vec![0.5, 1.0]);
    }

    #[test]
    fn reduce_stretches_short_sounds() {
        let peaks = reduce(&[1.0, 0.0], 4);
        assert_eq!(peaks.len(), 4);
        assert_eq!(peaks[0], 1.0);
        assert_eq!(peaks[3], 0.0);
    }

    #[test]
    fn reduce_handles_silence() {
        assert_eq!(reduce(&[0.0, 0.0], 3), vec![0.0, 0.0, 0.0]);
        assert_eq!(reduce(&[], 2), vec![0.0, 0.0]);
    }

    #[test]
    fn fine_loudness_is_a_byte_a_bucket_after_its_length() {
        let bytes = encode_fine(&[0.0, 0.25, 1.0], 0.006, 500.0);
        assert_eq!(bytes.len(), 16 + 3);
        assert_eq!(f64::from_le_bytes(bytes[0..8].try_into().unwrap()), 0.006);
        assert_eq!(f64::from_le_bytes(bytes[8..16].try_into().unwrap()), 500.0);
        // Square-rooted like the waveform: a quarter as loud draws half as tall.
        assert_eq!(&bytes[16..], &[0, 128, 255]);
        assert_eq!(&encode_fine(&[0.0, 0.0], 1.0, 500.0)[16..], &[0, 0]);
    }
}
