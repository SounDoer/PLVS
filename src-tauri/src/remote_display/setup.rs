//! Windows Workbench only. No renderer-supplied command, URL, path or arguments.
use super::{
  cable::windows::{service_status, APPLE_DEVICES, ITUNES, PORT},
  Manager,
};
use serde::{Deserialize, Serialize};
use std::{
  ffi::OsString,
  io,
  net::{Ipv4Addr, TcpStream},
  os::windows::{
    ffi::OsStringExt,
    io::{FromRawHandle, OwnedHandle},
    process::CommandExt,
  },
  path::PathBuf,
  process::{Command, Stdio},
  ptr::null_mut,
  time::Duration,
};
use tauri::{Manager as _, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;
use windows_sys::{
  core::w,
  Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS},
    Storage::Packaging::Appx::{GetPackagePathByFullName, GetPackagesByPackageFamily},
    System::Threading::{CreateMutexW, CREATE_NO_WINDOW},
  },
};

const VERSION: &str = "19.4.0.10";
const STORE: &str = "https://apps.microsoft.com/detail/9np83lwlpz9k";
const INSTALLER: &str = "Microsoft.DesktopAppInstaller_8wekyb3d8bbwe";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
  Check,
  Install,
  Store,
  WindowsUpdate,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Outcome {
  Available,
  Service,
  AppleDevices,
  Itunes,
  NoWinget,
  Unavailable,
  Busy,
  Canceled,
  Failed,
  Finished,
  StoreOpened,
  SettingsOpened,
}

// Only look up these specific package families for the current user. Resolve
// WinGet from its registered package, never the working directory or PATH.
fn packages(family: &str) -> Result<Vec<Vec<u16>>, Outcome> {
  let family: Vec<_> = family.encode_utf16().chain([0]).collect();
  let (mut count, mut len) = (0, 0);
  // SAFETY: first query sizes, then keep both output arrays alive through copying.
  unsafe {
    match GetPackagesByPackageFamily(
      family.as_ptr(),
      &mut count,
      null_mut(),
      &mut len,
      null_mut(),
    ) {
      ERROR_SUCCESS if count == 0 => return Ok(vec![]),
      ERROR_INSUFFICIENT_BUFFER if count > 0 && len > 0 => {}
      _ => return Err(Outcome::Unavailable),
    }
    let mut names = vec![null_mut(); count as usize];
    let mut buffer = vec![0; len as usize];
    if GetPackagesByPackageFamily(
      family.as_ptr(),
      &mut count,
      names.as_mut_ptr(),
      &mut len,
      buffer.as_mut_ptr(),
    ) != ERROR_SUCCESS
    {
      return Err(Outcome::Unavailable);
    }
    Ok(
      names[..count as usize]
        .iter()
        .map(|&name| {
          let mut full_name = windows::core::PCWSTR(name).as_wide().to_vec();
          full_name.push(0);
          full_name
        })
        .collect(),
    )
  }
}

fn winget() -> Result<PathBuf, Outcome> {
  for wide in packages(INSTALLER)? {
    let mut len = 0;
    // SAFETY: the package full name is terminated and len is in UTF-16 units.
    let dir = unsafe {
      if GetPackagePathByFullName(wide.as_ptr(), &mut len, null_mut()) != ERROR_INSUFFICIENT_BUFFER
        || len < 2
      {
        continue;
      }
      let mut path = vec![0; len as usize];
      if GetPackagePathByFullName(wide.as_ptr(), &mut len, path.as_mut_ptr()) != ERROR_SUCCESS
        || len < 2
      {
        continue;
      }
      PathBuf::from(OsString::from_wide(&path[..len as usize - 1]))
    };
    let exe = dir.join("winget.exe");
    if exe.is_absolute() && exe.is_file() {
      return Ok(exe);
    }
  }
  Err(Outcome::NoWinget)
}

