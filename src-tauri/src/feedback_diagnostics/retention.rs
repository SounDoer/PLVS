use super::{Journal, JOURNAL_BUDGET};
use std::{collections::HashSet, fs, io, path::Path};

fn generated_id(id: &str) -> bool {
  if id == "default" {
    return true;
  }
  let Some(uuid) = id.strip_prefix("workspace-") else {
    return false;
  };
  uuid.len() == 36
    && uuid.bytes().enumerate().all(|(index, b)| match index {
      8 | 13 | 18 | 23 => b == b'-',
      14 => b == b'4',
      19 => matches!(b, b'8' | b'9' | b'a' | b'b'),
      _ => b.is_ascii_hexdigit(),
    })
}

// Retirement queues from earlier releases may already be empty. Only collect
// recognized journals whose workspace has disappeared from disk and both owners.
pub(crate) fn clean(dir: &Path, workspaces: &Path, keep: &HashSet<String>) -> io::Result<()> {
  if keep.is_empty()
    || !dir.try_exists()?
    || !fs::symlink_metadata(dir)?.is_dir()
    || !fs::symlink_metadata(workspaces)?.is_dir()
  {
    return Ok(());
  }
  for entry in fs::read_dir(dir)? {
    let entry = entry?;
    let name = entry.file_name();
    let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".json")) else {
      continue;
    };
    if !generated_id(id)
      || keep.contains(id)
      || !entry.file_type()?.is_file()
      || !matches!(fs::symlink_metadata(workspaces.join(id)), Err(e) if e.kind() == io::ErrorKind::NotFound)
    {
      continue;
    }
    let path = entry.path();
    if entry.metadata()?.len() <= JOURNAL_BUDGET as u64
      && fs::read(&path).is_ok_and(|bytes| serde_json::from_slice::<Journal>(&bytes).is_ok())
    {
      if let Err(error) = fs::remove_file(path) {
        if error.kind() != io::ErrorKind::NotFound {
          log::warn!("Unable to remove retired workspace journal: {error}");
        }
      }
    }
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn upgrade_collects_legacy_and_uuid_journals_only_after_retirement() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("diagnostics");
    let workspaces = temp.path().join("workspaces");
    fs::create_dir(&dir).unwrap();
    fs::create_dir(&workspaces).unwrap();
    let ids = [1, 2, 3, 4, 5].map(|n| format!("workspace-00000000-0000-4000-8000-{n:012}"));
    let path = |id: &str| dir.join(format!("{id}.json"));
    for id in ids
      .iter()
      .map(String::as_str)
      .chain(["default", "workspace-user"])
    {
      fs::write(path(id), serde_json::to_vec(&Journal::default()).unwrap()).unwrap();
    }
    fs::create_dir(workspaces.join(&ids[2])).unwrap();
    fs::write(path(&ids[3]), b"unrecognized").unwrap();
    clean(&dir, &workspaces, &HashSet::new()).unwrap();
    assert!(path("default").exists());
    let keep = HashSet::from([ids[0].clone(), ids[1].clone()]);
    for _ in 0..2 {
      clean(&dir, &workspaces, &keep).unwrap();
    }
    assert!(!path("default").exists() && !path(&ids[4]).exists());
    assert!(ids[..4].iter().all(|id| path(id).exists()));
    assert!(path("workspace-user").exists());
  }
}
