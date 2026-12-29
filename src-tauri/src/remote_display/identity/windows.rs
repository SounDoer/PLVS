//! Store only current-user DPAPI ciphertext, including in the temporary file.
use super::{fs, io, File, OpenOptions, Path, PathBuf, Record};
use std::io::Read;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::ptr;
use windows_sys::Win32::{
  Foundation::LocalFree,
  Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
  },
  Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
  },
};

pub(super) fn prepare(dir: &Path) -> io::Result<(PathBuf, File)> {
  fs::create_dir_all(dir)?;
  let meta = dir.symlink_metadata()?;
  if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
    return Err(io::Error::other("Invalid Remote Display directory"));
  }
  let lease = open_file(
    &dir.join("owner"),
    OpenOptions::new()
      .read(true)
      .write(true)
      .create(true)
      .truncate(false)
      // Keep the file in place while the shared Workbench lease is held.
      .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE),
  )?;
  Ok((dir.join("identity.dpapi"), lease))
}

pub(super) fn open_file(path: &Path, options: &mut OpenOptions) -> io::Result<File> {
  let file = options
    .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
    .open(path)?;
  let meta = file.metadata()?;
  if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
    return Err(io::Error::other("Invalid Remote Display file"));
  }
  Ok(file)
}

pub(super) fn load(mut file: File) -> io::Result<Record> {
  let mut bytes = Vec::new();
  file.read_to_end(&mut bytes)?;
  Ok(serde_json::from_slice(&transform(bytes, false)?)?)
}

pub(super) fn protect(record: &Record) -> io::Result<Vec<u8>> {
  transform(serde_json::to_vec(record)?, true)
}

fn transform(mut bytes: Vec<u8>, protect: bool) -> io::Result<Vec<u8>> {
  let input = CRYPT_INTEGER_BLOB {
    cbData: bytes.len().try_into().map_err(io::Error::other)?,
    pbData: bytes.as_mut_ptr(),
  };
  let mut output = CRYPT_INTEGER_BLOB::default();
  // SAFETY: input points into live storage for the synchronous call. Both
  // functions return a LocalAlloc buffer on success. Never use machine scope.
  unsafe {
    let ok = if protect {
      CryptProtectData(
        &input,
        ptr::null(),
        ptr::null(),
        ptr::null(),
        ptr::null(),
        CRYPTPROTECT_UI_FORBIDDEN,
        &mut output,
      )
    } else {
      CryptUnprotectData(
        &input,
        ptr::null_mut(),
        ptr::null(),
        ptr::null(),
        ptr::null(),
        CRYPTPROTECT_UI_FORBIDDEN,
        &mut output,
      )
    };
    if ok == 0 {
      return Err(io::Error::last_os_error());
    }
    if output.pbData.is_null() {
      return Err(io::Error::other("Empty Remote Display identity"));
    }
    let data = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
    LocalFree(output.pbData.cast());
    Ok(data)
  }
}