fn candidate() -> Result<PathBuf, Outcome> {
  if service_status()
    .map_err(|_| Outcome::Unavailable)?
    .is_some()
  {
    return Err(Outcome::Service);
  }
  for (family, installed) in [
    (APPLE_DEVICES, Outcome::AppleDevices),
    (ITUNES, Outcome::Itunes),
  ] {
    if !packages(family)?.is_empty() {
      return Err(installed);
    }
  }
  require_unused_port(PORT)?;
  winget()
}

// An unexpected listener or a restricted port also needs diagnosis first.
fn require_unused_port(port: u16) -> Result<(), Outcome> {
  match TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), Duration::from_secs(4)) {
    Err(err) if err.kind() == io::ErrorKind::ConnectionRefused => Ok(()),
    _ => Err(Outcome::Unavailable),
  }
}

fn setup_guard() -> Result<OwnedHandle, Outcome> {
  // SAFETY: a non-null handle is owned here and closed on all exits. We use the
  // lifetime of the named object, without taking or waiting for mutex ownership.
  unsafe {
    let handle = CreateMutexW(null_mut(), 0, w!("Local\\PLVS.Remote.UsbSetup"));
    if handle.is_null() {
      return Err(Outcome::Unavailable);
    }
    let existing = GetLastError() == ERROR_ALREADY_EXISTS;
    let guard = OwnedHandle::from_raw_handle(handle);
    if existing {
      Err(Outcome::Busy)
    } else {
      Ok(guard)
    }
  }
}

fn installer(exe: PathBuf) -> Command {
  let mut cmd = Command::new(&exe);
  cmd
    .args([
      "install",
      "--id",
      "Apple.AppleMobileDeviceSupport",
      "--exact",
      "--source",
      "winget",
      "--version",
      VERSION,
      "--architecture",
      "x64",
      "--interactive",
      "--no-upgrade",
      "--custom",
      "/norestart",
    ])
    .current_dir(exe.parent().expect("package directory"))
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .creation_flags(CREATE_NO_WINDOW);
  cmd
}

fn install(
  check: impl Fn() -> Result<PathBuf, Outcome>,
  confirm: impl FnOnce() -> bool,
  run: impl FnOnce(Command) -> bool,
) -> Result<Outcome, Outcome> {
  let before = check()?;
  if !confirm() {
    return Ok(Outcome::Canceled);
  }
  // The Workbench can stop or another provider can start during confirmation.
  let after = check()?;
  if before != after {
    return Err(Outcome::Unavailable);
  }
  Ok(if run(installer(after)) {
    Outcome::Finished
  } else {
    Outcome::Failed
  })
}

fn handle(window: &WebviewWindow, session: &str, action: Action) -> Result<Outcome, Outcome> {
  let manager = window.state::<Manager>();
  if matches!(action, Action::WindowsUpdate) {
    {
      let runtime = manager.runtime.lock().map_err(|_| Outcome::Unavailable)?;
      let shared = &runtime.host.as_ref().ok_or(Outcome::Unavailable)?.shared;
      let state = shared.state.lock().map_err(|_| Outcome::Unavailable)?;
      if shared.session != session
        || state.closed
        || !state
          .usb_driver
          .guide(std::time::Instant::now())
          .is_some_and(|guide| guide.stage == super::usb_driver::Stage::Repair)
      {
        return Err(Outcome::Unavailable);
      }
    }
    window
      .opener()
      .open_url("ms-settings:windowsupdate", None::<&str>)
      .map_err(|_| Outcome::Unavailable)?;
    return Ok(Outcome::SettingsOpened);
  }
  let current = || {
    let runtime = manager.runtime.lock().map_err(|_| Outcome::Unavailable)?;
    let shared = &runtime.host.as_ref().ok_or(Outcome::Unavailable)?.shared;
    let state = shared.state.lock().map_err(|_| Outcome::Unavailable)?;
    if shared.session != session || state.closed || state.usb_available {
      return Err(Outcome::Unavailable);
    }
    Ok(())
  };
  current()?;
  if matches!(action, Action::Store) {
    window
      .opener()
      .open_url(STORE, None::<&str>)
      .map_err(|_| Outcome::Unavailable)?;
    return Ok(Outcome::StoreOpened);
  }
  if matches!(action, Action::Check) {
    return candidate().map(|_| Outcome::Available);
  }
  let _guard = setup_guard()?;
  install(
    || {
      let exe = candidate()?;
      current()?;
      Ok(exe)
    },
    || {
      window
        .dialog()
        .message(format!(
          "WinGet will download Apple Mobile Device Support {VERSION} (about 40 MB) for this PC. \
           Setup installs a background service and may install USB drivers.\n\n\
           Review Apple's license and the Windows administrator prompt before continuing."
        ))
        .title("Set Up USB Connection")
        .parent(window)
        .buttons(MessageDialogButtons::OkCancelCustom(
          "Install".into(),
          "Cancel".into(),
        ))
        .blocking_show()
    },
    |mut cmd| cmd.status().is_ok_and(|code| code.success()),
  )
}

