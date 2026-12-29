//! Pick one physical LAN address, even when a VPN owns the default route.
use std::{net::Ipv4Addr, ptr};
use windows_sys::Win32::{
  NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
  Networking::WinSock::{IpDadStatePreferred, AF_INET},
};

struct Addresses(*mut MIB_UNICASTIPADDRESS_TABLE);
impl Drop for Addresses {
  fn drop(&mut self) {
    // SAFETY: this owns one successful GetUnicastIpAddressTable allocation.
    unsafe { FreeMibTable(self.0.cast()) };
  }
}

fn eligible(ip: Ipv4Addr, adapter: &MIB_IF_ROW2) -> bool {
  // HardwareInterface is the first bit of InterfaceAndOperStatusFlags.
  ip.is_private()
    && adapter.OperStatus == IfOperStatusUp
    && adapter.InterfaceAndOperStatusFlags._bitfield & 1 != 0
    && matches!(adapter.Type, IF_TYPE_ETHERNET_CSMACD | IF_TYPE_IEEE80211)
}

pub(super) fn select(routed: Option<Ipv4Addr>) -> Option<(Ipv4Addr, u32)> {
  let mut raw = ptr::null_mut();
  // SAFETY: raw receives an OS allocation on success, owned below.
  if unsafe { GetUnicastIpAddressTable(AF_INET, &mut raw) } != 0 || raw.is_null() {
    return None;
  }
  let table = Addresses(raw);
  // SAFETY: the table contains NumEntries aligned rows in the same allocation.
  // Use a raw pointer to the flexible array rather than indexing a [Row; 1].
  let rows = unsafe {
    std::slice::from_raw_parts(
      ptr::addr_of!((*table.0).Table).cast::<MIB_UNICASTIPADDRESS_ROW>(),
      (*table.0).NumEntries as usize,
    )
  };
  rows
    .iter()
    .filter_map(|row| {
      if row.SkipAsSource || row.DadState != IpDadStatePreferred {
        return None;
      }
      // SAFETY: the query requested only AF_INET addresses, in network byte order.
      let ip = Ipv4Addr::from(unsafe { row.Address.Ipv4.sin_addr.S_un.S_addr }.to_ne_bytes());
      let mut adapter = MIB_IF_ROW2 {
        InterfaceIndex: row.InterfaceIndex,
        ..Default::default()
      };
      // SAFETY: both rows are writable and initialized with the queried interface.
      if unsafe { GetIfEntry2(&mut adapter) } != 0 || !eligible(ip, &adapter) {
        return None;
      }
      let mut link = MIB_IPINTERFACE_ROW {
        Family: AF_INET,
        InterfaceIndex: row.InterfaceIndex,
        ..Default::default()
      };
      // SAFETY: the address family and index identify this interface.
      if unsafe { GetIpInterfaceEntry(&mut link) } != 0 {
        return None;
      }
      Some((Some(ip) != routed, link.Metric, row.InterfaceIndex, ip))
    })
    .min()
    .map(|(_, _, index, ip)| (ip, index))
}

#[test]
fn ignores_virtual_disconnected_and_non_lan_addresses() {
  let mut adapter = MIB_IF_ROW2 {
    OperStatus: IfOperStatusUp,
    Type: IF_TYPE_ETHERNET_CSMACD,
    ..Default::default()
  };
  let ip = Ipv4Addr::new(192, 168, 0, 2);
  assert!(!eligible(ip, &adapter));
  adapter.InterfaceAndOperStatusFlags._bitfield = 1;
  assert!(eligible(ip, &adapter));
  adapter.Type = IF_TYPE_IEEE80211;
  assert!(eligible(ip, &adapter));
  assert!(!eligible(Ipv4Addr::LOCALHOST, &adapter));
  assert!(!eligible(Ipv4Addr::new(192, 0, 2, 1), &adapter));
  adapter.Type = IF_TYPE_TUNNEL;
  assert!(!eligible(ip, &adapter));
  adapter.Type = IF_TYPE_ETHERNET_CSMACD;
  adapter.OperStatus = 2;
  assert!(!eligible(ip, &adapter));
}
