//! Only an authenticated welcome carries this name. Discovery remains opaque.
#[cfg(target_os = "macos")]
fn system_name() -> Option<String> {
  use objc2_foundation::NSString;
  use std::ptr;
  #[link(name = "SystemConfiguration", kind = "framework")]
  extern "C" {
    fn SCDynamicStoreCopyComputerName(
      store: *const std::ffi::c_void,
      encoding: *mut u32,
    ) -> *const std::ffi::c_void;
    fn CFRelease(value: *const std::ffi::c_void);
  }
  // SAFETY: both inputs are optional. Copy returns an owned CFString,
  // toll-free bridged to NSString. Copy the text before balancing ownership.
  unsafe {
    let name = SCDynamicStoreCopyComputerName(ptr::null(), ptr::null_mut());
    if name.is_null() {
      return None;
    }
    let text = (&*name.cast::<NSString>()).to_string();
    CFRelease(name);
    Some(text)
  }
}

#[cfg(windows)]
fn system_name() -> Option<String> {
  use windows_sys::Win32::System::SystemInformation::{
    ComputerNameDnsHostname, GetComputerNameExW,
  };
  let mut name = [0u16; 256];
  let mut len = name.len() as u32;
  // SAFETY: len is the buffer capacity in UTF-16 code units.
  if unsafe { GetComputerNameExW(ComputerNameDnsHostname, name.as_mut_ptr(), &mut len) } == 0 {
    return None;
  }
  String::from_utf16(&name[..len as usize]).ok()
}

fn label(name: Option<&str>, identity: &str) -> String {
  let name = name
    .map(str::trim)
    .filter(|n| !n.is_empty() && !n.contains(char::is_control))
    .unwrap_or(if cfg!(windows) { "PC" } else { "Mac" });
  match identity {
    "com.soundoer.plvs.dev" => format!("{name} · Dev"),
    "com.soundoer.plvs.preview" => format!("{name} · Preview"),
    _ => name.to_owned(),
  }
}

pub(super) fn name() -> String {
  label(system_name().as_deref(), env!("PLVS_APP_ID"))
}

#[test]
fn labels_distinguish_installed_apps_without_changing_the_system_name() {
  for (suffix, expected) in [
    ("", "录音室"),
    (".dev", "录音室 · Dev"),
    (".preview", "录音室 · Preview"),
  ] {
    assert_eq!(
      label(Some("录音室"), &format!("com.soundoer.plvs{suffix}")),
      expected
    );
  }
  assert!(!label(None, "").is_empty());
}