#[tauri::command]
pub(crate) async fn remote_usb_setup(
  window: WebviewWindow,
  session: String,
  action: Action,
) -> Outcome {
  if window.label() != "main" || !cfg!(target_arch = "x86_64") {
    return Outcome::Unavailable;
  }
  tauri::async_runtime::spawn_blocking(move || {
    handle(&window, &session, action).unwrap_or_else(|state| state)
  })
  .await
  .unwrap_or(Outcome::Unavailable)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn unknown_listener_prevents_a_second_usb_provider() {
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    assert_eq!(require_unused_port(port), Err(Outcome::Unavailable));
    drop(listener);
    assert_eq!(require_unused_port(port), Ok(()));
  }

  #[test]
  fn canceled_or_changed_setup_never_runs_an_installer() {
    let exe = || Ok(PathBuf::from(r"C:\Registered\winget.exe"));
    let never = |_: Command| panic!("must not run");
    assert_eq!(install(exe, || false, never), Ok(Outcome::Canceled));
    for blocked in [
      Outcome::Service,
      Outcome::AppleDevices,
      Outcome::Itunes,
      Outcome::Unavailable,
      Outcome::NoWinget,
    ] {
      let result = install(|| Err(blocked), || panic!("no prompt"), never);
      assert_eq!(result, Err(blocked));
    }
    let changed = std::cell::Cell::new(false);
    let result = install(
      || {
        if changed.get() {
          Err(Outcome::Service)
        } else {
          exe()
        }
      },
      || {
        changed.set(true);
        true
      },
      never,
    );
    assert_eq!(result, Err(Outcome::Service));
  }

  #[test]
  fn confirmed_setup_uses_only_the_reviewed_interactive_package() {
    for success in [true, false] {
      let exe = PathBuf::from(r"C:\Registered App\winget.exe");
      let result = install(
        || Ok(exe.clone()),
        || true,
        |cmd| {
          assert_eq!(cmd.get_program(), exe);
          assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            [
              "install",
              "--id",
              "Apple.AppleMobileDeviceSupport",
              "--exact",
              "--source",
              "winget",
              "--version",
              "19.4.0.10",
              "--architecture",
              "x64",
              "--interactive",
              "--no-upgrade",
              "--custom",
              "/norestart",
            ]
          );
          success
        },
      );
      assert_eq!(
        result,
        Ok(if success {
          Outcome::Finished
        } else {
          Outcome::Failed
        })
      );
    }
  }

  #[test]
  #[ignore = "requires registered WinGet and Apple Mobile Device Service"]
  fn existing_windows_service_blocks_setup_on_a_prepared_pc() {
    assert_eq!(candidate(), Err(Outcome::Service));
    let exe = winget().unwrap();
    assert!(exe.is_absolute());
    assert_eq!(exe.file_name().unwrap(), "winget.exe");
    assert!(packages("PLVS.Nonexistent_8wekyb3d8bbwe")
      .unwrap()
      .is_empty());
    let guard = setup_guard().unwrap();
    assert_eq!(setup_guard().unwrap_err(), Outcome::Busy);
    drop(guard);
    assert!(setup_guard().is_ok());
  }
}
