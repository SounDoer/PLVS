//! Lossless, row-local coding of the existing centi-dB samples. A raw row
//! begins with the plane flag (0 or 1). Bit 1 adds a little-endian payload
//! length, groups of signed differences, and a CRC over the flag and data.
use std::io;

const GROUP: usize = 16;
const DELTA: u8 = 2;

pub(super) fn encode(samples: &[i16], secondary: bool) -> Vec<u8> {
  let flag = u8::from(secondary);
  let raw_len = 1 + 2 * samples.len();
  let mut row = Vec::with_capacity(raw_len);
  if samples.len() >= GROUP && raw_len <= u16::MAX as usize {
    row.extend([flag | DELTA, 0, 0]);
    let mut previous = 0i16;
    for group in samples.chunks(GROUP) {
      // Zigzag maps 0, -1, +1, ... to 0, 1, 2, ... . Wrapping keeps
      // transitions to and from the missing-value sentinel reversible.
      let mut codes = [0u16; GROUP];
      let mut union = 0u16;
      for (slot, &value) in codes.iter_mut().zip(group) {
        let delta = value.wrapping_sub(previous);
        previous = value;
        *slot = ((delta << 1) ^ (delta >> 15)) as u16;
        union |= *slot;
      }
      let width = u16::BITS - union.leading_zeros();
      row.push(width as u8);
      let (mut bits, mut available) = (0u32, 0);
      for &code in &codes[..group.len()] {
        bits |= u32::from(code) << available;
        available += width;
        while available >= 8 {
          row.push(bits as u8);
          bits >>= 8;
          available -= 8;
        }
      }
      if available != 0 {
        row.push(bits as u8);
      }
      if row.len() + 4 >= raw_len {
        break;
      }
    }
    if row.len() + 4 < raw_len {
      let length = (row.len() - 3) as u16;
      row[1..3].copy_from_slice(&length.to_le_bytes());
      row.extend(crc32fast::hash(&row).to_le_bytes());
      return row;
    }
    row.clear();
  }
  row.push(flag);
  for x in samples {
    row.extend(x.to_le_bytes());
  }
  row
}

// Each code spans at most three bytes. Read a word at its known bit
// position. The verified checksum supplies four bytes of lookahead at
// the very end, never part of the value or of a valid group length.
fn unpack(payload: &[u8], count: usize) -> Option<Vec<i16>> {
  let mut values = vec![0; count];
  let mut previous = 0i16;
  let mut offset = 0;
  for group in values.chunks_mut(GROUP) {
    let width = usize::from(*payload.get(offset)?);
    if width > 16 {
      return None;
    }
    offset += 1;
    let end = offset + (width * group.len()).div_ceil(8);
    let data = payload.get(offset..end + 4)?;
    let mask = (1u32 << width) - 1;
    for (i, value) in group.iter_mut().enumerate() {
      let bit = i * width;
      let word = u32::from_le_bytes(*data[bit / 8..].first_chunk()?);
      let code = ((word >> (bit % 8)) & mask) as u16;
      let delta = (code >> 1) as i16 ^ -((code & 1) as i16);
      previous = previous.wrapping_add(delta);
      *value = previous;
    }
    offset = end;
  }
  (offset + 4 == payload.len()).then_some(values)
}

// Unrequested rows in a leased block can be skipped without unpacking.
pub(super) fn take(bytes: &mut &[u8], bands: usize, wanted: bool) -> io::Result<Option<Vec<i16>>> {
  let invalid = io::ErrorKind::InvalidData;
  let (&flag @ 0..=3, rest) = bytes.split_first().ok_or(invalid)? else {
    return Err(invalid.into());
  };
  let count = (1 + usize::from(flag & 1)) * bands;
  if flag & DELTA == 0 {
    let (row, tail) = rest.split_at_checked(count * 2).ok_or(invalid)?;
    *bytes = tail;
    return Ok(wanted.then(|| {
      row
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(i16::from_le_bytes)
        .collect()
    }));
  }
  let len = usize::from(u16::from_le_bytes(*rest.first_chunk().ok_or(invalid)?));
  let (row, remaining) = bytes.split_at_checked(3 + len).ok_or(invalid)?;
  let (checksum, tail) = remaining.split_first_chunk::<4>().ok_or(invalid)?;
  if wanted && crc32fast::hash(row) != u32::from_le_bytes(*checksum) {
    return Err(invalid.into());
  }
  *bytes = tail;
  if !wanted {
    return Ok(None);
  }
  Ok(Some(unpack(&rest[2..2 + len + 4], count).ok_or(invalid)?))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn exact_deltas_across_silence_cancellation_and_odd_grids() {
    for width in 0..=16 {
      for n in [911, 912, 913] {
        let mut samples = vec![0i16; n * 2];
        samples[..6].copy_from_slice(&[i16::MIN, 32767, -32767, 0, -1, 1]);
        samples[16..32].fill(((1u32 << width) / 2) as i16);
        samples[n] = -1901;
        samples[2 * n - 1] = -32768;
        let packed = encode(&samples, true);
        assert!(packed.len() < samples.len() * 2);
        let mut bytes = packed.as_slice();
        assert_eq!(take(&mut bytes, n, true).unwrap().unwrap(), samples);
        assert!(bytes.is_empty());
      }
    }
  }

  #[test]
  fn short_last_groups_do_not_consume_checksum_bits() {
    for width in 0..=16 {
      for extra in 1..=16 {
        let mut samples = vec![0i16; 64 + extra];
        samples[64] = ((1_u32 << width) / 2) as i16;
        let packed = encode(&samples, false);
        assert!(packed.len() < samples.len() * 2);
        assert_eq!(
          take(&mut packed.as_slice(), samples.len(), true)
            .unwrap()
            .unwrap(),
          samples
        );
      }
    }
    assert!(unpack(&[17, 0, 0, 0, 0], 1).is_none());
    assert!(unpack(&[16, 0, 0, 0, 0], 1).is_none());
    assert!(unpack(&[0, 1, 0, 0, 0, 0], 1).is_none());
  }

  #[test]
  fn skip_mixed_rows_and_fail_instead_of_returning_a_wrong_peak() {
    let mut packed = encode(&[77; 911], false);
    let wide: Vec<_> = (0..911)
      .map(|i| if i % 2 == 0 { 0 } else { i16::MIN })
      .collect();
    let raw = encode(&wide, false);
    assert_eq!(raw.len(), 1823);
    let mixed = [packed.as_slice(), raw.as_slice(), packed.as_slice()].concat();
    let mut bytes = mixed.as_slice();
    assert!(take(&mut bytes, 911, false).unwrap().is_none());
    assert_eq!(take(&mut bytes, 911, true).unwrap().unwrap(), wide);
    assert_eq!(take(&mut bytes, 911, true).unwrap().unwrap(), vec![77; 911]);
    for i in 0..packed.len() {
      assert!(take(&mut &packed[..i], 911, true).is_err());
    }
    packed[4] ^= 1;
    assert!(take(&mut packed.as_slice(), 911, true).is_err());
  }
}
