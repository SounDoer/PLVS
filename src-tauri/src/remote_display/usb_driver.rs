//! Read-only diagnostics for Windows. This never selects a device for pairing.
use super::Shared;
use serde::Serialize;
use std::time::{Duration, Instant};
use windows_sys::{
  core::w,
  Win32::Devices::{
    DeviceAndDriverInstallation::*,
    Properties::{DEVPKEY_Device_Service, DEVPROP_TYPE_STRING},
  },
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Stage {
  Detecting,
  Service,
  Waiting,
  Repair,
  Ready,
}

#[derive(Clone, Copy, Serialize)]
pub(super) struct Guide {
  generation: u64,
  pub(super) stage: Stage,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Binding {
  Absent,
  Multiple,
  Pending(u32),
  Started(u32),
}

#[derive(Default)]
pub(super) struct Monitor {
  generation: u64,
  // A transient Windows devnode handle distinguishes the remaining phone
  // after an ambiguous scan. It never leaves this monitor.
  attached: Option<(u32, Instant)>,
  missing: Option<Instant>,
  // Only a fresh device observation can advance the driver timeout.
  waiting: Option<(Instant, Instant)>,
  binding: Option<Binding>,
  listed: Option<bool>,
}

impl Monitor {
  pub(super) fn inventory(&mut self, listed: Option<bool>) {
    self.listed = listed;
    if listed != Some(false) {
      self.waiting = None;
    }
  }

  fn observe(&mut self, binding: Option<Binding>, now: Instant) {
    self.binding = binding;
    let node = match binding {
      Some(Binding::Absent) => {
        // The photo node can briefly disappear as Windows binds the composite driver.
        let since = *self.missing.get_or_insert(now);
        if now.duration_since(since) >= Duration::from_millis(1200) {
          self.attached = None;
          self.waiting = None;
        }
        return;
      }
      None | Some(Binding::Multiple) => {
        // Neither a failed scan nor several phones establish a removal or
        // a missing driver. Wait for an unambiguous observation.
        self.missing = None;
        self.waiting = None;
        return;
      }
      Some(Binding::Pending(node) | Binding::Started(node)) => node,
    };
    self.missing = None;
    if self.attached.is_none_or(|(previous, _)| previous != node) {
      self.attached = Some((node, now));
      self.waiting = None;
      self.generation += 1;
    }
    // Count only time with a working provider and no listed cable. The
    // user may take several minutes to finish installing Apple support.
    if binding == Some(Binding::Pending(node)) && self.listed == Some(false) {
      let (_, last) = self.waiting.get_or_insert((now, now));
      *last = now;
    } else {
      self.waiting = None;
    }
  }

  pub(super) fn guide(&self, now: Instant) -> Option<Guide> {
    let age = now.duration_since(self.attached?.1);
    let binding = self.binding?;
    let stage = if binding == Binding::Multiple {
      return None;
    } else if self.listed == Some(true) {
      Stage::Ready
    } else if binding == Binding::Absent || age < Duration::from_secs(3) {
      Stage::Detecting
    } else if self.listed.is_none() {
      Stage::Service
    } else if matches!(binding, Binding::Started(_)) {
      Stage::Ready
    } else if self
      .waiting
      .is_some_and(|(first, last)| last.duration_since(first) >= Duration::from_secs(60))
    {
      Stage::Repair
    } else {
      Stage::Waiting
    };
    Some(Guide {
      generation: self.generation,
      stage,
    })
  }
}

// Normal-mode iPhone/iPad product IDs in Apple's USB driver. Avoid accessories,
// Apple TV, watches and recovery mode. Unknown products can still connect via mux.
fn mobile_id(hardware: &str) -> bool {
  let Some(pid) = hardware.strip_prefix("VID_05AC&PID_") else {
    return false;
  };
  pid.len() == 4
    && matches!(
      u16::from_str_radix(pid, 16),
      Ok(0x1290..=0x1294 | 0x1297 | 0x1299 | 0x129a | 0x129c..=0x12a6 | 0x12a8..=0x12ac)
    )
}

fn started_service(instance: &[u16]) -> Option<(u32, String)> {
  let (mut node, mut flags, mut problem, mut kind) = (0, 0, 0, 0);
  let mut name = [0u16; 256];
  let mut size = std::mem::size_of_val(&name) as u32;
  // SAFETY: instance includes its terminator. CM borrows the initialized
  // output fields and the writable UTF-16 buffer (size supplied in bytes).
  unsafe {
    if CM_Locate_DevNodeW(&mut node, instance.as_ptr(), CM_LOCATE_DEVNODE_NORMAL) != CR_SUCCESS {
      return None;
    }
    if CM_Get_DevNode_Status(&mut flags, &mut problem, node, 0) != CR_SUCCESS {
      return None;
    }
    if flags & DN_STARTED == 0 || problem != 0 {
      return Some((node, String::new()));
    }
    match CM_Get_DevNode_PropertyW(
      node,
      &DEVPKEY_Device_Service,
      &mut kind,
      name.as_mut_ptr().cast(),
      &mut size,
      0,
    ) {
      CR_SUCCESS if kind == DEVPROP_TYPE_STRING => {}
      CR_NO_SUCH_VALUE => return Some((node, String::new())),
      _ => return None,
    }
  }
  let service = String::from_utf16_lossy(name.split(|c| *c == 0).next()?).to_ascii_lowercase();
  Some((node, service))
}

fn scan() -> Option<Binding> {
  let flags = CM_GETIDLIST_FILTER_ENUMERATOR | CM_GETIDLIST_FILTER_PRESENT;
  let mut len = 0;
  // SAFETY: the immutable enumerator is terminated. CM reports the MULTI_SZ
  // length in UTF-16 units. A racing arrival is retried on the next sample.
  let ids = unsafe {
    if CM_Get_Device_ID_List_SizeW(&mut len, w!("USB"), flags) != CR_SUCCESS {
      return None;
    }
    let mut ids = vec![0u16; len as usize];
    if CM_Get_Device_ID_ListW(w!("USB"), ids.as_mut_ptr(), len, flags) != CR_SUCCESS {
      return None;
    }
    ids
  };
  let mut parent = None;
  let mut winusb = false;
  for id in ids.split_inclusive(|c| *c == 0) {
    if id.len() <= 1 || id.last() != Some(&0) {
      break;
    }
    // Only inspect the hardware portion. Never retain or publish instance IDs.
    let Some(part) = id.split(|c| *c == b'\\' as u16).nth(1) else {
      continue;
    };
    let part = String::from_utf16_lossy(part).to_ascii_uppercase();
    let (product, interface) = part.split_once("&MI_").unwrap_or((&part, ""));
    if !mobile_id(product) {
      continue;
    }
    let (node, service) = started_service(id)?;
    if interface.is_empty() {
      // A single guide cannot safely diagnose multiple attached phones.
      if parent.is_some() {
        return Some(Binding::Multiple);
      }
      parent = Some((node, service));
    } else if service == "winusb" {
      winusb = true;
    }
  }
  let Some((node, service)) = parent else {
    return Some(Binding::Absent);
  };
  Some(match service.as_str() {
    "usbaapl" | "usbaapl64" => Binding::Started(node),
    "usbccgp" if winusb => Binding::Started(node),
    _ => Binding::Pending(node),
  })
}

pub(super) async fn watch(shared: &Shared) {
  loop {
    let sample = tokio::task::spawn_blocking(scan).await;
    {
      let Ok(mut state) = shared.state.lock() else {
        return;
      };
      if state.closed {
        return;
      }
      state
        .usb_driver
        .observe(sample.ok().flatten(), Instant::now());
    }
    tokio::time::sleep(Duration::from_millis(850)).await;
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn normal_mobile_products_exclude_computers_accessories_and_recovery() {
    for product in ["1290", "12A8", "12AB"] {
      assert!(mobile_id(&format!("VID_05AC&PID_{product}")));
    }
    for product in [
      "VID_05AC&PID_12A7",
      "VID_05AC&PID_12AF",
      "VID_05AC&PID_1281",
      "VID_05AC&PID_024F",
      "VID_0403&PID_12AB",
    ] {
      assert!(!mobile_id(product));
    }
  }

  #[test]
  fn photo_only_attachment_waits_then_offers_help_until_mux_or_driver_recovers() {
    let mut monitor = Monitor::default();
    let start = Instant::now();
    let at = |seconds| start + Duration::from_secs(seconds);
    let photo = Some(Binding::Pending(7));
    assert!(monitor.guide(start).is_none());
    monitor.observe(photo, start);
    assert_eq!(monitor.guide(at(2)).unwrap().stage, Stage::Detecting);
    assert_eq!(monitor.guide(at(3)).unwrap().stage, Stage::Service);
    // Installation took longer than the driver timeout.
    monitor.inventory(Some(false));
    monitor.observe(photo, at(75));
    assert_eq!(monitor.guide(at(75)).unwrap().stage, Stage::Waiting);
    monitor.observe(Some(Binding::Absent), at(89));
    monitor.observe(photo, at(90));
    monitor.observe(photo, at(134));
    assert_eq!(monitor.guide(at(134)).unwrap().stage, Stage::Waiting);
    monitor.observe(photo, at(135));
    assert_eq!(monitor.guide(at(135)).unwrap().stage, Stage::Repair);
    monitor.inventory(Some(true));
    assert_eq!(monitor.guide(at(136)).unwrap().stage, Stage::Ready);
    monitor.inventory(Some(false));
    monitor.observe(Some(Binding::Started(7)), at(137));
    let ready = monitor.guide(at(138)).unwrap();
    assert_eq!(ready.stage, Stage::Ready);
    assert_eq!(ready.generation, 1);
    monitor.observe(Some(Binding::Absent), at(139));
    monitor.observe(Some(Binding::Absent), at(141));
    assert!(monitor.guide(at(141)).is_none());
    monitor.observe(Some(Binding::Started(7)), at(142));
    assert_eq!(monitor.guide(at(145)).unwrap().generation, 2);
    assert_eq!(monitor.guide(at(145)).unwrap().stage, Stage::Ready);
  }

  #[test]
  fn failed_scans_and_provider_loss_cannot_age_into_driver_repair() {
    let mut monitor = Monitor::default();
    let start = Instant::now();
    let at = |seconds| start + Duration::from_secs(seconds);
    let photo = Some(Binding::Pending(1));
    monitor.inventory(Some(false));
    monitor.observe(photo, start);
    assert_eq!(monitor.guide(at(61)).unwrap().stage, Stage::Waiting);
    monitor.observe(None, at(62));
    assert!(monitor.guide(at(65)).is_none());
    monitor.observe(photo, at(70));
    assert_eq!(monitor.guide(at(70)).unwrap().stage, Stage::Waiting);
    monitor.inventory(None);
    assert_eq!(monitor.guide(at(140)).unwrap().stage, Stage::Service);
    monitor.inventory(Some(false));
    monitor.observe(photo, at(141));
    assert_eq!(monitor.guide(at(141)).unwrap().stage, Stage::Waiting);
  }

  #[test]
  fn a_second_phone_hides_help_without_rearming_the_first_phone() {
    let mut monitor = Monitor::default();
    let start = Instant::now();
    let at = |seconds| start + Duration::from_secs(seconds);
    monitor.observe(Some(Binding::Pending(1)), start);
    let original = monitor.guide(at(4)).unwrap().generation;
    for second in [5, 8] {
      monitor.observe(Some(Binding::Multiple), at(second));
      assert!(monitor.guide(at(second)).is_none());
    }
    monitor.observe(Some(Binding::Pending(1)), at(9));
    assert_eq!(monitor.guide(at(9)).unwrap().generation, original);
    monitor.observe(Some(Binding::Multiple), at(10));
    monitor.observe(Some(Binding::Pending(2)), at(14));
    assert_ne!(monitor.guide(at(18)).unwrap().generation, original);
  }
}
