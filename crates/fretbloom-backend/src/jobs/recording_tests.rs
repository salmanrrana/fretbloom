use super::analyze_song;
use crate::{media::decode_media, Config};
use fretbloom_analysis::{AnalysisOptions, ChordQuality, HarmonyKind, WarningCode, SAMPLE_RATE_HZ};
use std::process::Command;
use tokio_util::sync::CancellationToken;

#[test]
fn quiet_tail_does_not_contradict_measured_tuning_or_signal() {
    let rate = SAMPLE_RATE_HZ as usize;
    let mut pcm = vec![0.0; 31 * rate];
    for (i, sample) in pcm[..rate].iter_mut().enumerate() {
        *sample = 0.15 * (std::f32::consts::TAU * 440.0 * i as f32 / rate as f32).sin();
    }
    let output = analyze_song(
        &pcm,
        SAMPLE_RATE_HZ,
        &AnalysisOptions::default(),
        &|| false,
        &mut |_| {},
    )
    .unwrap();
    assert!(output.result.tuning.estimated_offset_cents.is_some());
    assert!(!output.result.warnings.iter().any(|w| matches!(
        w.code,
        WarningCode::LowSignal | WarningCode::TuningUncertain
    )));
}

#[tokio::test]
async fn opposite_phase_after_a_silent_intro_preserves_chord_and_playback_time() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("chord.wav");
    let config = Config::from_env().unwrap();
    // A full silent analysis section, then a C major triad with inverted right channel.
    let status = Command::new(&config.ffmpeg)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "aevalsrc=0.15*(sin(2*PI*130.81*t)+sin(2*PI*164.81*t)+sin(2*PI*196*t)):s=24000:d=1",
            "-af",
            "adelay=31000:all=1,pan=stereo|c0=c0|c1=-1*c0",
        ])
        .arg(&source)
        .status()
        .unwrap();
    assert!(status.success());

    let decoded = decode_media(&source, dir.path(), &config, &CancellationToken::new())
        .await
        .unwrap();
    assert!(decoded
        .warnings
        .iter()
        .any(|w| w.code == WarningCode::ChannelCancellation));
    let playback = std::fs::read(decoded.playback_wav).unwrap();
    let bytes_per_second = SAMPLE_RATE_HZ as usize * 2;
    let attack = 44 + 31 * bytes_per_second;
    assert_eq!(playback.len(), attack + bytes_per_second);
    assert!(playback[44..attack].iter().all(|&b| b == 0));
    assert!(playback[attack..].iter().any(|&b| b != 0));

    let output = analyze_song(
        &decoded.mono,
        decoded.sample_rate_hz,
        &AnalysisOptions::default(),
        &|| false,
        &mut |_| {},
    )
    .unwrap();
    assert!(!output
        .result
        .warnings
        .iter()
        .any(|w| w.code == WarningCode::LowSignal));
    assert!(output.result.harmony.iter().any(|event| {
        event.start >= 31.0
            && event.start <= 31.5
            && event.end > 31.5
            && matches!(&event.kind, HarmonyKind::Chord { primary, .. }
                if primary.chord.root_pc == 0 && primary.chord.quality == ChordQuality::Maj)
    }));
}
