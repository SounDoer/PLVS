//! The part of WebSocket (RFC 6455) a Web Display server needs: the opening handshake, server
//! frames (unmasked, never fragmented), and reading the page's control frames to notice a close.
//!
//! Written here rather than taken from a WebSocket crate: the server only pushes messages and
//! answers pings, which is a small, fixed subset, and every new shipped crate carries a license
//! review (`docs/dependency-license-review.md`). SHA-1 is used only to derive the handshake's
//! accept value, as the RFC requires; it protects nothing.

use std::io::{self, Read};

const ACCEPT_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/// The largest frame the page may send. The page sends only control frames and short JSON.
pub const MAX_CLIENT_PAYLOAD: u64 = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Opcode {
  Text = 0x1,
  Binary = 0x2,
  Close = 0x8,
  Ping = 0x9,
  Pong = 0xA,
}

impl Opcode {
  fn from_bits(bits: u8) -> Option<Self> {
    match bits {
      0x1 => Some(Self::Text),
      0x2 => Some(Self::Binary),
      0x8 => Some(Self::Close),
      0x9 => Some(Self::Ping),
      0xA => Some(Self::Pong),
      _ => None,
    }
  }
}

/// `Sec-WebSocket-Accept` for a client's `Sec-WebSocket-Key`.
pub fn accept_key(client_key: &str) -> String {
  use base64::Engine;
  let digest = sha1(format!("{}{ACCEPT_GUID}", client_key.trim()).as_bytes());
  base64::engine::general_purpose::STANDARD.encode(digest)
}

/// The response that completes the handshake.
pub fn handshake_response(client_key: &str, invited: bool) -> String {
  let protocol = if invited {
    "Sec-WebSocket-Protocol: plvs-view\r\n"
  } else {
    ""
  };
  format!(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n{protocol}\r\n",
    accept_key(client_key)
  )
}

/// The header of one unmasked, final server frame carrying `len` payload bytes. Sending the
/// header and payload as two writes avoids copying a frame message into a new buffer.
pub fn frame_header(opcode: Opcode, len: usize) -> Vec<u8> {
  let first = 0x80 | opcode as u8;
  match len {
    0..=125 => vec![first, len as u8],
    126..=0xFFFF => {
      let mut header = vec![first, 126];
      header.extend_from_slice(&(len as u16).to_be_bytes());
      header
    }
    _ => {
      let mut header = vec![first, 127];
      header.extend_from_slice(&(len as u64).to_be_bytes());
      header
    }
  }
}

/// One frame from the page, unmasked.
#[derive(Debug, PartialEq, Eq)]
pub struct ClientFrame {
  pub opcode: Opcode,
  pub payload: Vec<u8>,
}

/// Reads one frame. Client frames must be masked (RFC 6455 §5.1); an unmasked, oversized,
/// fragmented-control or unknown frame is a protocol error and the connection should close.
pub fn read_client_frame(reader: &mut impl Read) -> io::Result<ClientFrame> {
  let mut head = [0u8; 2];
  reader.read_exact(&mut head)?;
  let fin = head[0] & 0x80 != 0;
  let opcode = Opcode::from_bits(head[0] & 0x0F)
    .ok_or_else(|| protocol_error("unknown or continuation opcode"))?;
  if head[1] & 0x80 == 0 {
    return Err(protocol_error("client frame is not masked"));
  }
  if !fin {
    return Err(protocol_error("fragmented client message"));
  }
  let len = match head[1] & 0x7F {
    126 => {
      let mut bytes = [0u8; 2];
      reader.read_exact(&mut bytes)?;
      u64::from(u16::from_be_bytes(bytes))
    }
    127 => {
      let mut bytes = [0u8; 8];
      reader.read_exact(&mut bytes)?;
      u64::from_be_bytes(bytes)
    }
    short => u64::from(short),
  };
  if len > MAX_CLIENT_PAYLOAD {
    return Err(protocol_error("client frame is too large"));
  }
  let mut mask = [0u8; 4];
  reader.read_exact(&mut mask)?;
  let mut payload = vec![0u8; len as usize];
  reader.read_exact(&mut payload)?;
  for (index, byte) in payload.iter_mut().enumerate() {
    *byte ^= mask[index % 4];
  }
  Ok(ClientFrame { opcode, payload })
}

fn protocol_error(message: &str) -> io::Error {
  io::Error::new(io::ErrorKind::InvalidData, message)
}

