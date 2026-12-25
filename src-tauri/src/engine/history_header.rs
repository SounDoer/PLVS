//! Only the JSON portion of an archived Live frame is compressed. Each
//! frame remains independently readable, including a partial unsealed tail.
//! Packet offsets into the final waveform sections stay valid on disk.
use super::history_timeline::PAGE_BYTES;
use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};
use std::{borrow::Cow, cell::RefCell, io};

// No JSON envelope starts with a NUL. The surrounding FrameWire length
// counts this marker, the original length and a checksummed zlib stream.
const TAG: &[u8; 4] = b"\0ZH1";

pub(super) fn compact(json: &[u8]) -> Cow<'_, [u8]> {
  if !(128..=PAGE_BYTES).contains(&json.len()) {
    return Cow::Borrowed(json);
  }
  // One dictionary allocation per writer thread. Never share a compression
  // history between rows or perform this work on the capture callback.
  thread_local! {
    static ENCODER: RefCell<Compress> = RefCell::new(Compress::new(Compression::fast(), true));
  }
  ENCODER.with_borrow_mut(|encoder| {
    encoder.reset();
    let mut out = Vec::with_capacity(json.len());
    out.extend(TAG);
    out.extend((json.len() as u32).to_le_bytes());
    if matches!(
      encoder.compress_vec(json, &mut out, FlushCompress::Finish),
      Ok(Status::StreamEnd)
    ) && out.len() < json.len()
    {
      Cow::Owned(out)
    } else {
      Cow::Borrowed(json)
    }
  })
}

pub(super) fn restore(row: &[u8]) -> io::Result<Cow<'_, [u8]>> {
  if row.get(4..8) != Some(TAG.as_slice()) {
    return Ok(Cow::Borrowed(row));
  }
  let invalid = io::ErrorKind::InvalidData;
  let size = |src: &[u8]| -> io::Result<usize> {
    Ok(u32::from_le_bytes(*src.first_chunk().ok_or(invalid)?) as usize)
  };
  let stored = size(row)?;
  let original = size(&row[8..])?;
  if stored >= original || original > PAGE_BYTES {
    return Err(invalid.into());
  }
  let stream = row.get(12..4 + stored).ok_or(invalid)?;
  let tail = row.get((4 + stored).next_multiple_of(8)..).ok_or(invalid)?;
  let header = (4 + original).next_multiple_of(8);
  let mut bytes = Vec::with_capacity(header + tail.len());
  bytes.extend_from_slice(&row[8..12]);
  bytes.resize(header, 0);
  let mut decoder = Decompress::new(true);
  let status = decoder
    .decompress(stream, &mut bytes[4..4 + original], FlushDecompress::Finish)
    .map_err(|_| invalid)?;
  if status != Status::StreamEnd
    || decoder.total_out() != original as u64
    || decoder.total_in() != stream.len() as u64
  {
    return Err(invalid.into());
  }
  bytes.extend_from_slice(tail);
  Ok(Cow::Owned(bytes))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::ipc::wire::{FrameWire, WireSection};

  #[test]
  fn restore_the_entire_wire_and_reject_damaged_headers() {
    let mut wire = FrameWire::new();
    wire.push(WireSection::U8(&[1, 2, 3]));
    wire.push(WireSection::F32(&[-1., 0.25]));
    for n in 0..8 {
      let json = format!(r#"{{"labels":"{}"}}"#, "channel".repeat(100 + n));
      let original = wire.encode(&json);
      let packed = wire.encode_with_header(&compact(json.as_bytes()));
      assert!(packed.len() < original.len());
      assert_eq!(restore(&packed).unwrap().as_ref(), original);
      for offset in [0, 8, 16] {
        let mut bad = packed.clone();
        bad[offset] ^= 0xff;
        assert!(restore(&bad).is_err());
      }
      assert!(restore(&packed[..12]).is_err());
    }
    let short = wire.encode("{}");
    assert_eq!(restore(&short).unwrap().as_ref(), short);
  }
}
