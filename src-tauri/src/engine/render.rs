//! Making a finished file: FFmpeg steps run in turn under one progress bar, writing beside the
//! target, and the result moved into place only when every step worked. A failed or cancelled
//! export never leaves half a video, or replaces a file that was there.

use std::path::{Path, PathBuf};

use super::ffmpeg;
use crate::{
    error::{AppError, AppResult},
    jobs::CancelToken,
};

/// One FFmpeg run.
#[derive(Debug)]
pub struct Step {
    /// Shown while it runs, such as "Adding the song".
    pub label: &'static str,
    pub args: Vec<String>,
    /// Seconds of output it writes, to turn FFmpeg's progress into a fraction.
    pub output_secs: f64,
    /// Its share of the whole job's progress bar.
    pub weight: f64,
}

/// Runs each step in turn. `report` gets a label when a step starts, and the progress of all the
/// steps together (0–1) as they go.
pub async fn run_steps(
    steps: &[Step],
    token: &CancelToken,
    mut report: impl FnMut(Option<&str>, f64),
) -> AppResult<()> {
    let total: f64 = steps.iter().map(|s| s.weight).sum::<f64>().max(f64::EPSILON);
    let mut done = 0.0;
    for step in steps {
        if token.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        report(Some(step.label), done / total);
        ffmpeg::run_with_progress(&step.args, step.output_secs, token, |p| {
            report(None, (done + p * step.weight) / total)
        })
        .await?;
        done += step.weight;
    }
    Ok(())
}

/// Where the last step writes: `<output>.part`.
pub fn partial_path(output: &Path) -> PathBuf {
    let mut name = output.as_os_str().to_owned();
    name.push(".part");
    PathBuf::from(name)
}

/// Moves the finished partial file into place, or deletes it if the steps failed.
pub fn finish(steps: AppResult<()>, partial: &Path, output: &Path) -> AppResult<()> {
    if let Err(e) = steps {
        let _ = std::fs::remove_file(partial);
        return Err(e);
    }
    if let Err(e) = std::fs::rename(partial, output) {
        let _ = std::fs::remove_file(partial);
        return Err(AppError::user(format!("Couldn't save {}: {e}", output.display())));
    }
    Ok(())
}

/// Refuses to write over one of the files being read, or into a folder that doesn't exist.
pub fn check_output(output: &str, inputs: &[&str]) -> AppResult<()> {
    let same = |a: &str, b: &str| a.replace('\\', "/").eq_ignore_ascii_case(&b.replace('\\', "/"));
    if inputs.iter().any(|input| same(output, input)) {
        return Err(AppError::user("Choose a different name so your original file isn't replaced."));
    }
    match Path::new(output).parent() {
        Some(dir) if dir.as_os_str().is_empty() || dir.is_dir() => Ok(()),
        _ => Err(AppError::user("The folder to save in doesn't exist.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_file_sits_beside_the_output() {
        assert_eq!(partial_path(Path::new("C:/videos/out.mp4")), PathBuf::from("C:/videos/out.mp4.part"));
    }

    #[test]
    fn never_writes_over_an_input() {
        assert!(check_output("C:\\clips\\A.mp4", &["c:/clips/a.MP4"]).is_err());
        assert!(check_output("out.mp4", &["a.mp4", "b.mp3"]).is_ok());
        assert!(check_output("Z:/no/such/folder/out.mp4", &["a.mp4"]).is_err());
    }
}
