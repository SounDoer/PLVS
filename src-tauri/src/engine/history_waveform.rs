//! Lossless packing for the private Live archive. The packet index stays
//! in memory with the lease. A fixed stride in bits keeps short reads local.
use std::{io, ops::Range};

/// The first 16 channels can omit all-positive-zero pairs. Any further
/// channels still participate in prefix and trailing-zero compression.
#[derive(Clone, Copy)]
pub(super) struct Encoding {
  active: u16,
  prefix: u8,
  high: u8,
  low: u8,
}

impl Encoding {
  pub(super) fn plan(pairs: &[f32], channels: usize) -> Option<Self> {
    let stride = 2 * channels;
    if stride == 0 || pairs.is_empty() || !pairs.len().is_multiple_of(stride) {
      return None;
    }
    let mut active = 0u16;
    for block in pairs.chunks_exact(stride) {
      for (i, pair) in block.as_chunks::<2>().0.iter().take(16).enumerate() {
        // Preserve negative zero, denormals and isolated peaks.
        if pair[0].to_bits() | pair[1].to_bits() != 0 {
          active |= 1 << i;
        }
      }
    }
    let mut format = Self {
      active,
      prefix: 0,
      high: 0,
      low: 0,
    };
    let (mut any, mut all) = (0u32, u32::MAX);
    for word in format.words(pairs, channels) {
      any |= word;
      all &= word;
    }
    // Store the sign separately. Only the common leading magnitude bits
    // and trailing zeros can be left out of the remaining 31 bits.
    format.high = ((any ^ all) << 1).leading_zeros().min(8) as u8;
    format.low = (any.trailing_zeros() as u8).min(31 - format.high);
    if format.high != 0 {
      format.prefix = ((any << 1) >> (32 - format.high)) as u8;
    }
    let blocks = pairs.len() / stride;
    (format.stored_len(channels, blocks) < size_of_val(pairs)).then_some(format)
  }

  fn includes(self, channel: usize) -> bool {
    channel >= 16 || self.active & (1 << channel) != 0
  }

