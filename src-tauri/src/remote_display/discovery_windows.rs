//! Windows DNS-SD. Scope mDNS to the listener's interface. QR enrollment
//! connects directly and remains usable if the system blocks discovery.
use std::{ffi::c_void, net::SocketAddr, ptr};
use tokio::sync::oneshot;
use windows_sys::Win32::{
  Foundation::DNS_REQUEST_PENDING,
  NetworkManagement::Dns::*,
  System::SystemInformation::{ComputerNameDnsHostname, GetComputerNameExW},
};

pub(super) struct Registration {
  // Dropping the receiver withdraws an existing record. A registration
  // completing after Stop will drop its record in the callback instead.
  ready: oneshot::Receiver<Result<Published, u32>>,
  published: Option<Published>,
}

struct Instance(*mut DNS_SERVICE_INSTANCE);
// SAFETY: This is the sole owner of a DNS API allocation. It has no thread
// affinity and ownership is transferred only after the operation completes.
unsafe impl Send for Instance {}

impl Drop for Instance {
  fn drop(&mut self) {
    if !self.0.is_null() {
      // SAFETY: Both constructed and callback instances use this allocator.
      unsafe { DnsServiceFreeInstance(self.0) }
    }
  }
}

struct Published {
  service: Option<Instance>,
  interface: u32,
}

impl Drop for Published {
  fn drop(&mut self) {
    if let Some(service) = self.service.take() {
      submit(service, self.interface, None);
    }
  }
}

impl Registration {
  pub fn failed(&mut self) -> bool {
    if self.published.is_some() {
      return false;
    }
    match self.ready.try_recv() {
      Ok(Ok(record)) => {
        self.published = Some(record);
        false
      }
      Err(oneshot::error::TryRecvError::Empty) => false,
      _ => true,
    }
  }

  pub fn start(label: &str, endpoint: SocketAddr, interface: u32) -> Option<Self> {
    let SocketAddr::V4(address) = endpoint else {
      return None;
    };
    let ip = u32::from_ne_bytes(address.ip().octets());
    if interface == 0 {
      return None;
    }
    let name: Vec<u16> = format!("{label}._plvs-remote._tcp.local\0")
      .encode_utf16()
      .collect();
    // An arbitrary alias gives a valid SRV record without a resolvable A
    // record. Use the host name the system actually answers for on mDNS.
    let mut host = [0u16; 256];
    let mut len = host.len() as u32;
    // SAFETY: len is the buffer capacity in UTF-16 code units.
    if unsafe { GetComputerNameExW(ComputerNameDnsHostname, host.as_mut_ptr(), &mut len) } == 0 {
      return None;
    }
    let host: Vec<u16> = host[..len as usize]
      .iter()
      .copied()
      .chain(".local\0".encode_utf16())
      .collect();
    // SAFETY: DnsServiceConstructInstance copies the terminated names and
    // address. Windows takes a host-order port.
    let service = Instance(unsafe {
      DnsServiceConstructInstance(
        name.as_ptr(),
        host.as_ptr(),
        &ip,
        ptr::null(),
        address.port(),
        0,
        0,
        0,
        ptr::null(),
        ptr::null(),
      )
    });
    if service.0.is_null() {
      eprintln!(
        "Remote Display DNS-SD instance creation failed: {}",
        std::io::Error::last_os_error()
      );
      return None;
    }
    let (send, receive) = oneshot::channel();
    submit(service, interface, Some(send)).then_some(Self {
      ready: receive,
      published: None,
    })
  }
}

struct Pending {
  request: DNS_SERVICE_REGISTER_REQUEST,
  _service: Instance,
  reply: Option<oneshot::Sender<Result<Published, u32>>>,
}

fn submit(
  service: Instance,
  interface: u32,
  reply: Option<oneshot::Sender<Result<Published, u32>>>,
) -> bool {
  let register = reply.is_some();
  let op = Box::new(Pending {
    request: DNS_SERVICE_REGISTER_REQUEST {
      Version: DNS_QUERY_REQUEST_VERSION1,
      InterfaceIndex: interface,
      pServiceInstance: service.0,
      pRegisterCompletionCallback: Some(complete),
      ..Default::default()
    },
    _service: service,
    reply,
  });
  let raw = Box::into_raw(op);
  // SAFETY: keep the request and the original instance alive until the
  // single completion callback. Immediate errors have no callback.
  unsafe {
    (*raw).request.pQueryContext = raw.cast();
    let request = ptr::addr_of!((*raw).request);
    let code = if register {
      DnsServiceRegister(request, ptr::null_mut())
    } else {
      DnsServiceDeRegister(request, ptr::null_mut())
    };
    if code != DNS_REQUEST_PENDING as u32 {
      eprintln!("Remote Display DNS-SD request failed: {code}");
      drop(Box::from_raw(raw));
      return false;
    }
  }
  true
}

unsafe extern "system" fn complete(
  status: u32,
  context: *const c_void,
  result: *const DNS_SERVICE_INSTANCE,
) {
  // SAFETY: submit transfers this allocation to the callback on DNS_REQUEST_PENDING.
  let op = unsafe { Box::from_raw(context.cast_mut().cast::<Pending>()) };
  let copy = Instance(result.cast_mut());
  if let Some(reply) = op.reply {
    let _ = reply.send(if status == 0 && !copy.0.is_null() {
      Ok(Published {
        service: Some(copy),
        interface: op.request.InterfaceIndex,
      })
    } else {
      Err(status)
    });
  }
}

#[cfg(test)]
#[tokio::test]
#[ignore = "requires a private IPv4 interface with Windows mDNS enabled"]
async fn windows_registers_the_paired_service_label_and_port() {
  use std::time::Duration;
  let network = super::network::current().expect("No physical private IPv4 network");
  let endpoint = SocketAddr::from((network.ip, 49871));
  let name = format!("PLVS-{:016x}", uuid::Uuid::new_v4().as_u128() as u64);
  let registration =
    Registration::start(&name, endpoint, network.interface).expect("DNS-SD registration failed");
  let published = tokio::time::timeout(Duration::from_secs(8), registration.ready)
    .await
    .unwrap()
    .unwrap()
    .expect("Windows declined registration");
  // SAFETY: the callback copy lives until the published service is dropped.
  let record = unsafe { &*published.service.as_ref().unwrap().0 };
  assert_eq!(record.wPort, endpoint.port());
  let expected = format!("{name}._plvs-remote._tcp.local");
  // SAFETY: the returned instance name is a terminated UTF-16 string.
  let actual = unsafe {
    windows_core::PCWSTR(record.pszInstanceName)
      .to_string()
      .unwrap()
  };
  assert_eq!(actual.trim_end_matches('.'), expected);
  assert!(!record.pszHostName.is_null());
  // SAFETY: the host name belongs to the same live DNS-SD instance.
  let target = unsafe {
    windows_core::PCWSTR(record.pszHostName)
      .to_string()
      .unwrap()
  };
  assert!(target.trim_end_matches('.').ends_with(".local"));
  assert_ne!(target.trim_end_matches('.'), format!("{name}.local"));
}
