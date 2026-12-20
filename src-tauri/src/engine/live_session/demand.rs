//! Compile display requests only when an attachment changes. One immutable plan
//! follows each PCM batch through analysis, archive publication and delivery.
use crate::ipc::{
  commands::validate_analysis_requests,
  types::{AnalysisRequests, AudioFramePayload, VectorscopeAnalysisRequest},
};
use std::{
  collections::BTreeMap,
  sync::{Arc, Mutex},
};

#[derive(Default)]
pub(crate) struct Plan {
  pub union: AnalysisRequests,
  projections: BTreeMap<u64, Arc<AnalysisRequests>>,
}

impl Plan {
  pub(super) fn projection(&self, id: u64) -> Option<Arc<AnalysisRequests>> {
    self.projections.get(&id).cloned()
  }
}

#[derive(Default)]
pub(crate) struct Registry {
  next: u64,
  slots: BTreeMap<u64, (u64, Arc<AnalysisRequests>)>,
  pub plan: Arc<Plan>,
}

impl Registry {
  pub fn desktop(&mut self, requests: AnalysisRequests) -> Result<(), String> {
    self
      .replace(0, self.slots.get(&0).map_or(0, |s| s.0), requests)
      .map(|_| ())
  }

  fn replace(&mut self, id: u64, version: u64, requests: AnalysisRequests) -> Result<u64, String> {
    validate_analysis_requests(&requests)?;
    if self.slots.get(&id).map_or(0, |s| s.0) != version {
      return Err("Display settings changed".into());
    }
    self.slots.insert(id, (version + 1, Arc::new(requests)));
    self.compile();
    Ok(version + 1)
  }

  fn compile(&mut self) {
    let mut plan = Plan::default();
    let union = &mut plan.union;
    // With no desktop pair the scalar measurement still defaults to L/R.
    // An observer requesting R/L must not silently become the primary pair.
    if self
      .slots
      .get(&0)
      .is_none_or(|(_, r)| r.vectorscope.is_empty())
      && self.slots.values().any(|(_, r)| !r.vectorscope.is_empty())
    {
      union.vectorscope.push(VectorscopeAnalysisRequest {
        key: "vectorscope:pair:0:1".into(),
        x: 0,
        y: 1,
      });
    }
    for (_, r) in self.slots.values() {
      for row in &r.spectrum {
        if !union.spectrum.iter().any(|v| v.key == row.key) {
          union.spectrum.push(row.clone())
        }
      }
      for row in &r.vectorscope {
        if !union.vectorscope.iter().any(|v| v.key == row.key) {
          union.vectorscope.push(row.clone())
        }
      }
      for row in &r.stereo_map {
        if !union.stereo_map.iter().any(|v| v.key == row.key) {
          union.stereo_map.push(row.clone())
        }
      }
      union.spatial_frequency |= r.spatial_frequency;
      union.spectral_waveform |= r.spectral_waveform;
    }
    for (&id, (_, r)) in &self.slots {
      if **r != *union {
        plan.projections.insert(id, r.clone());
      }
    }
    if !self.slots.contains_key(&0) && *union != AnalysisRequests::default() {
      plan.projections.insert(0, Arc::default());
    }
    self.plan = Arc::new(plan);
  }
}

// Reader owns this lease, so even a disconnected display with an empty queue
// drops its unique work without a final command or another audio frame.
pub(super) struct Lease {
  pub id: u64,
  registry: Arc<Mutex<Registry>>,
}

impl Lease {
  pub fn attach(
    registry: &Arc<Mutex<Registry>>,
    requests: AnalysisRequests,
  ) -> Result<Self, String> {
    let mut g = registry
      .lock()
      .map_err(|_| "analysis registry unavailable")?;
    g.next += 1;
    let id = g.next;
    g.replace(id, 0, requests)?;
    Ok(Self {
      id,
      registry: registry.clone(),
    })
  }
}

impl Drop for Lease {
  fn drop(&mut self) {
    if let Ok(mut registry) = self.registry.lock() {
      registry.slots.remove(&self.id);
      registry.compile();
    }
  }
}

