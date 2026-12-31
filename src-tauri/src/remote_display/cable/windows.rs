//! Apple Mobile Device Support and Apple Devices both serve USBMux on loopback.
//! Check the server side of this exact connection before trusting its USB inventory.
use std::{io, net::Ipv4Addr, ptr::null};
use tokio::net::TcpStream;
use windows_sys::{
  core::w,
  Win32::{
    Foundation::{
      CloseHandle, ERROR_INSUFFICIENT_BUFFER, ERROR_SERVICE_DOES_NOT_EXIST, ERROR_SUCCESS,
    },
    NetworkManagement::IpHelper::{GetTcpTable2, MIB_TCPROW2, MIB_TCPTABLE2, MIB_TCP_STATE_ESTAB},
    Storage::Packaging::Appx::GetPackageFamilyName,
    System::{
      Services::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatusEx, SC_MANAGER_CONNECT,
        SC_STATUS_PROCESS_INFO, SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS_PROCESS,
      },
      Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    },
  },
};

pub(in crate::remote_display) const PORT: u16 = 27015;
pub(in crate::remote_display) const APPLE_DEVICES: &str = "AppleInc.AppleDevices_nzyj5cx40ttqa";
pub(in crate::remote_display) const ITUNES: &str = "AppleInc.iTunes_nzyj5cx40ttqa";

pub(super) async fn connect() -> io::Result<TcpStream> {
  let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, PORT)).await?;
  let client = stream.local_addr()?.port();
  let trusted = tokio::task::spawn_blocking(move || {
    server_pid(PORT, client).is_some_and(|pid| service_owner(pid) || packaged_owner(pid))
  })
  .await?;
  if !trusted {
    return Err(io::Error::from(io::ErrorKind::PermissionDenied));
  }
  stream.set_nodelay(true)?;
  Ok(stream)
}

fn server_pid(server: u16, client: u16) -> Option<u32> {
  let localhost = u32::from_ne_bytes(Ipv4Addr::LOCALHOST.octets());
  // The IPv4 table and rows consist of 32-bit fields. Retry if the table grew.
  let mut buffer = vec![0u32; 1024];
  for _ in 0..3 {
    let mut size = u32::try_from(size_of_val(buffer.as_slice())).ok()?;
    let table = buffer.as_mut_ptr().cast::<MIB_TCPTABLE2>();
    // SAFETY: buffer is aligned for MIB_TCPTABLE2 and size is its byte capacity.
    match unsafe { GetTcpTable2(table, &mut size, 0) } {
      ERROR_INSUFFICIENT_BUFFER => {
        buffer.resize((size as usize).div_ceil(size_of::<u32>()), 0);
      }
      ERROR_SUCCESS => {
        let count = buffer[0] as usize;
        let offset = std::mem::offset_of!(MIB_TCPTABLE2, table);
        if offset + count * size_of::<MIB_TCPROW2>() > size_of_val(buffer.as_slice()) {
          return None;
        }
        // SAFETY: the flexible array fits the initialized, aligned buffer checked above.
        let rows = unsafe {
          std::slice::from_raw_parts(
            buffer.as_ptr().byte_add(offset).cast::<MIB_TCPROW2>(),
            count,
          )
        };
        return rows.iter().find_map(|row| {
          (row.dwState == MIB_TCP_STATE_ESTAB as u32
            && row.dwLocalAddr == localhost
            && row.dwRemoteAddr == localhost
            && row.dwLocalPort as u16 == server.to_be()
            && row.dwRemotePort as u16 == client.to_be()
            && row.dwOwningPid != 0)
            .then_some(row.dwOwningPid)
        });
      }
      _ => return None,
    }
  }
  None
}

fn service_owner(pid: u32) -> bool {
  matches!(service_status(), Ok(Some(status)) if status.dwCurrentState == SERVICE_RUNNING && status.dwProcessId == pid)
}

// Only an explicit "does not exist" is evidence for offering setup.
pub(in crate::remote_display) fn service_status() -> io::Result<Option<SERVICE_STATUS_PROCESS>> {
  // SAFETY: request status only. Each successfully opened handle is closed here.
  unsafe {
    let scm = OpenSCManagerW(null(), null(), SC_MANAGER_CONNECT);
    if scm.is_null() {
      return Err(io::Error::last_os_error());
    }
    let service = OpenServiceW(scm, w!("Apple Mobile Device Service"), SERVICE_QUERY_STATUS);
    if service.is_null() {
      let error = io::Error::last_os_error();
      CloseServiceHandle(scm);
      return if error.raw_os_error() == Some(ERROR_SERVICE_DOES_NOT_EXIST as i32) {
        Ok(None)
      } else {
        Err(error)
      };
    }
    CloseServiceHandle(scm);
    let mut status = SERVICE_STATUS_PROCESS::default();
    let mut needed = 0;
    let ok = QueryServiceStatusEx(
      service,
      SC_STATUS_PROCESS_INFO,
      (&raw mut status).cast(),
      size_of_val(&status) as u32,
      &mut needed,
    );
    let result = if ok != 0 {
      Ok(Some(status))
    } else {
      Err(io::Error::last_os_error())
    };
    CloseServiceHandle(service);
    result
  }
}

fn packaged_owner(pid: u32) -> bool {
  // SAFETY: the family buffer length is in UTF-16 units including the terminator.
  unsafe {
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if process.is_null() {
      return false;
    }
    let mut family = [0u16; 128];
    let mut len = family.len() as u32;
    let result = GetPackageFamilyName(process, &mut len, family.as_mut_ptr());
    CloseHandle(process);
    result == ERROR_SUCCESS
      && matches!(
        String::from_utf16_lossy(&family[..len as usize - 1]).as_str(),
        APPLE_DEVICES | ITUNES
      )
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[tokio::test]
  async fn unrelated_loopback_server_cannot_claim_an_attached_ipad() {
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
      .await
      .unwrap();
    let addr = listener.local_addr().unwrap();
    let client = TcpStream::connect(addr).await.unwrap();
    let (_server, peer) = listener.accept().await.unwrap();
    let pid = server_pid(addr.port(), client.local_addr().unwrap().port()).unwrap();
    assert_eq!(pid, std::process::id());
    assert_eq!(peer.port(), client.local_addr().unwrap().port());
    assert!(!service_owner(pid) && !packaged_owner(pid));
  }
}
