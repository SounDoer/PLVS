use crate::agent_control::discovery::is_process_alive;
use crate::coordinator::registry::process_start_identity;
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const MAX_AGE: Duration = Duration::from_secs(14 * 86400);
const MAX_RUNS: usize = 50;
const MAX_BYTES: u64 = 50_000_000;

pub fn session_name(product: &str, session: &str) -> String {
  let pid = std::process::id();
  let start = process_start_identity(pid)
    .map(|id| format!("-start-{id:016x}"))
    .unwrap_or_default();
  format!("{product}-{pid}{start}-{session}")
}

struct Writer {
  pid: u32,
  start: Option<u64>,
}

struct Run {
  writer: Option<Writer>,
  modified: SystemTime,
  bytes: u64,
  files: Vec<PathBuf>,
}

fn digits(text: &str) -> bool {
  !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit())
}

// Tauri archives use YYYY-MM-DD_HH-MM-SS, optionally followed by a collision counter.
fn archive_stamp(stamp: &str) -> bool {
  let Some((date, rest)) = stamp.split_once('_') else {
    return false;
  };
  let clock = match rest.split_once('_') {
    Some((clock, n)) if digits(n) => clock,
    Some(_) => return false,
    None => rest,
  };
  let shape = |value: &str, pattern: &str| {
    value.len() == pattern.len()
      && value.bytes().zip(pattern.bytes()).all(|(b, p)| {
        if p == b'-' {
          b == p
        } else {
          b.is_ascii_digit()
        }
      })
  };
  shape(date, "YYYY-MM-DD") && shape(clock, "HH-MM-SS")
}

fn parse<'a>(name: &'a str, product: &str) -> Option<(&'a str, Option<Writer>)> {
  let stem = name
    .strip_suffix(".log")
    .or_else(|| name.strip_suffix(".log.bak"))?;
  let base = match stem.split_once('_') {
    Some((base, stamp)) if archive_stamp(stamp) => base,
    None if name.ends_with(".log") => stem,
    _ => return None,
  };
  if base == product {
    return Some((base, None));
  }
  let tail = base.strip_prefix(product)?.strip_prefix('-')?;
  let (pid, start) = match tail.split_once("-session-") {
    Some((owner, id)) if id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit()) => {
      match owner.split_once("-start-") {
        Some((pid, start)) if start.len() == 16 && start.bytes().all(|b| b.is_ascii_hexdigit()) => {
          (pid, Some(u64::from_str_radix(start, 16).ok()?))
        }
        Some(_) => return None,
        None => (owner, None),
      }
    }
    Some(_) => return None,
    None => (tail, None),
  };
  let number = pid.parse::<u32>().ok()?;
  (digits(pid) && (1..=i32::MAX as u32).contains(&number))
    .then_some((base, Some(Writer { pid: number, start })))
}

pub fn clean(
  dir: &Path,
  product: &str,
  protected: impl FnOnce() -> io::Result<HashSet<String>>,
) -> io::Result<()> {
  clean_with(dir, product, protected, is_process_alive)
}

