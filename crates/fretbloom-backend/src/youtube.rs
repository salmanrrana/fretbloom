use crate::{
    process::{directory_bytes, run_process},
    BackendError, Config,
};
use serde_json::Value;
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

const DEFAULT_FORMAT: &str = "bestaudio/best";

pub struct AcquiredMedia {
    pub source_path: PathBuf,
    pub title: Option<String>,
    pub duration_hint: Option<f64>,
}
pub fn valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn exceeds_size_limit(format: &Value, limit: u64) -> bool {
    format["filesize"]
        .as_f64()
        .or_else(|| format["filesize_approx"].as_f64())
        .is_some_and(|size| size > limit as f64)
}

fn valid_format_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn fallback_audio_format(info: &Value, limit: u64) -> Option<&str> {
    info["formats"]
        .as_array()?
        .iter()
        .filter_map(|format| {
            let id = format["format_id"].as_str()?;
            let protocol = format["protocol"].as_str()?;
            let hls = protocol.starts_with("m3u8");
            // YouTube can omit acodec and bitrate on audio-only HLS variants.
            if (!hls && protocol != "https")
                || format["vcodec"] != "none"
                || format["acodec"] == "none"
                || format["has_drm"] == true
                || exceeds_size_limit(format, limit)
                || info["format_id"] == id
                || !valid_format_id(id)
            {
                return None;
            }
            let bitrate = format["abr"]
                .as_f64()
                .or_else(|| format["tbr"].as_f64())
                .unwrap_or(0.0);
            Some((id, hls, bitrate))
        })
        // Prefer HLS over another direct stream. yt-dlp lists better formats last on ties.
        .max_by(|a, b| a.1.cmp(&b.1).then_with(|| a.2.total_cmp(&b.2)))
        .map(|(id, _, _)| id)
}

