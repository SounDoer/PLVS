//! Orchestrates capture → DSP → IPC throttling.

mod file_timeline;
mod history_blocks;
mod history_file;
mod history_handoff;
mod history_header;
mod history_spectrum;
mod history_stereo;
mod history_timeline;
mod history_waveform;
#[cfg(all(windows, feature = "dev-identity"))]
pub(crate) mod history_writes;
pub(crate) mod live_history;
pub(crate) mod live_session;
pub mod meter_pipeline;
mod waveform_accumulator;

pub use meter_pipeline::MeterPipeline;
