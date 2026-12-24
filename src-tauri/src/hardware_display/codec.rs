//! Serial framing for the Hardware Display: `0x00 ‖ COBS(message ‖ CRC-32 LE) ‖ 0x00`.
//!
//! Mirrors the firmware's `link_codec.h` and the simulator's `plvs_link.py` in PLVS-Hardware; the
//! tests pin the same reference vectors so the three cannot drift apart.

/// Largest decoded frame, message plus its 4-byte CRC (protocol draft, section 1).
pub const MAX_FRAME: usize = 4096;

/// COBS-encodes `input`. The output contains no zero byte and no delimiter.
pub fn cobs_encode(input: &[u8]) -> Vec<u8> {
  let mut out = Vec::with_capacity(input.len() + input.len() / 254 + 2);
  out.push(0);
  let mut code_index = 0;
  let mut code: u8 = 1;
  for &byte in input {
    if byte == 0 {
      out[code_index] = code;
      code = 1;
      code_index = out.len();
      out.push(0);
    } else {
      out.push(byte);
      code += 1;
      if code == 0xFF {
        out[code_index] = code;
        code = 1;
        code_index = out.len();
        out.push(0);
      }
    }
  }
  out[code_index] = code;
  out
}

/// Decodes one COBS frame without its delimiter; `None` if it is malformed.
pub fn cobs_decode(input: &[u8]) -> Option<Vec<u8>> {
  let mut out = Vec::with_capacity(input.len());
  let mut i = 0;
  while i < input.len() {
    let code = input[i] as usize;
    i += 1;
    if code == 0 || i + code - 1 > input.len() {
      return None;
    }
    let block = &input[i..i + code - 1];
    if block.contains(&0) {
      return None;
    }
    out.extend_from_slice(block);
    i += code - 1;
    if code != 0xFF && i < input.len() {
      out.push(0);
    }
  }
  Some(out)
}

/// One wire frame for `message`, with a leading delimiter so stray bytes before it stay separate.
pub fn frame(message: &[u8]) -> Vec<u8> {
  let mut body = Vec::with_capacity(message.len() + 4);
  body.extend_from_slice(message);
  body.extend_from_slice(&crc32fast::hash(message).to_le_bytes());
  let mut out = cobs_encode(&body);
  out.insert(0, 0);
  out.push(0);
  out
}

/// Logs a damaged frame that is mostly text. The display's boot log and, after a crash, its panic
/// report (reason and backtrace) arrive on the same USB serial port as frames; this is the only
/// place they can be read while PLVS holds the port.
fn log_text(bytes: &[u8]) {
  let printable = bytes
    .iter()
    .filter(|b| b.is_ascii_graphic() || b.is_ascii_whitespace())
    .count();
  if bytes.len() < 16 || printable * 10 < bytes.len() * 9 {
    return;
  }
  let text = String::from_utf8_lossy(&bytes[..bytes.len().min(4000)]);
  log::info!(
    "Hardware Display: text from the display:\n{}",
    text.trim_end()
  );
}

/// Splits a byte stream into verified messages, counting damaged frames.
#[derive(Default)]
pub struct FrameReader {
  buffer: Vec<u8>,
  overflow: bool,
  pub ok: u64,
  pub bad: u64,
}

impl FrameReader {
  /// Feeds received bytes and returns the messages (CRC removed) completed by them.
  pub fn feed(&mut self, data: &[u8]) -> Vec<Vec<u8>> {
    let mut messages = Vec::new();
    for &byte in data {
      if byte != 0 {
        if self.buffer.len() < MAX_FRAME + MAX_FRAME / 254 + 2 {
          self.buffer.push(byte);
        } else {
          self.overflow = true;
        }
        continue;
      }
      // Delimiter. Empty frames come from leading delimiters.
      if self.overflow {
        self.bad += 1;
      } else if !self.buffer.is_empty() {
        match self.verify() {
          Some(message) => {
            self.ok += 1;
            messages.push(message);
          }
          None => {
            self.bad += 1;
            log_text(&self.buffer);
          }
        }
      }
      self.buffer.clear();
      self.overflow = false;
    }
    messages
  }

  fn verify(&self) -> Option<Vec<u8>> {
    let decoded = cobs_decode(&self.buffer)?;
    if decoded.len() < 5 || decoded.len() > MAX_FRAME {
      return None;
    }
    let (message, crc) = decoded.split_at(decoded.len() - 4);
    let expected = u32::from_le_bytes(crc.try_into().ok()?);
    (crc32fast::hash(message) == expected).then(|| message.to_vec())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
  }

  // Reference vectors from PLVS-Hardware's tools/plvs_link.py, which the firmware's
  // link_codec.h matches byte for byte (tools/test_link_codec.py).
  #[test]
  fn matches_the_firmware_and_simulator_reference_vectors() {
    assert_eq!(
      hex(&frame(&[0x11, 0x00, 0x22, 0x33])),
      "000211072233d0c883d100"
    );
    let long: Vec<u8> = (1..=254).collect();
    let encoded = frame(&long);
    assert_eq!(encoded.len(), 262);
    assert_eq!(
      hex(&encoded[..20]),
      "00ff0102030405060708090a0b0c0d0e0f101112"
    );
    assert_eq!(hex(&cobs_encode(&[0, 0, 0])), "01010101");
    assert_eq!(crc32fast::hash(b"123456789"), 0xCBF4_3926);
  }

  #[test]
  fn round_trips_edge_cases() {
    let mut cases: Vec<Vec<u8>> = vec![vec![], vec![0], vec![0, 0], vec![1; 253], vec![1; 254]];
    cases.push(vec![1; 255]);
    cases.push((0..1000).map(|i| (i % 7) as u8).collect());
    for case in cases {
      let encoded = cobs_encode(&case);
      assert!(
        !encoded.contains(&0),
        "zero in encoding of {} bytes",
        case.len()
      );
      assert_eq!(cobs_decode(&encoded).as_deref(), Some(case.as_slice()));
    }
  }

  #[test]
  fn resynchronises_after_boot_text_and_damage() {
    let mut reader = FrameReader::default();
    let mut stream = b"ESP-ROM boot log".to_vec();
    stream.extend(frame(b"one"));
    stream.extend_from_slice(&[1, 2, 3]);
    stream.extend(frame(b"two"));
    let mut corrupted = frame(b"three");
    corrupted[3] ^= 0x40;
    stream.extend(corrupted);
    stream.extend(frame(&[0u8; 300]));
    let (head, tail) = stream.split_at(9);
    let mut got = reader.feed(head);
    got.extend(reader.feed(tail));
    assert_eq!(got, vec![b"one".to_vec(), b"two".to_vec(), vec![0u8; 300]]);
    assert_eq!(reader.bad, 3);
  }
}
