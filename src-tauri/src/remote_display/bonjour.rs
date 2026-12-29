//! Keep the system Bonjour registration alive only while sharing.
use std::ffi::{c_char, c_void, CString};
use std::ptr;

type Callback = unsafe extern "C" fn(
  *mut c_void,
  u32,
  i32,
  *const c_char,
  *const c_char,
  *const c_char,
  *mut c_void,
);

extern "C" {
  fn DNSServiceRegister(
    service: *mut *mut c_void,
    flags: u32,
    interface: u32,
    name: *const c_char,
    kind: *const c_char,
    domain: *const c_char,
    host: *const c_char,
    port: u16,
    len: u16,
    txt: *const c_void,
    callback: Option<Callback>,
    context: *mut c_void,
  ) -> i32;
  fn DNSServiceRefDeallocate(service: *mut c_void);
}

pub(super) struct Registration(*mut c_void);
// SAFETY: No callbacks or shared access. The only subsequent call is deallocation.
unsafe impl Send for Registration {}

impl Registration {
  pub fn failed(&mut self) -> bool {
    false
  }

  pub fn start(label: &str, endpoint: std::net::SocketAddr, interface: u32) -> Option<Self> {
    let mut service = ptr::null_mut();
    let name = CString::new(label).ok()?;
    // SAFETY: Bonjour copies the C strings before returning. A null callback
    // requests automatic conflict resolution with no run-loop dispatch.
    let result = unsafe {
      DNSServiceRegister(
        &mut service,
        0,
        interface,
        name.as_ptr(),
        c"_plvs-remote._tcp".as_ptr(),
        c"local.".as_ptr(),
        ptr::null(),
        endpoint.port().to_be(),
        0,
        ptr::null(),
        None,
        ptr::null_mut(),
      )
    };
    if result == 0 && !service.is_null() {
      Some(Self(service))
    } else {
      None
    }
  }
}

impl Drop for Registration {
  fn drop(&mut self) {
    // SAFETY: This type owns exactly one successful registration.
    unsafe {
      DNSServiceRefDeallocate(self.0);
    }
  }
}