  fn words(self, pairs: &[f32], channels: usize) -> impl Iterator<Item = u32> + '_ {
    pairs.chunks_exact(2 * channels).flat_map(move |block| {
      block
        .as_chunks::<2>()
        .0
        .iter()
        .enumerate()
        .filter(move |(channel, _)| self.includes(*channel))
        .flat_map(|(_, pair)| [pair[0].to_bits(), pair[1].to_bits()])
    })
  }

  fn width(self) -> usize {
    32 - usize::from(self.high + self.low)
  }

  fn stride(self, channels: usize) -> usize {
    (self.active.count_ones() as usize + channels.saturating_sub(16)) * 2 * self.width()
  }

  pub(super) fn stored_len(self, channels: usize, blocks: usize) -> usize {
    (blocks * self.stride(channels)).div_ceil(8) + 4
  }

  pub(super) fn write(self, pairs: &[f32], channels: usize, out: &mut Vec<u8>) {
    let start = out.len();
    let width = self.width();
    let mask = (1u64 << (width - 1)) - 1;
    let (mut bits, mut pending) = (0u64, 0);
    for word in self.words(pairs, channels) {
      let magnitude = (u64::from(word) >> self.low) & mask;
      bits |= ((magnitude << 1) | u64::from(word >> 31)) << pending;
      pending += width;
      while pending >= 8 {
        out.push(bits as u8);
        pending -= 8;
        bits >>= 8;
      }
    }
    if pending > 0 {
      out.push(bits as u8);
    }
    out.extend(crc32fast::hash(&out[start..]).to_le_bytes());
    debug_assert_eq!(
      out.len() - start,
      self.stored_len(channels, pairs.len() / (2 * channels))
    );
  }

  // Full reads include the checksum. Short edge reads access just the
  // intersecting bytes, including a possible partial byte at either edge.
  pub(super) fn range(self, channels: usize, blocks: usize, span: Range<usize>) -> Range<usize> {
    if span == (0..blocks) {
      return 0..self.stored_len(channels, blocks);
    }
    let stride = self.stride(channels);
    span.start * stride / 8..(span.end * stride).div_ceil(8)
  }

  pub(super) fn decode(
    self,
    channels: usize,
    blocks: usize,
    span: Range<usize>,
    bytes: &[u8],
    mut emit: impl FnMut(u32),
  ) -> io::Result<()> {
    let invalid = io::ErrorKind::InvalidData;
    if span.start > span.end
      || span.end > blocks
      || bytes.len() != self.range(channels, blocks, span.clone()).len()
    {
      return Err(invalid.into());
    }
    if span == (0..blocks) {
      let (body, crc) = bytes.split_last_chunk::<4>().ok_or(invalid)?;
      if crc32fast::hash(body) != u32::from_le_bytes(*crc) {
        return Err(invalid.into());
      }
    }
    let width = self.width();
    let mask = (1u64 << width) - 1;
    let top = u32::from(self.prefix) << (31 - self.high);
    let mut source = bytes.iter();
    let mut bits = 0u64;
    let mut available = 0;
    let skip = span.start * self.stride(channels) % 8;
    if skip > 0 {
      bits = u64::from(*source.next().ok_or(invalid)?) >> skip;
      available = 8 - skip;
    }
    for _ in span {
      for ch in 0..channels {
        if !self.includes(ch) {
          emit(0);
          emit(0);
          continue;
        }
        for _ in 0..2 {
          while available < width {
            bits |= u64::from(*source.next().ok_or(invalid)?) << available;
            available += 8;
          }
          let word = (bits & mask) as u32;
          emit(top | ((word >> 1) << self.low) | (word << 31));
          bits >>= width;
          available -= width;
        }
      }
    }
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn every_seek_matches_float_bits_even_between_bytes_and_beyond_the_mask() {
    for channels in [1, 2, 6, 8, 12, 16, 17, 32] {
      let mut pairs = vec![0.; channels * 2 * 15];
      for (i, block) in pairs.chunks_exact_mut(channels * 2).enumerate() {
        block[0] = -0.25;
        block[1] = f32::from_bits(0x3f00_0001 + i as u32);
      }
      if channels > 1 {
        pairs[channels * 2 - 1] = f32::from_bits(1);
        pairs[channels * 4 - 2] = -0.;
        pairs[channels * 6 - 1] = f32::from_bits(0x7fc0_1234);
        pairs[channels * 8 - 2] = f32::NEG_INFINITY;
      }
      let Some(format) = Encoding::plan(&pairs, channels) else {
        // Both stereo channels use the full 32 bits in this fixture.
        assert_eq!(channels, 2);
        continue;
      };
      let mut bytes = Vec::new();
      format.write(&pairs, channels, &mut bytes);
      assert!(bytes.len() < size_of_val(pairs.as_slice()));
      for i in 0..15 {
        for end in i + 1..=15 {
          let range = format.range(channels, 15, i..end);
          let mut actual = vec![];
          format
            .decode(channels, 15, i..end, &bytes[range], |v| actual.push(v))
            .unwrap();
          let expected = pairs[i * 2 * channels..end * 2 * channels]
            .iter()
            .map(|v| v.to_bits());
          assert!(actual.into_iter().eq(expected));
        }
      }
    }
  }

  #[test]
  fn zero_signs_silence_and_damaged_packets() {
    assert!(Encoding::plan(&[1., 2., 3.], 2).is_none());
    assert!(Encoding::plan(&[1., 2.], 0).is_none());
    for value in [0., -0., 0.5, -1., f32::from_bits(1)] {
      let pairs = [value; 128];
      let format = Encoding::plan(&pairs, 2).unwrap();
      let mut bytes = vec![];
      format.write(&pairs, 2, &mut bytes);
      if value.to_bits() == 0 {
        assert_eq!(bytes.len(), 4);
      }
      let mut result = vec![];
      format
        .decode(2, 32, 0..32, &bytes, |v| result.push(v))
        .unwrap();
      assert_eq!(result, [value.to_bits(); 128]);
      assert!(format
        .decode(2, 32, 0..32, &bytes[1..], |_| panic!())
        .is_err());
      bytes[0] ^= 1;
      assert!(format.decode(2, 32, 0..32, &bytes, |_| panic!()).is_err());
    }
  }
}