/// SHA-1 (FIPS 180-4), for the handshake only.
fn sha1(input: &[u8]) -> [u8; 20] {
  let mut h: [u32; 5] = [
    0x6745_2301,
    0xEFCD_AB89,
    0x98BA_DCFE,
    0x1032_5476,
    0xC3D2_E1F0,
  ];
  let mut message = input.to_vec();
  let bit_len = (input.len() as u64).wrapping_mul(8);
  message.push(0x80);
  while message.len() % 64 != 56 {
    message.push(0);
  }
  message.extend_from_slice(&bit_len.to_be_bytes());

  for block in message.as_chunks::<64>().0 {
    let mut w = [0u32; 80];
    for (index, word) in block.as_chunks::<4>().0.iter().enumerate() {
      w[index] = u32::from_be_bytes(*word);
    }
    for index in 16..80 {
      w[index] = (w[index - 3] ^ w[index - 8] ^ w[index - 14] ^ w[index - 16]).rotate_left(1);
    }
    let [mut a, mut b, mut c, mut d, mut e] = h;
    for (index, word) in w.iter().enumerate() {
      let (f, k) = match index {
        0..=19 => ((b & c) | (!b & d), 0x5A82_7999),
        20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
        40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
        _ => (b ^ c ^ d, 0xCA62_C1D6),
      };
      let temp = a
        .rotate_left(5)
        .wrapping_add(f)
        .wrapping_add(e)
        .wrapping_add(k)
        .wrapping_add(*word);
      e = d;
      d = c;
      c = b.rotate_left(30);
      b = a;
      a = temp;
    }
    for (state, value) in h.iter_mut().zip([a, b, c, d, e]) {
      *state = state.wrapping_add(value);
    }
  }

  let mut digest = [0u8; 20];
  for (chunk, word) in digest.as_chunks_mut::<4>().0.iter_mut().zip(h) {
    chunk.copy_from_slice(&word.to_be_bytes());
  }
  digest
}

#[cfg(test)]
mod tests {
  use super::*;

  fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
  }

  #[test]
  fn sha1_matches_the_fips_examples() {
    assert_eq!(hex(&sha1(b"")), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
    assert_eq!(
      hex(&sha1(b"abc")),
      "a9993e364706816aba3e25717850c26c9cd0d89d"
    );
    assert_eq!(
      hex(&sha1(
        b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
      )),
      "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
    );
    assert_eq!(
      hex(&sha1(&vec![b'a'; 1_000_000])),
      "34aa973cd4c4daa4f61eeb2bdbad27316534016f"
    );
  }

  #[test]
  fn accept_key_matches_rfc_6455() {
    assert_eq!(
      accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
      "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
    );
  }

  #[test]
  fn frame_headers_use_the_shortest_length_form() {
    assert_eq!(frame_header(Opcode::Text, 5), vec![0x81, 5]);
    assert_eq!(frame_header(Opcode::Binary, 125), vec![0x82, 125]);
    assert_eq!(frame_header(Opcode::Binary, 126), vec![0x82, 126, 0, 126]);
    assert_eq!(
      frame_header(Opcode::Binary, 65_536),
      vec![0x82, 127, 0, 0, 0, 0, 0, 1, 0, 0]
    );
    assert_eq!(frame_header(Opcode::Ping, 0), vec![0x89, 0]);
  }

  fn masked(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mask = [0x37, 0xFA, 0x21, 0x3D];
    let mut frame = vec![0x80 | opcode];
    if payload.len() < 126 {
      frame.push(0x80 | payload.len() as u8);
    } else {
      frame.push(0x80 | 126);
      frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    }
    frame.extend_from_slice(&mask);
    frame.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
    frame
  }

  #[test]
  fn reads_the_rfc_masked_hello() {
    // RFC 6455 §5.7: a single-frame masked text message containing "Hello".
    let bytes = [
      0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58,
    ];
    let frame = read_client_frame(&mut &bytes[..]).unwrap();
    assert_eq!(frame.opcode, Opcode::Text);
    assert_eq!(frame.payload, b"Hello");
  }

  #[test]
  fn reads_control_and_extended_length_frames() {
    let close = masked(0x8, &[0x03, 0xE8]);
    assert_eq!(
      read_client_frame(&mut &close[..]).unwrap(),
      ClientFrame {
        opcode: Opcode::Close,
        payload: vec![0x03, 0xE8]
      }
    );
    let long = vec![7u8; 300];
    let frame = masked(0x1, &long);
    assert_eq!(read_client_frame(&mut &frame[..]).unwrap().payload, long);
  }

  #[test]
  fn rejects_what_a_browser_never_sends() {
    let unmasked = [0x81, 0x01, b'a'];
    assert!(read_client_frame(&mut &unmasked[..]).is_err());
    let mut fragment = masked(0x1, b"a");
    fragment[0] &= 0x7F;
    assert!(read_client_frame(&mut &fragment[..]).is_err());
    let continuation = masked(0x0, b"a");
    assert!(read_client_frame(&mut &continuation[..]).is_err());
    let oversized = [0x82, 0x80 | 127, 0, 0, 0, 0, 0, 2, 0, 0];
    assert!(read_client_frame(&mut &oversized[..]).is_err());
  }
}