pub(super) fn project(frame: &mut AudioFramePayload, r: &AnalysisRequests) {
  let spectrum = |k: &String| r.spectrum.iter().any(|row| row.key == *k);
  let scope = |k: &String| r.vectorscope.iter().any(|row| row.key == *k);
  let stereo = |k: &String| r.stereo_map.iter().any(|row| row.key == *k);
  frame.spectrum_results_by_key.retain(|k, _| spectrum(k));
  frame.vectorscope_results_by_key.retain(|k, _| scope(k));
  frame.stereo_map_results_by_key.retain(|k, _| stereo(k));
  if let Some(v) = &mut frame.visual_hist_tick {
    v.spectrum_by_key.retain(|k, _| spectrum(k));
    v.vectorscope_by_key.retain(|k, _| scope(k));
    v.stereo_map_by_key.retain(|k, _| stereo(k));
    if !r.spatial_frequency {
      v.spatial_bands.clear();
    }
    if !r.spectral_waveform {
      v.dominant_frequency_hz.clear();
      v.spectral_centroid_hz.clear();
      v.tonality.clear();
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::engine::MeterPipeline;

  fn request(x: u16) -> AnalysisRequests {
    let y = 1 - x;
    AnalysisRequests {
      vectorscope: vec![VectorscopeAnalysisRequest {
        x,
        y,
        key: format!("vectorscope:pair:{x}:{y}"),
      }],
      ..Default::default()
    }
  }

  #[test]
  fn equal_keys_share_a_single_tick_and_distinct_views_get_only_requested_rows() {
    let registry = Arc::new(Mutex::new(Registry::default()));
    registry.lock().unwrap().desktop(request(1)).unwrap();
    let same = Lease::attach(&registry, request(1)).unwrap();
    let duplicate = registry.lock().unwrap().plan.clone();
    assert_eq!(duplicate.union, request(1));
    assert!(duplicate.projection(same.id).is_none());
    let mut extra = request(0);
    extra.spatial_frequency = true;
    extra.spectral_waveform = true;
    let other = Lease::attach(&registry, extra).unwrap();
    let plan = registry.lock().unwrap().plan.clone();
    assert_eq!(plan.union.vectorscope.len(), 2);
    assert_eq!(plan.union.vectorscope[0].x, 1);
    assert!(plan.union.spatial_frequency && plan.union.spectral_waveform);
    let frame = MeterPipeline::new(48000, 2)
      .push_pcm_f32_with_requests(&[0.1; 9600], &plan.union, None, false, Default::default())
      .unwrap();
    assert_eq!(
      frame
        .visual_hist_tick
        .as_ref()
        .unwrap()
        .vectorscope_by_key
        .len(),
      2
    );
    for (id, x) in [(0, 1), (same.id, 1), (other.id, 0)] {
      let mut view = frame.clone();
      project(&mut view, &plan.projection(id).unwrap());
      assert_eq!(view.vectorscope_results_by_key.len(), 1);
      let tick = view.visual_hist_tick.unwrap();
      assert_eq!(tick.vectorscope_by_key.len(), 1);
      assert!(tick
        .vectorscope_by_key
        .contains_key(&request(x).vectorscope[0].key));
    }
    drop(other);
    assert_eq!(registry.lock().unwrap().plan.union, request(1));
    assert_eq!(plan.union.vectorscope.len(), 2);
  }

  #[test]
  fn observer_cannot_replace_default_primary_or_overwrite_a_newer_configuration() {
    let registry = Arc::new(Mutex::new(Registry::default()));
    let peer = Lease::attach(&registry, request(1)).unwrap();
    {
      let mut g = registry.lock().unwrap();
      assert_eq!(g.plan.union.vectorscope[0].x, 0);
      assert_eq!(g.replace(peer.id, 1, request(0)), Ok(2));
      assert!(g.replace(peer.id, 1, request(1)).is_err());
      let mut invalid = request(1);
      invalid.vectorscope[0].key = "invalid".into();
      assert!(g.replace(peer.id, 2, invalid).is_err());
      assert_eq!(g.plan.union, request(0));
    }
    drop(peer);
    assert_eq!(
      registry.lock().unwrap().plan.union,
      AnalysisRequests::default()
    );
  }
}