pub async fn acquire_youtube(
    video_id: &str,
    work_dir: &Path,
    config: &Config,
    cancel: &CancellationToken,
) -> Result<AcquiredMedia, BackendError> {
    if !valid_video_id(video_id) {
        return Err(BackendError::new("INVALID_REQUEST"));
    }
    let token = cancel.child_token();
    let operation = acquire(video_id, work_dir, config, &token);
    tokio::pin!(operation);
    tokio::select! {
        result = &mut operation => result,
        _ = tokio::time::sleep(config.youtube_timeout) => {
            token.cancel();
            let _ = operation.await;
            Err(BackendError::new("PROCESSING_TIMEOUT"))
        }
    }
}
async fn acquire(
    video_id: &str,
    dir: &Path,
    config: &Config,
    cancel: &CancellationToken,
) -> Result<AcquiredMedia, BackendError> {
    let url = format!("https://www.youtube.com/watch?v={video_id}");
    let common: Vec<OsString> = [
        "--ignore-config",
        "--no-cache-dir",
        "--no-cookies",
        "--no-cookies-from-browser",
        "--no-playlist",
        "--no-progress",
        "--no-warnings",
        "--socket-timeout",
        "15",
        "--retries",
        "1",
        "--concurrent-fragments",
        "1",
        "--fragment-retries",
        "1",
        "--js-runtimes",
    ]
    .into_iter()
    .map(OsString::from)
    .chain(std::iter::once(OsString::from(format!(
        "node:{}",
        config.node.display()
    ))))
    .collect();
    let mut metadata = common.clone();
    metadata.extend(
        [
            "--format",
            DEFAULT_FORMAT,
            "--dump-single-json",
            "--skip-download",
            "--",
            &url,
        ]
        .into_iter()
        .map(OsString::from),
    );
    let read_metadata = || {
        run_process(
            &config.yt_dlp,
            &metadata,
            dir,
            config,
            cancel,
            config.youtube_timeout,
            config.max_process_output,
        )
    };
    let mut output = read_metadata().await?;
    if !output.success {
        tokio::select! {
            _ = cancel.cancelled() => return Err(BackendError::new("JOB_CANCELED")),
            _ = tokio::time::sleep(Duration::from_millis(500)) => {}
        }
        output = read_metadata().await?;
    }
    if !output.success {
        return Err(BackendError::new("YOUTUBE_UNAVAILABLE"));
    }
    let info: Value = serde_json::from_slice(&output.stdout)
        .map_err(|_| BackendError::new("YOUTUBE_UNAVAILABLE"))?;
    let duration = info["duration"]
        .as_f64()
        .filter(|v| v.is_finite() && *v > 0.0)
        .ok_or_else(|| BackendError::new("YOUTUBE_UNAVAILABLE"))?;
    if info["is_live"] == true || info["live_status"] == "is_live" {
        return Err(BackendError::new("YOUTUBE_UNAVAILABLE"));
    }
    if duration > config.max_duration_seconds as f64 {
        return Err(BackendError::new("DURATION_LIMIT"));
    }
    for entry in std::iter::once(&info).chain(
        ["requested_downloads", "requested_formats"]
            .into_iter()
            .flat_map(|key| info[key].as_array().into_iter().flatten()),
    ) {
        if exceeds_size_limit(entry, config.max_source_bytes) {
            return Err(BackendError::new("SOURCE_TOO_LARGE"));
        }
    }
    let formats = std::iter::once(DEFAULT_FORMAT)
        .chain(fallback_audio_format(&info, config.max_source_bytes));
    for format in formats {
        let mut command = common.clone();
        // YouTube HLS can contain raw AAC labeled as MP4. Copy it into an M4A
        // container so the decoder can keep its existing format allowlist.
        if format != DEFAULT_FORMAT || info["vcodec"] == "none" {
            command.extend(["--remux-video", "mp4>m4a/aac>m4a"].map(OsString::from));
        }
        command.extend(
            [
                "--format",
                format,
                "--abort-on-unavailable-fragments",
                "--max-filesize",
                &config.max_source_bytes.to_string(),
                "--output",
                "source.%(ext)s",
                "--",
                &url,
            ]
            .into_iter()
            .map(OsString::from),
        );
        // The monitor is independent of yt-dlp's advertised size and includes fragments and .part files.
        let local = cancel.child_token();
        let watchdog = local.clone();
        let download = run_process(
            &config.yt_dlp,
            &command,
            dir,
            config,
            &local,
            config.youtube_timeout,
            config.max_process_output,
        );
        tokio::pin!(download);
        let mut monitor = tokio::time::interval(Duration::from_millis(20));
        let result = loop {
            tokio::select! {
                result = &mut download => break result,
                _ = monitor.tick() => if directory_bytes(dir).await? > config.max_source_bytes {
                    watchdog.cancel(); let _ = (&mut download).await; return Err(BackendError::new("SOURCE_TOO_LARGE"));
                }
            }
        }?;
        let bytes = directory_bytes(dir).await?;
        if bytes > config.max_source_bytes || (!result.success && bytes == config.max_source_bytes)
        {
            return Err(BackendError::new("SOURCE_TOO_LARGE"));
        }
        let mut entries = tokio::fs::read_dir(dir).await?;
        let mut sources = Vec::new();
        while let Some(entry) = entries.next_entry().await? {
            if entry.file_type().await?.is_file()
                && entry.file_name().to_string_lossy().starts_with("source.")
            {
                sources.push(entry.path());
            }
        }
        // A successful exit can still leave only an empty file or a .part-FragN fragment.
        if let [source] = sources.as_slice() {
            if result.success
                && source.file_stem().is_some_and(|s| s == "source")
                && !matches!(
                    source.extension().and_then(|s| s.to_str()),
                    None | Some("" | "part" | "ytdl" | "temp" | "tmp")
                )
                && tokio::fs::metadata(source).await?.len() > 0
            {
                return Ok(AcquiredMedia {
                    source_path: source.clone(),
                    title: info["title"]
                        .as_str()
                        .map(|s| s.chars().filter(|c| !c.is_control()).take(300).collect()),
                    duration_hint: Some(duration),
                });
            }
        }
        for source in sources {
            tokio::fs::remove_file(source).await?;
        }
    }
    Err(BackendError::new("YOUTUBE_UNAVAILABLE"))
}