fn clean_with(
  dir: &Path,
  product: &str,
  protected: impl FnOnce() -> io::Result<HashSet<String>>,
  alive: impl Fn(u32) -> bool,
) -> io::Result<()> {
  if !fs::symlink_metadata(dir)?.is_dir() {
    return Ok(());
  }
  let lock = File::options()
    .create(true)
    .truncate(false)
    .write(true)
    .open(dir.join(".retention.lock"))?;
  match lock.try_lock() {
    Ok(()) => (),
    Err(fs::TryLockError::WouldBlock) => return Ok(()),
    Err(fs::TryLockError::Error(e)) => return Err(e),
  }
  let mut groups = BTreeMap::new();
  for entry in fs::read_dir(dir)? {
    let entry = entry?;
    let name = entry.file_name();
    let Some((base, writer)) = name.to_str().and_then(|s| parse(s, product)) else {
      continue;
    };
    let meta = entry.metadata()?;
    if !meta.is_file() {
      continue;
    }
    let modified = meta.modified()?;
    let run = groups.entry(base.to_owned()).or_insert_with(|| Run {
      writer,
      modified,
      bytes: 0,
      files: Vec::new(),
    });
    run.modified = run.modified.max(modified);
    run.bytes = run.bytes.saturating_add(meta.len());
    run.files.push(entry.path());
  }
  // Check pending reports after excluding live writers. A writer can crash during the scan.
  groups.retain(|_, run| {
    let Some(writer) = &run.writer else {
      return true;
    };
    // Older names and inaccessible process identities cannot prove PID reuse.
    !alive(writer.pid)
      || writer
        .start
        .is_some_and(|start| process_start_identity(writer.pid).is_some_and(|live| live != start))
  });
  let pinned = protected()?;
  let mut runs: Vec<_> = groups
    .into_iter()
    .filter(|(base, _)| !pinned.contains(base))
    .collect();
  runs.sort_by_key(|(_, run)| run.modified);
  let now = SystemTime::now();
  let mut bytes = 0_u64;
  let mut failure = None;
  for (index, (_, run)) in runs.into_iter().rev().enumerate() {
    bytes = bytes.saturating_add(run.bytes);
    if index < MAX_RUNS
      && bytes <= MAX_BYTES
      && now.duration_since(run.modified).unwrap_or_default() <= MAX_AGE
    {
      continue;
    }
    // The oldest Windows releases wrote a shared file without a PID. Deny
    // concurrent writers while removing that group, including its rotations.
    #[cfg(windows)]
    let _legacy_guard = if run.writer.is_none() {
      use std::os::windows::fs::OpenOptionsExt;
      use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_DELETE;
      let guards = run
        .files
        .iter()
        .map(|path| {
          File::options()
            .read(true)
            .share_mode(FILE_SHARE_DELETE)
            .open(path)
        })
        .collect::<io::Result<Vec<_>>>();
      let Ok(guards) = guards else { continue };
      Some(guards)
    } else {
      None
    };
    for path in run.files {
      if let Err(e) = fs::remove_file(path) {
        if e.kind() != io::ErrorKind::NotFound {
          failure = Some(e);
        }
      }
    }
  }
  failure.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
  use super::*;

  fn log(dir: &Path, name: &str, age: Duration, size: u64) -> PathBuf {
    let path = dir.join(name);
    let file = File::create(&path).unwrap();
    file.set_len(size).unwrap();
    file.set_modified(SystemTime::now() - age).unwrap();
    path
  }

  #[test]
  fn upgrade_removes_only_owned_inactive_runs_for_each_identity() {
    for product in ["PLVS", "PLVS Dev", "PLVS Preview"] {
      let temp = tempfile::tempdir().unwrap();
      let dir = temp.path();
      let old = MAX_AGE + Duration::from_secs(3600);
      let expired = [
        ".log",
        "-123.log",
        "-123_2026-12-15_08-45-58.log.bak",
        "-123_2026-12-15_08-45-58_1.log",
      ]
      .map(|suffix| log(dir, &format!("{product}{suffix}"), old, 1));
      let preserved = [
        "-42.log",
        "-42_2026-12-15_08-45-58.log",
        "-43.log",
        "-44_notes.log",
        "-45.log.bak",
        " Other-1.log",
        "-46_2026-12-15_08-45-58.log",
      ]
      .map(|suffix| log(dir, &format!("{product}{suffix}"), old, 1));
      let recent = log(dir, &format!("{product}-46.log"), Duration::ZERO, 1);
      let nested = dir.join("crash");
      fs::create_dir(&nested).unwrap();
      let report = log(&nested, "report.json", old, 1);
      clean_with(
        dir,
        product,
        || Ok(HashSet::from([format!("{product}-43")])),
        |pid| pid == 42,
      )
      .unwrap();
      assert!(expired.iter().all(|p| !p.exists()));
      assert!(preserved.iter().all(|p| p.exists()));
      assert!(recent.exists() && report.exists());
    }
  }

  #[test]
  fn count_runs_separately_even_when_the_pid_is_reused() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let paths: Vec<_> = (0..51)
      .map(|n| {
        log(
          dir,
          &format!("PLVS-99-session-{n:016x}.log"),
          Duration::from_secs(n * 60),
          1,
        )
      })
      .collect();
    let archive = log(
      dir,
      "PLVS-99-session-0000000000000032_2026-01-01_00-00-00.log",
      Duration::from_secs(4000),
      1,
    );
    clean_with(dir, "PLVS", || Ok(HashSet::new()), |_| false).unwrap();
    assert!(paths[..50].iter().all(|p| p.exists()));
    assert!(!paths[50].exists() && !archive.exists());
  }

  #[test]
  fn capacity_includes_rotations_and_excludes_live_logs() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let latest = log(dir, "PLVS-7.log", Duration::ZERO, MAX_BYTES - 1);
    let archive = log(
      dir,
      "PLVS-7_2026-01-01_00-00-00.log",
      Duration::from_secs(10),
      1,
    );
    let older = log(dir, "PLVS-8.log", Duration::from_secs(60), 1);
    let active = log(dir, "PLVS-9.log", MAX_AGE, 100);
    clean_with(dir, "PLVS", || Ok(HashSet::new()), |pid| pid == 9).unwrap();
    assert!(latest.exists() && archive.exists() && active.exists());
    assert!(!older.exists());
  }

  #[test]
  fn pending_read_failure_and_another_cleaner_both_prevent_deletion() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let old = log(dir, "PLVS.log", MAX_AGE + Duration::from_secs(10), 1);
    assert!(clean(dir, "PLVS", || Err(io::Error::other("pending unavailable"))).is_err());
    let lock = File::create(dir.join(".retention.lock")).unwrap();
    lock.try_lock().unwrap();
    clean(dir, "PLVS", || Ok(HashSet::new())).unwrap();
    assert!(old.exists());
  }

  #[test]
  fn reused_pid_protects_only_the_current_writer_and_pending_reports() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let pid = std::process::id();
    let old = process_start_identity(pid).unwrap() ^ 1;
    let age = MAX_AGE + Duration::from_secs(60);
    let active = session_name("PLVS", "session-1111111111111111");
    let stale = format!("PLVS-{pid}-start-{old:016x}-session-2222222222222222");
    let pinned = format!("PLVS-{pid}-start-{old:016x}-session-3333333333333333");
    let active_file = log(dir, &format!("{active}.log"), age, 1);
    let archive = log(dir, &format!("{stale}_2026-12-15_08-45-58.log"), age, 1);
    let pending = log(dir, &format!("{pinned}.log"), age, 1);
    clean(dir, "PLVS", || Ok(HashSet::from([pinned]))).unwrap();
    assert!(active_file.exists() && pending.exists());
    assert!(!archive.exists());
  }

  #[test]
  fn running_process_keeps_all_its_files_even_when_expired() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let base = format!("PLVS-{}-session-0102030405060708", std::process::id());
    let files = [".log", "_2026-12-15_08-45-58.log"].map(|suffix| {
      log(
        dir,
        &format!("{base}{suffix}"),
        MAX_AGE + Duration::from_secs(60),
        1,
      )
    });
    clean(dir, "PLVS", || Ok(HashSet::new())).unwrap();
    assert!(files.iter().all(|p| p.exists()));
  }

  #[cfg(windows)]
  #[test]
  fn legacy_writer_without_a_pid_is_protected_until_closed() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let path = log(dir, "PLVS.log", MAX_AGE + Duration::from_secs(60), 1);
    let writer = File::options().append(true).open(&path).unwrap();
    clean(dir, "PLVS", || Ok(HashSet::new())).unwrap();
    assert!(path.exists());
    drop(writer);
    clean(dir, "PLVS", || Ok(HashSet::new())).unwrap();
    assert!(!path.exists());
  }
}
