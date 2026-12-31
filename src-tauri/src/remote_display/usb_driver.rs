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
  Pending,
  Started,
}

#[derive(Default)]
pub(super) struct Monitor {
  generation: u64,
  attached: Option<Instant>,
  missing: Option<Instant>,
  waiting: Option<Instant>,
  binding: Option<Binding>,
  listed: bool,
}

impl Monitor {
  pub(super) fn inventory(&mut self, listed: bool) {
    self.listed = listed;
    if listed {
      self.waiting = None;
    }
  }

  fn observe(&mut self, binding: Binding, now: Instant) {
    if binding == Binding::Absent {
      // The photo node can briefly disappear as Windows binds the composite driver.
      let since = *self.missing.get_or_insert(now);
      if now.duration_since(since) >= Duration::from_millis(1200) {
        self.attached = None;
        self.waiting = None;
      }
      self.binding = None;
      return;
    }
    self.missing = None;
    if self.attached.is_none() {
      self.attached = Some(now);
      self.generation += 1;
    }
    self.binding = Some(binding);
    if binding == Binding::Pending && !self.listed {
      self.waiting.get_or_insert(now);
    } else {
      self.waiting = None;
    }
  }

  pub(super) fn guide(&self, provider: bool, now: Instant) -> Option<Guide> {
    let age = now.duration_since(self.attached?);
    let stage = if self.listed {
      Stage::Ready
    } else if self.binding.is_none() || age < Duration::from_secs(3) {
      Stage::Detecting
    } else if !provider {
      Stage::Service
    } else if self.binding == Some(Binding::Started) {
      Stage::Ready
    } else if self
      .waiting
      .is_some_and(|t| now.duration_since(t) >= Duration::from_secs(60))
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

fn started_service(instance: &[u16]) -> Option<String> {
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
      return Some(String::new());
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
      CR_NO_SUCH_VALUE => return Some(String::new()),
      _ => return None,
    }
  }
  Some(String::from_utf16_lossy(name.split(|c| *c == 0).next()?).to_ascii_lowercase())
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
    let service = started_service(id)?;
    if interface.is_empty() {
      // A single guide cannot safely diagnose multiple attached phones.
      if parent.is_some() {
        return Some(Binding::Absent);
      }
      parent = Some(service);
    } else if service == "winusb" {
      winusb = true;
    }
  }
  Some(match parent.as_deref() {
    None => Binding::Absent,
    Some("usbaapl" | "usbaapl64") => Binding::Started,
    Some("usbccgp") if winusb => Binding::Started,
    Some(_) => Binding::Pending,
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
      if let Ok(Some(binding)) = sample {
        state.usb_driver.observe(binding, Instant::now());
      }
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
    assert!(monitor.guide(true, start).is_none());
    monitor.observe(Binding::Pending, start);
    assert_eq!(monitor.guide(true, at(2)).unwrap().stage, Stage::Detecting);
    assert_eq!(monitor.guide(false, at(3)).unwrap().stage, Stage::Service);
    assert_eq!(monitor.guide(true, at(3)).unwrap().stage, Stage::Waiting);
    monitor.observe(Binding::Absent, at(14));
    monitor.observe(Binding::Pending, at(15));
    assert_eq!(monitor.guide(true, at(59)).unwrap().stage, Stage::Waiting);
    assert_eq!(monitor.guide(true, at(60)).unwrap().stage, Stage::Repair);
    monitor.inventory(true);
    assert_eq!(monitor.guide(true, at(61)).unwrap().stage, Stage::Ready);
    monitor.inventory(false);
    monitor.observe(Binding::Started, at(62));
    let ready = monitor.guide(true, at(63)).unwrap();
    assert_eq!(ready.stage, Stage::Ready);
    assert_eq!(ready.generation, 1);
    monitor.observe(Binding::Absent, at(64));
    monitor.observe(Binding::Absent, at(66));
    assert!(monitor.guide(true, at(66)).is_none());
    monitor.observe(Binding::Started, at(67));
    assert_eq!(monitor.guide(true, at(70)).unwrap().generation, 2);
    assert_eq!(monitor.guide(true, at(70)).unwrap().stage, Stage::Ready);
  }
}
