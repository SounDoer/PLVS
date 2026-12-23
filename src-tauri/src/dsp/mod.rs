//! DSP: PCM → meters (Peak, LUFS, FFT, correlation).

mod bounded_loudness;
pub(crate) mod channel_layouts;
pub mod channel_sel;
pub(crate) mod channel_weights;
pub mod dialogue;
mod dialogue_worker;
#[cfg(test)]
mod ebu_conformance;
#[cfg(test)]
mod ffmpeg_reference;
pub mod filters;
pub mod gating;
#[cfg(test)]
mod live_cost;
pub mod loudness;
pub mod max_locations;
pub mod meter;
#[cfg(test)]
mod metering_observations;
pub mod peak;
pub mod shared_spectral_engine;
mod sliding_window;
pub(crate) mod spectral_plan;
pub mod spectral_transform;
pub mod spectral_waveform;
pub mod spectrum;
pub mod spectrum_bank;
mod spectrum_consumer;
#[cfg(test)]
mod spectrum_differential;
#[cfg(test)]
mod spectrum_fixtures;
pub mod speech;
pub mod stereo_map;
pub mod summary_meter;
pub mod vectorscope;

pub use channel_sel::{SpectrumChannelSel, SpectrumView};
pub use loudness::LoudnessMeter;
pub use meter::{Meter, PcmContext};
#[cfg(test)]
pub use spectrum::SpectrumMeter;
pub(crate) use spectrum_bank::spectrum_band_centers;
pub use spectrum_bank::OctaveSmoothing;
pub(crate) use spectrum_consumer::SpectralOutput;
pub use vectorscope::VectorscopeMeter;
