//! Orchestrates capture → DSP → IPC throttling.

mod file_timeline;
#[cfg(any(test, feature = "dev-identity"))]
mod history_blocks;
#[cfg(any(test, feature = "dev-identity"))]
mod history_file;
#[cfg(any(test, feature = "dev-identity"))]
mod history_handoff;
#[cfg(feature = "dev-identity")]
pub(crate) mod history_probe;
#[cfg(feature = "dev-identity")]
mod history_timeline;
pub mod meter_pipeline;
mod waveform_accumulator;

pub use meter_pipeline::MeterPipeline;
