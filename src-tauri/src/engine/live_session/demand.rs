//! Compile display requests only when an attachment changes. One immutable plan
//! follows each PCM batch through analysis, archive publication and delivery.
use crate::ipc::{
  commands::validate_analysis_requests,
  types::{AnalysisRequests, AudioFramePayload, VectorscopeAnalysisRequest},
};
use std::{
  collections::BTreeMap,
  sync::{Arc, Mutex, Weak},
};

#[derive(Default)]
pub(crate) struct Plan {
  pub union: AnalysisRequests,
  pub(super) routes: BTreeMap<u64, (u64, Weak<super::delivery::Port>)>,
  projections: BTreeMap<u64, Option<Arc<AnalysisRequests>>>,
}

impl Plan {
  pub(super) fn projection(&self, id: u64) -> Option<Arc<AnalysisRequests>> {
    // Follow Desktop has no independent slot. A present None means
    // this attachment needs the entire union and can skip filtering.
    self
      .projections
      .get(&id)
      .or_else(|| self.projections.get(&0))
      .cloned()
      .flatten()
  }
}

#[derive(Default)]
pub(crate) struct Registry {
  next: u64,
  ports: BTreeMap<u64, Weak<super::delivery::Port>>,
  versions: BTreeMap<u64, u64>,
  slots: BTreeMap<u64, Arc<AnalysisRequests>>,
  pub plan: Arc<Plan>,
}

impl Registry {
  pub fn desktop(&mut self, requests: AnalysisRequests) -> Result<(), String> {
    validate_analysis_requests(&requests)?;
    self.slots.insert(0, Arc::new(requests));
    self.compile();
    Ok(())
  }

  fn compile(&mut self) {
    let mut plan = Plan::default();
    for (&id, port) in &self.ports {
      if let Some(&version) = self.versions.get(&id) {
        plan.routes.insert(id, (version, port.clone()));
      }
    }
    let union = &mut plan.union;
    // With no desktop pair the scalar measurement still defaults to L/R.
    // An observer requesting R/L must not silently become the primary pair.
    if self.slots.get(&0).is_none_or(|r| r.vectorscope.is_empty())
      && self.slots.values().any(|r| !r.vectorscope.is_empty())
    {
      union.vectorscope.push(VectorscopeAnalysisRequest {
        key: "vectorscope:pair:0:1".into(),
        x: 0,
        y: 1,
      });
    }
    for r in self.slots.values() {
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
    for (&id, r) in &self.slots {
      plan
        .projections
        .insert(id, (**r != *union).then(|| r.clone()));
    }
    if !self.slots.contains_key(&0) && *union != AnalysisRequests::default() {
      plan.projections.insert(0, Some(Arc::default()));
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

// Configuration handles may outlive the connection. They never own demand.
#[derive(Clone)]
pub(crate) struct Configuration(Weak<Lease>);

impl Configuration {
  pub fn replace(&self, expected: u64, requests: Option<AnalysisRequests>) -> Result<u64, String> {
    if let Some(r) = &requests {
      validate_analysis_requests(r)?;
    }
    let lease = self.0.upgrade().ok_or("Display detached")?;
    let mut registry = lease
      .registry
      .lock()
      .map_err(|_| "analysis registry unavailable")?;
    // Compare and advance the revision under the same lock as plan publication.
    let version = registry.versions.entry(lease.id).or_default();
    if *version != expected {
      return Err("Display settings changed".into());
    }
    *version += 1;
    if let Some(r) = requests {
      registry.slots.insert(lease.id, Arc::new(r));
    } else {
      registry.slots.remove(&lease.id);
    }
    registry.compile();
    Ok(expected + 1)
  }
}

impl Lease {
  pub fn new(registry: &Arc<Mutex<Registry>>) -> Result<Arc<Self>, String> {
    let mut g = registry
      .lock()
      .map_err(|_| "analysis registry unavailable")?;
    g.next += 1;
    Ok(Arc::new(Self {
      id: g.next,
      registry: registry.clone(),
    }))
  }
  // A route becomes visible together with its first accepted projection.
  pub(super) fn bind(&self, port: &Arc<super::delivery::Port>) -> Result<(), String> {
    self
      .registry
      .lock()
      .map_err(|_| "analysis registry unavailable")?
      .ports
      .insert(self.id, Arc::downgrade(port));
    Ok(())
  }

  pub fn configuration(self: &Arc<Self>) -> Configuration {
    Configuration(Arc::downgrade(self))
  }
}

impl Drop for Lease {
  fn drop(&mut self) {
    if let Ok(mut registry) = self.registry.lock() {
      registry.ports.remove(&self.id);
      registry.versions.remove(&self.id);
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
    let same = Lease::new(&registry).unwrap();
    same.configuration().replace(0, Some(request(1))).unwrap();
    let duplicate = registry.lock().unwrap().plan.clone();
    assert_eq!(duplicate.union, request(1));
    assert!(duplicate.projection(same.id).is_none());
    let mut extra = request(0);
    extra.spatial_frequency = true;
    extra.spectral_waveform = true;
    let other = Lease::new(&registry).unwrap();
    other.configuration().replace(0, Some(extra)).unwrap();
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
    let peer = Lease::new(&registry).unwrap();
    peer.configuration().replace(0, Some(request(1))).unwrap();
    let handle = peer.configuration();
    assert_eq!(registry.lock().unwrap().plan.union.vectorscope[0].x, 0);
    assert_eq!(handle.replace(1, Some(request(0))), Ok(2));
    assert!(handle.replace(1, Some(request(1))).is_err());
    let mut invalid = request(1);
    invalid.vectorscope[0].key = "invalid".into();
    assert!(handle.replace(2, Some(invalid)).is_err());
    assert_eq!(registry.lock().unwrap().plan.union, request(0));
    drop(peer);
    assert!(handle.replace(2, Some(request(1))).is_err());
    assert_eq!(
      registry.lock().unwrap().plan.union,
      AnalysisRequests::default()
    );
  }
}
