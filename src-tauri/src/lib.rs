#[cfg(target_os = "windows")]
mod accessory_pin;
pub mod agent_control;
#[cfg(target_os = "windows")]
mod appbar;
mod audio;
pub mod cli_analyze;
pub mod cli_capture;
pub mod cli_contract;
pub mod cli_control;
pub mod cli_devices;
pub mod cli_main;
pub mod cli_manifest;
mod cli_mcp;
mod cli_path;
pub mod cli_probe;
pub mod cli_report;
pub mod coordinator;
mod crash_report;
#[cfg(all(windows, feature = "dev-identity"))]
mod dev_memory;
#[cfg(feature = "capture-harness")]
pub mod dialogue_benchmark;
mod dock;
mod dock_accessories;
pub mod doctor;
mod dsp;
mod engine;
mod feedback_diagnostics;
mod file_analysis;
mod glass_effect;
mod hardware_display;
#[cfg(feature = "capture-harness")]
pub mod harness_main;
mod ipc;
#[cfg(target_os = "linux")]
mod linux_dock;
#[cfg(target_os = "linux")]
mod linux_update;
mod log_retention;
#[cfg(target_os = "macos")]
mod macos_dock;
#[cfg(target_os = "macos")]
mod macos_dock_window;
pub mod persistence;
mod pointer;
mod profile;
#[cfg(all(
  feature = "dev-identity",
  any(target_os = "macos", target_os = "windows")
))]
mod remote_display;
#[cfg(feature = "dev-identity")]
mod remote_probe;
pub mod runtime_diagnostics;
pub mod runtime_identity;
mod runtime_logging;
pub mod sharesets_preview_fixture;
mod sidecar;
mod state;
mod taskbar_theme;
mod tray_workbench_panel;
pub mod update_cache;
pub mod update_gate;
mod update_runtime;
pub mod update_worker;
pub mod vad;
pub mod visual_capture;
mod web_display;
mod window_chrome;
mod window_cover;
mod window_reveal;
mod window_state;

use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(target_os = "macos")]
pub use audio::macos_capture_apps::{list_capture_applications, CaptureApplication};
#[cfg(target_os = "windows")]
pub use audio::windows_capture_apps::{list_capture_applications, CaptureApplication};
#[cfg(target_os = "windows")]
pub use audio::windows_process_loopback::{
  capture_input_mix_probe, capture_process_to_summary, capture_process_to_summary_with_channels,
  capture_process_to_summary_with_format, capture_stereo_mix_probe, MixProbeMeasurement,
  ProcessLoopbackProbeResult, ProcessLoopbackTiming, StereoMixProbeResult,
};
pub use audio::{
  AppAudioBackend, AudioCapture, AudioCaptureSession, DeviceInfo, MeasuredPcmReceiver,
  MeasuredPcmSubscriptions, PcmFrame,
};

use crate::window_state::{
  applied_placement, apply_resolved_placement, persist_window_bounds, resolve_placement,
  startup_surface_opacity, startup_window_bounds, startup_window_is_frameless,
  DEFAULT_WINDOW_LOGICAL_HEIGHT, DEFAULT_WINDOW_LOGICAL_WIDTH,
};
use state::AppState;

// Only the macOS reopen handler reads these; the unit test covers the pure logic everywhere.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Clone)]
struct AppLaunchContext {
  isolated_app_data: Option<PathBuf>,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MacosReopenAction {
  OpenAdditionalWorkbench,
  ShowExistingWorkbench,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn macos_reopen_action(has_visible_windows: bool, main_window_visible: bool) -> MacosReopenAction {
  if has_visible_windows && main_window_visible {
    MacosReopenAction::OpenAdditionalWorkbench
  } else {
    MacosReopenAction::ShowExistingWorkbench
  }
}

/// Opens one additional workbench for the Tray and Agent Control's `workbench open`.
/// The new process registers itself, opens Stopped with Automatic selected, and
/// applies the same startup guards as any launch, including the update installer's gate.
#[tauri::command]
fn runtime_open_workbench(context: tauri::State<'_, AppLaunchContext>) -> Result<(), String> {
  coordinator::spawn_ordinary_workbench(context.isolated_app_data.as_deref())
}

const TEST_APP_DATA_ROOT_ARG: &str = "--plvs-test-app-data-root";

pub(crate) fn test_app_data_root(args: &[String]) -> Result<Option<PathBuf>, String> {
  let value = args
    .windows(2)
    .find(|pair| pair[0] == TEST_APP_DATA_ROOT_ARG)
    .map(|pair| Path::new(&pair[1]).to_path_buf());
  if args.iter().any(|arg| arg == TEST_APP_DATA_ROOT_ARG) && value.is_none() {
    return Err("The isolated test app-data argument requires an absolute path.".to_string());
  }
  let Some(path) = value else { return Ok(None) };
  if !path.is_absolute() {
    return Err("The isolated test app-data root must be absolute.".to_string());
  }
  // Every build accepts it, Stable and Preview included, so the release-package smoke can run the
  // exact downloaded package without touching the real profile (ADR 0035).
  Ok(Some(path))
}

/// The pre-paint snapshot the webview reads synchronously, as an initialization script.
///
/// Three independent readers take one slice each, at different points in the module graph:
/// `persistence/pluginStoreBackend.js` (the four `plvs:*` domain keys), `hooks/useDockMode.js`
/// (`dockState`) and `agentControl/appSnapshot.js` (`agentControl`). A misspelled or dropped key
/// does not fail anywhere -- the reader sees `undefined` and falls back to its defaults, which
/// reaches the user as an app that came up empty. Kept separate from `setup` so the key set and
/// the pass-through can be tested; `setup` only supplies the values.
#[derive(serde::Serialize)]
struct InitialStateValues<'a> {
  #[serde(rename = "plvs:settings")]
  settings: &'a serde_json::Value,
  #[serde(rename = "plvs:workspace")]
  workspace: &'a serde_json::Value,
  #[serde(rename = "plvs:presets")]
  presets: &'a serde_json::Value,
  #[serde(rename = "plvs:themes")]
  themes: &'a serde_json::Value,
  #[serde(rename = "plvs:sourceMixes")]
  source_mixes: &'a serde_json::Value,
  #[serde(rename = "dockState")]
  dock_state: &'a Option<dock::DockStateRecord>,
  #[serde(rename = "agentControl")]
  agent_control: &'a serde_json::Value,
  #[serde(rename = "captureDeviceId")]
  capture_device_id: &'a serde_json::Value,
  #[serde(rename = "globalPreferences")]
  global_preferences: &'a serde_json::Value,
  #[serde(rename = "multiInstancePersistence")]
  multi_instance_persistence: &'a serde_json::Value,
  #[serde(rename = "isCoordinator")]
  is_coordinator: bool,
  #[serde(rename = "instanceId")]
  instance_id: &'a str,
  #[serde(rename = "workspaceId")]
  workspace_id: &'a str,
  #[serde(rename = "developmentEventFixtures")]
  development_event_fixtures: bool,
  #[serde(rename = "hardwareDisplayAvailable")]
  hardware_display_available: bool,
}

fn initial_state_script(initial: InitialStateValues<'_>) -> String {
  format!(
    "window.__PLVS_INITIAL_STATE__ = {};",
    serde_json::to_string(&initial).expect("initial state is serializable")
  )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  // Prefer the backend that supports Dock, including inside a Wayland session. GDK keeps an
  // explicit GDK_BACKEND override authoritative and falls back when X11 is unavailable.
  // This must precede Tauri/GTK initialization; setup is already too late to choose a backend.
  #[cfg(target_os = "linux")]
  gtk::gdk::set_allowed_backends("x11,wayland,*");

  let startup_args: Vec<String> = std::env::args().skip(1).collect();
  let startup_test_root =
    test_app_data_root(&startup_args).unwrap_or_else(|error| panic!("{error}"));
  let session_id = format!("session-{:016x}", getrandom::u64().expect("log session ID"));
  let log_name = log_retention::session_name(env!("PLVS_APP_NAME"), &session_id);
  let log_target = match startup_test_root.as_ref() {
    Some(path) => tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Folder {
      path: path.join("logs"),
      file_name: Some(log_name.clone()),
    }),
    None => tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
      file_name: Some(log_name.clone()),
    }),
  };
  let builder = tauri::Builder::default()
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_process::init());
  #[cfg(target_os = "macos")]
  let builder = builder
    .plugin(tauri_nspanel::init())
    .menu(|app| {
      use tauri::menu::{Menu, MenuItem};

      let menu = Menu::default(app)?;
      // Tauri puts the native Quit item at the end of the first (application) submenu.
      let menus = menu.items()?;
      let app_menu = menus[0]
        .as_submenu()
        .expect("default macOS application menu");
      let items = app_menu.items()?;
      let quit = items
        .last()
        .and_then(|item| item.as_predefined_menuitem())
        .expect("default macOS Quit menu item");
      let quit_app = MenuItem::with_id(
        app,
        "plvs-quit-app",
        quit.text()?.replace('&', "&&"),
        true,
        Some("Command+Q"),
      )?;
      app_menu.remove(quit)?;
      app_menu.append(&quit_app)?;
      Ok(menu)
    })
    .on_menu_event(|app, event| {
      if event.id() == "plvs-quit-app" {
        if let Err(error) = app.emit_to("main", "app-quit-requested", ()) {
          log::warn!("Unable to request PLVS quit: {error}");
        }
      }
    });
  let builder = update_runtime::register_plugin(builder);

  builder
    .plugin(tauri_plugin_autostart::init(
      tauri_plugin_autostart::MacosLauncher::LaunchAgent,
      None,
    ))
    .plugin(tauri_plugin_store::Builder::default().build())
    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_clipboard_manager::init())
    .plugin(
      tauri_plugin_log::Builder::default()
        .level(log::LevelFilter::Info)
        .max_file_size(2_000_000)
        .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(3))
        .clear_targets()
        .targets([runtime_logging::console_target(), log_target])
        .build(),
    )
    .manage(AppState::default())
    .manage(web_display::WebDisplay::default())
    .manage(hardware_display::HardwareDisplayState::default())
    .manage(file_analysis::probe::FileProbes::default())
    .manage(persistence::commands::PersistenceRuntime::default())
    .manage(agent_control::broker::AgentControlState::default())
    .manage(agent_control::transport::ServerState::default())
    .manage(agent_control::toggle::StartFailure::default())
    .manage(visual_capture::ScreenshotCaptureState::default())
    .manage(visual_capture::recording::RecordingController::default())
    .manage(dock::DockedFlag(std::sync::Arc::new(
      std::sync::atomic::AtomicBool::new(false),
    )))
    .manage(dock::DockBootReady(std::sync::Arc::new(
      std::sync::atomic::AtomicBool::new(false),
    )))
    .manage(dock::DockReservationLease::default())
    .manage(dock::EffectiveDockState::default())
    .manage(window_chrome::NormalWindowShadow::default())
    .manage(coordinator::RuntimeOperationCoordinator::default())
    .manage(AppLaunchContext {
      isolated_app_data: startup_test_root.clone(),
    })
    .invoke_handler(tauri::generate_handler![
      #[cfg(feature = "dev-identity")]
      remote_probe::remote_probe_status,
      #[cfg(feature = "dev-identity")]
      remote_probe::remote_probe_publish,
      #[cfg(all(
        feature = "dev-identity",
        any(target_os = "macos", target_os = "windows")
      ))]
      remote_display::remote_display,
      #[cfg(all(feature = "dev-identity", windows))]
      remote_display::setup::remote_usb_setup,
      #[cfg(all(
        feature = "dev-identity",
        any(target_os = "macos", target_os = "windows")
      ))]
      remote_display::remote_display_publish,
      web_display::web_display_publish,
      web_display::web_display_sharing,
      hardware_display::hardware_display_info,
      hardware_display::hardware_display_displays,
      hardware_display::hardware_display_start,
      hardware_display::hardware_display_adopt_trial,
      hardware_display::hardware_display_stop,
      hardware_display::hardware_display_send,
      hardware_display::hardware_display_set_screen_on,
      hardware_display::firmware::hardware_display_firmware_check,
      hardware_display::firmware::hardware_display_firmware_cached,
      hardware_display::firmware::hardware_display_firmware_stage,
      hardware_display::firmware::hardware_display_firmware_install,
      hardware_display::firmware::hardware_display_firmware_cancel_background,
      hardware_display::firmware::hardware_display_firmware_busy,
      ipc::commands::list_audio_devices,
      ipc::commands::list_capture_applications,
      ipc::commands::preview_audio_device,
      ipc::commands::migrate_capture_device_id,
      engine::live_session::readers::attach_live_reader,
      engine::live_session::readers::inspect_live_reader,
      engine::live_session::readers::configure_live_reader,
      engine::live_session::readers::ack_live_reader,
      engine::live_session::readers::detach_live_reader,
      ipc::commands::reserve_audio_stream,
      ipc::commands::live_attachment,
      ipc::commands::inspect_live_boundary,
      ipc::commands::audio_start,
      ipc::commands::set_analysis_requests,
      ipc::commands::set_channel_roles,
      ipc::commands::set_dialogue_gating,
      ipc::commands::set_dialogue_vad_engine,
      engine::live_history::selection::live_snapshot,
      engine::live_history::live_history_range,
      engine::live_history::recovery::live_history_gap,
      engine::live_history::spectrum_page,
      engine::live_history::spectrum_columns,
      engine::live_history::waveform_columns,
      engine::live_history::set_history_retention,
      engine::live_history::defer_live_clear,
      engine::live_history::clear_stopped_history,
      engine::live_history::follow_history,
      engine::live_history::unfollow_history,
      ipc::commands::get_ui_frame_diagnostics,
      ipc::commands::audio_stop,
      ipc::commands::file_analysis_reserve_probe,
      ipc::commands::file_analysis_cancel_probe,
      ipc::commands::file_analysis_probe,
      ipc::commands::file_analysis_start,
      ipc::commands::file_analysis_stop,
      ipc::commands::clear_audio_history,
      ipc::commands::reset_true_peak_max,
      ipc::commands::reset_sample_peak_max,
      ipc::commands::get_engine_state,
      profile::export_profile,
      profile::import_profile,
      profile::reset_profile,
      profile::read_profile_file,
      profile::write_profile_file,
      profile::write_text_file,
      persistence::commands::persistence_hydrate,
      persistence::commands::persistence_save_domain,
      persistence::commands::persistence_save_workspace_value,
      persistence::commands::persistence_save_global_preferences,
      persistence::commands::persistence_library_create,
      persistence::commands::persistence_library_update,
      persistence::commands::persistence_library_delete,
      persistence::commands::persistence_library_reorder,
      persistence::commands::persistence_library_replace,
      persistence::commands::persistence_library_append,
      coordinator::runtime_publish_instance_state,
      coordinator::runtime_list_instances,
      runtime_open_workbench,
      tray_workbench_panel::open_tray_workbench_panel,
      tray_workbench_panel::layout_tray_workbench_panel,
      tray_workbench_panel::show_tray_workbench_panel,
      tray_workbench_panel::commit_tray_workbench_clip,
      tray_workbench_panel::set_tray_workbench_focus_hold,
      coordinator::runtime_quit_current_workbench,
      coordinator::runtime_route_global_shortcut,
      coordinator::runtime_route_instance_transport,
      coordinator::runtime_begin_operation,
      coordinator::runtime_issue_commands,
      coordinator::runtime_poll_command,
      coordinator::runtime_ack_command,
      coordinator::runtime_commit_exit,
      coordinator::runtime_wait_commands,
      coordinator::runtime_finish_operation,
      update_runtime::update_status,
      dock_accessories::set_dock_import_window,
      dock_accessories::prepare_dock_import_window,
      dock_accessories::set_dock_update_window,
      dock_accessories::prepare_dock_update_window,
      dock_accessories::prepare_dock_settings_window,
      dock_accessories::destroy_dock_settings_window,
      dock_accessories::set_dock_settings_window,
      dock_accessories::settings_file_dialog,
      dock_accessories::save_library_packs,
      dock_accessories::prepare_dock_accessories,
      dock_accessories::destroy_dock_accessories,
      update_runtime::update_check,
      update_runtime::update_download,
      update_runtime::update_cancel,
      update_runtime::update_prepare_install,
      update_runtime::update_abort_install,
      update_runtime::update_commit_install,
      cli_path::cli_path_status,
      cli_path::set_cli_path_enabled,
      window_state::current_window_bounds,
      window_state::resolve_window_bounds,
      window_state::apply_window_bounds,
      window_state::move_main_window,
      window_state::remember_main_window_position,
      window_state::set_main_window_state,
      pointer::move_pointer,
      dock::enter_dock,
      dock::exit_dock,
      dock::get_dock_state,
      dock::set_dock_reserve_space,
      dock::set_dock_above_full_screen,
      dock::set_dock_suspended,
      dock::set_dock_height,
      dock_accessories::set_dock_accessories,
      glass_effect::set_glass_effect,
      taskbar_theme::taskbar_color_scheme,
      window_chrome::sync_main_window_chrome,
      window_chrome::sync_surface_opacity_shadow,
      window_cover::window_is_covered,
      agent_control::broker::agent_control_frontend_ready,
      agent_control::broker::agent_control_frontend_not_ready,
      agent_control::broker::agent_control_respond,
      agent_control::toggle::agent_control_status,
      agent_control::toggle::set_agent_control_enabled,
      visual_capture::visual_capture_capabilities,
      visual_capture::visual_capture_screenshot,
      visual_capture::visual_capture_display,
      visual_capture::visual_reveal_window,
      visual_capture::visual_recording_start,
      visual_capture::visual_recording_inspect,
      visual_capture::visual_recording_update_audio_state,
      visual_capture::visual_recording_update_render_state,
      visual_capture::visual_recording_update_geometry,
      visual_capture::visual_recording_stop,
      ipc::commands::record_frontend_crash,
      ipc::commands::log_frontend_error,
      ipc::commands::read_pending_crash_report,
      ipc::commands::discard_crash_report,
      ipc::commands::set_crash_prompt_enabled,
      ipc::commands::read_feedback_diagnostics,
    ])
    .on_page_load(|webview, payload| {
      if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
        if let Some(state) = webview.try_state::<AppState>() {
          state.live.readers.detach_window(webview.label());
        }
      }
    })
    .setup(move |app| {
      #[cfg(target_os = "linux")]
      linux_dock::initialize();
      audio::system_power::observe(Some(app.handle().clone()));
      let launch_args: Vec<String> = std::env::args().skip(1).collect();
      let isolated_app_data = test_app_data_root(&launch_args)?;
      let app_data_dir = match isolated_app_data.as_ref() {
        Some(path) => path.clone(),
        None => app
          .path()
          .app_data_dir()
          .map_err(|error| format!("app data directory: {error}"))?,
      };
      std::fs::create_dir_all(&app_data_dir)
        .map_err(|error| format!("create app data directory: {error}"))?;
      {
        let cache = isolated_app_data
          .as_ref()
          .map(|dir| dir.join("cache"))
          .or_else(|| app.path().app_cache_dir().ok());
        if let Some(root) = cache {
          app.manage(engine::live_history::Session::new(root));
        }
      }
      let artifact_store = visual_capture::artifacts::ArtifactStore::initialize(&app_data_dir)
        .map_err(|error| {
          log::warn!("Visual capture staging is unavailable: {error}");
          error.to_string()
        });
      app.manage(artifact_store);
      if !update_runtime::manage(app, &app_data_dir)? {
        return Ok(());
      }

      // --- Persistence: migrate once, hydrate the selected Workspace, restore pre-paint state. ---
      let legacy_store_path = app_data_dir.join("plvs-settings.json");
      let prepared = persistence::prepare_identity_storage(&app_data_dir, &legacy_store_path)?;
      let restore_launch = coordinator::parse_restore_launch(&launch_args)?;
      let workspace_lifecycle = coordinator::lock_workspace_lifecycle(&prepared.root)?;
      let launch_admission = if restore_launch.is_some() {
        let Some(admission) =
          coordinator::RuntimeOperationCoordinator::try_launch_admission(&prepared.root)?
        else {
          app.handle().exit(0);
          return Ok(());
        };
        Some(admission)
      } else {
        None
      };
      let catalog = persistence::WorkspaceCatalog::open(&prepared.root)?;
      if let Err(error) = catalog.retry_deferred_quits() {
        log::warn!("Unable to retry deferred Workbench quits: {error}");
      }
      if let Err(error) = catalog.clean_retired_workspaces() {
        log::warn!("Unable to retry retired Workbench cleanup: {error}");
      }
      let registry = coordinator::InstanceRegistry::open(&prepared.root)?;
      registry.remove_stale()?;
      let (workspace_id, session) = if let Some(restore) = restore_launch.as_ref() {
        if !coordinator::restore_owner_still_current(&prepared.root, restore.generation) {
          app.handle().exit(0);
          return Ok(());
        }
        coordinator::DiskRestoreGrantAuthority::open(&prepared.root)?.claim(
          &restore.workspace_id,
          &restore.nonce,
          coordinator::current_unix_time_ms()?,
        )?;
        if !catalog.restore_set()?.contains(&restore.workspace_id) {
          // The restore worker can queue a launch just before the Workbench quits.
          app.handle().exit(0);
          return Ok(());
        }
        let session =
          persistence::WorkspacePersistenceSession::open(&prepared.root, &restore.workspace_id)?;
        (restore.workspace_id.clone(), session)
      } else {
        let new_workbench = launch_args
          .iter()
          .any(|arg| arg == coordinator::NEW_WORKBENCH_ARG)
          || registry.has_live_instance()?;
        persistence::open_ordinary_launch_workspace(&prepared.root, new_workbench)?
      };
      let runtime_identity = runtime_identity::RuntimeIdentity::new_for_workspace(&workspace_id)?;
      log::info!(
        "runtime identity instance={} workspace={}",
        runtime_identity.instance_id(),
        runtime_identity.workspace_id()
      );
      let coordinator_role =
        coordinator::CoordinatorRole::acquire(&prepared.root, &runtime_identity)?;
      let is_coordinator = coordinator_role.is_coordinator();
      let registration = registry.register(
        &runtime_identity,
        &coordinator::InstanceRuntimeState {
          source_label: None,
          capture_status: coordinator::CaptureStatus::Stopped,
          visible: true,
          focus_sequence: 0,
          tray_state: None,
        },
      )?;
      // Snapshot both owners under the lifecycle lock. Never assume an unreadable
      // restore set or registry means there are no workspaces to protect.
      let journal_cleanup = is_coordinator.then(|| -> Result<_, String> {
        let mut keep: std::collections::HashSet<_> = catalog.restore_set()?.into_iter().collect();
        keep.extend(registry.list()?.into_iter().map(|entry| entry.workspace_id));
        keep.insert(workspace_id.clone());
        Ok((
          app_data_dir.join("diagnostics"),
          prepared.root.join("workspaces"),
          keep,
        ))
      });
      drop(launch_admission);
      drop(workspace_lifecycle);
      if let Err(error) = coordinator::RuntimeCommandWatch::start(
        app.handle(),
        &prepared.root,
        runtime_identity.instance_id(),
      ) {
        log::warn!("Runtime command notifications unavailable, using interval checks: {error}");
      }
      app.manage(runtime_identity);
      app.manage(coordinator::WorkbenchExit::default());
      app.manage(coordinator_role);
      app.manage(registration);
      app.manage(registry);
      let hydrated = session.hydrate()?;
      if hardware_display::firmware_cache::recover_at_startup(&session).is_err() {
        log::warn!("Could not reconcile the PLVS Firmware cache on startup.");
      }
      app
        .state::<persistence::commands::PersistenceRuntime>()
        .install(session)?;
      #[cfg(feature = "dev-identity")]
      web_display::start_from_environment(app.handle());
      #[cfg(all(
        feature = "dev-identity",
        any(target_os = "macos", target_os = "windows")
      ))]
      app.manage(remote_display::Manager::new(
        app_data_dir.clone(),
        workspace_id.clone(),
      ));
      #[cfg(feature = "dev-identity")]
      if isolated_app_data.is_some() {
        remote_probe::start(app.handle());
      }

      let settings = hydrated.settings;
      let workspace = hydrated.workspace;
      let presets = hydrated.presets;
      let themes = hydrated.themes;
      let log_dir = match isolated_app_data.as_ref() {
        Some(path) => path.join("logs"),
        None => app
          .path()
          .app_log_dir()
          .map_err(|error| format!("app log directory: {error}"))?,
      };
      let home = app
        .path()
        .home_dir()
        .map_err(|error| format!("home directory for crash-report redaction: {error}"))?
        .to_string_lossy()
        .into_owned();
      let reporter = std::sync::Arc::new(
        crash_report::CrashReporterState::new(
          log_dir,
          log_name,
          session_id,
          home,
          crash_report::prompt_enabled_from_settings(&settings),
          crash_report::CrashApp {
            version: env!("CARGO_PKG_VERSION").into(),
            os: std::env::consts::OS.into(),
            arch: std::env::consts::ARCH.into(),
          },
        )?
        .with_runtime_identity(
          app
            .state::<runtime_identity::RuntimeIdentity>()
            .instance_id(),
          app
            .state::<runtime_identity::RuntimeIdentity>()
            .workspace_id(),
        ),
      );
      if let Err(error) = reporter.enrich_pending(200) {
        log::warn!("Unable to enrich saved crash reports: {error}");
      }
      log::info!(
        "{}",
        crash_report::session_start_marker(reporter.session_id())
      );
      app.manage(feedback_diagnostics::DiagnosticsState::new(
        app_data_dir.join("diagnostics"),
        app
          .state::<runtime_identity::RuntimeIdentity>()
          .workspace_id(),
        reporter.session_id(),
      ));
      crash_report::install_panic_hook(reporter.clone());
      let cleanup = reporter.clone();
      app.manage(reporter);
      if let Err(error) = std::thread::Builder::new()
        .name("startup-cleanup".into())
        .spawn(move || {
          if let Some(result) = journal_cleanup {
            if let Err(error) = result.and_then(|(dir, workspaces, keep)| {
              feedback_diagnostics::retention::clean(&dir, &workspaces, &keep)
                .map_err(|error| error.to_string())
            }) {
              log::warn!("Unable to clean retired workspace diagnostics: {error}");
            }
          }
          if let Err(error) = cleanup.clean_logs() {
            log::warn!("Unable to clean historical logs: {error}");
          }
        })
      {
        log::warn!("Unable to schedule startup cleanup: {error}");
      }

      #[cfg(feature = "crash-test")]
      match std::env::var("PLVS_TEST_PANIC").as_deref() {
        Ok("main") => panic!("PLVS crash-test panic on main thread"),
        Ok("thread") => {
          let _ = std::thread::Builder::new()
            .name("crash-test".into())
            .spawn(|| panic!("PLVS crash-test panic on worker thread"))
            .and_then(|thread| {
              thread
                .join()
                .map_err(|_| std::io::Error::other("crash-test thread panicked"))
            });
        }
        _ => {}
      }
      let agent_control_enabled = hydrated
        .global_preferences
        .get(agent_control::toggle::ENABLED_KEY)
        .and_then(serde_json::Value::as_bool)
        .unwrap_or_else(agent_control::toggle::default_enabled);
      let agent_control = serde_json::json!({
        // `available` is platform support alone. Whether the endpoint is actually open is
        // `enabled`, which the user owns from Settings.
        "available": cfg!(any(target_os = "windows", target_os = "macos", target_os = "linux")),
        "enabled": cfg!(any(target_os = "windows", target_os = "macos", target_os = "linux"))
          && agent_control_enabled,
        "appName": env!("PLVS_APP_NAME"),
        "appVersion": env!("CARGO_PKG_VERSION"),
        "identifier": env!("PLVS_APP_ID"),
        "platform": std::env::consts::OS,
        "windowPositionAvailable": window_state::desktop_position_available(),
        "dockCapabilities": {
          "supported": dock::is_supported_platform(),
          "reserveSpace": dock::is_supported_platform(),
          "aboveFullScreen": cfg!(any(target_os = "windows", target_os = "macos")),
        },
      });
      let mut dock_state: Option<dock::DockStateRecord> =
        serde_json::from_value(hydrated.dock_state)
          .ok()
          .map(dock::DockStateRecord::normalize_for_platform);
      if !dock::is_supported_platform() {
        if let Some(state) = dock_state.as_mut() {
          state.enabled = false;
        }
      }
      #[cfg(not(target_os = "windows"))]
      if let Some(state) = dock_state.as_ref() {
        dock::remember_dock_state(app.handle(), state);
      }
      let global_preferences = serde_json::to_value(&hydrated.global_preferences)
        .map_err(|error| format!("global preference boot snapshot: {error}"))?;
      let multi_instance_persistence = serde_json::json!({
        "itemRevisions": hydrated.library_item_revisions,
        "collectionRevisions": hydrated.library_collection_revisions,
        "globalPreferenceRevisions": hydrated.global_preference_revisions,
      });
      let init_script = initial_state_script(InitialStateValues {
        settings: &settings,
        workspace: &workspace,
        presets: &presets,
        themes: &themes,
        source_mixes: &hydrated.source_mixes,
        dock_state: &dock_state,
        agent_control: &agent_control,
        capture_device_id: &hydrated.capture_device_id,
        global_preferences: &global_preferences,
        multi_instance_persistence: &multi_instance_persistence,
        is_coordinator,
        instance_id: app
          .state::<runtime_identity::RuntimeIdentity>()
          .instance_id(),
        workspace_id: app
          .state::<runtime_identity::RuntimeIdentity>()
          .workspace_id(),
        development_event_fixtures: cfg!(feature = "dev-identity"),
        hardware_display_available: hardware_display::AVAILABLE,
      });

      // Install the broker before any webview can announce its frontend listener.
      // Creating accessories can yield long enough for the main frontend to hydrate.
      if cfg!(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "linux"
      )) && (agent_control_enabled || !is_coordinator)
      {
        agent_control::toggle::start_at_launch(app.handle());
      }

      // windowBounds is a Rust-owned sibling key (not inside plvs:settings) so JS settings
      // writes cannot clobber geometry Rust saves. See window_state::save_window_bounds.
      let saved_bounds = startup_window_bounds(&presets, hydrated.window_bounds);
      let mut boot_dock = dock_state;
      let boot_docked = boot_dock.as_ref().map(|d| d.enabled).unwrap_or(false);
      let initial_decorations = !boot_docked && !startup_window_is_frameless(&settings, &presets);
      let normal_shadow = window_chrome::normal_window_shadow_for_surface_opacity(
        startup_surface_opacity(&settings, &presets),
      );
      app
        .state::<window_chrome::NormalWindowShadow>()
        .store(normal_shadow);
      let window_title = env!("PLVS_APP_NAME");

      let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title(window_title)
        .resizable(true)
        .decorations(initial_decorations)
        .shadow(!boot_docked && normal_shadow)
        .visible(false);
      // Dock accessories take focus when shown on macOS. The strip's next click
      // must activate its control as well as its window (including Hide Toolbar).
      #[cfg(target_os = "macos")]
      let builder = builder
        .accept_first_mouse(true)
        // The Workbench discovers new viewers even when Live is stopped and
        // no viewer is connected. Allow throttling without suspending that loop.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Throttle);
      #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
      let builder = builder.transparent(true);

      let window = builder
        .inner_size(DEFAULT_WINDOW_LOGICAL_WIDTH, DEFAULT_WINDOW_LOGICAL_HEIGHT)
        .initialization_script(&init_script)
        .build()
        .map_err(|e| format!("window build: {e}"))?;

      #[cfg(target_os = "windows")]
      window_chrome::set_native_border(&window, initial_decorations);

      app.manage(dock_accessories::AccessoryInitScript(init_script));

      if boot_docked {
        let d = boot_dock.as_mut().expect("boot_docked requires dock state");
        if let Ok(height) = dock::fitted_height(&window, d.monitor.as_deref(), d.height) {
          d.height = height;
          dock::remember_dock_state(app.handle(), d);
        }
        app
          .state::<dock::DockedFlag>()
          .0
          .store(true, std::sync::atomic::Ordering::Relaxed);
        // Boot: the window was just built in normal form, so a failed Dock
        // restore rolls back to the shadow selected for the current opacity.
        #[cfg(target_os = "macos")]
        if let Some(policy) = d.macos_normal_chrome.filter(|policy| *policy <= 3) {
          macos_dock_window::remember_boot_chrome(&window, policy)?;
        }
        if let Err(e) = dock::apply_dock_form(
          &window,
          d.edge,
          d.monitor.as_deref(),
          d.height,
          normal_shadow,
        ) {
          log::warn!("dock restore failed, falling back to normal bounds: {e}");
          app
            .state::<dock::DockedFlag>()
            .0
            .store(false, std::sync::atomic::Ordering::Relaxed);
          let mut failed = d.clone();
          failed.enabled = false;
          dock::remember_dock_state(window.app_handle(), &failed);
        }
      }
      let restore_normal = !app
        .state::<dock::DockedFlag>()
        .0
        .load(std::sync::atomic::Ordering::Relaxed);
      if restore_normal {
        if let Some(resolved) = resolve_placement(&window, saved_bounds.as_ref()) {
          match apply_resolved_placement(&window, &resolved) {
            Ok(()) => {
              let placement = applied_placement(&resolved, saved_bounds.as_ref());
              if let Err(error) = persist_window_bounds(&window, placement) {
                log::warn!("startup window bounds could not be saved: {error}");
              }
            }
            Err(error) => log::warn!("startup window bounds could not be restored: {error}"),
          }
        }
      }
      #[cfg(target_os = "macos")]
      if !restore_normal {
        let d = boot_dock.as_ref().expect("Dock boot state");
        macos_dock_window::configure(&window, true, d.edge, d.height, d.above_full_screen)?;
        macos_dock_window::present(&window, true, false)?;
      } else {
        let _ = window.show();
      }
      #[cfg(not(target_os = "macos"))]
      let _ = window.show();

      #[cfg(target_os = "macos")]
      {
        macos_dock::recover(app.handle());
        if let Some(mut state) =
          dock::read_dock_state(app.handle()).filter(|state| state.enabled && state.reserve_space)
        {
          state.reserve_space = macos_dock::configure(
            &window,
            true,
            state.edge,
            state.monitor.as_deref(),
            state.height,
            false,
          )
          .unwrap_or(false);
          dock::remember_dock_state(app.handle(), &state);
        }
        macos_dock::watch(app.handle().clone());
      }

      if let Some(generation) = app
        .state::<coordinator::CoordinatorRole>()
        .generation()
        .filter(|_| restore_launch.is_none())
      {
        coordinator::start_restore_reconciliation(
          &prepared.root,
          app
            .state::<runtime_identity::RuntimeIdentity>()
            .workspace_id(),
          &app.state::<coordinator::InstanceRegistry>(),
          isolated_app_data.as_deref(),
          generation,
        );
      }

      {
        let handle = app.handle().clone();
        window.on_window_event(move |event| {
          if matches!(event, tauri::WindowEvent::Destroyed) {
            handle
              .state::<visual_capture::recording::RecordingController>()
              .shutdown_and_wait(Duration::from_secs(2));
            handle
              .state::<agent_control::transport::ServerState>()
              .stop();
          }
        });
      }

      #[cfg(target_os = "windows")]
      appbar::install_window_subclass(&window).map_err(|e| format!("appbar subclass: {e}"))?;

      #[cfg(target_os = "linux")]
      if app
        .state::<dock::DockedFlag>()
        .0
        .load(std::sync::atomic::Ordering::Relaxed)
      {
        if let Some(state) = boot_dock.as_mut() {
          match linux_dock::configure(
            &window,
            state.edge,
            state.height,
            state.reserve_space,
            state.monitor.as_deref(),
          ) {
            Ok(reserved) => state.reserve_space = reserved,
            Err(error) => {
              log::warn!("Dock reservation failed; continuing as overlay: {error}");
              state.reserve_space = false;
              linux_dock::configure(
                &window,
                state.edge,
                state.height,
                false,
                state.monitor.as_deref(),
              )?;
            }
          }
          dock::remember_dock_state(window.app_handle(), state);
        }
      }

      #[cfg(target_os = "windows")]
      if app
        .state::<dock::DockedFlag>()
        .0
        .load(std::sync::atomic::Ordering::Relaxed)
        && boot_dock.as_ref().is_some_and(|d| d.reserve_space)
      {
        if let Some(d) = boot_dock.as_ref() {
          let monitor = d.monitor.as_deref().unwrap_or("primary");
          let lease = app.state::<dock::DockReservationLease>();
          let acquired = lease
            .acquire(&prepared.root, monitor, d.edge)
            .unwrap_or_else(|error| {
              log::warn!("dock reservation lease unavailable: {error}");
              false
            });
          let reservation = acquired
            .then(|| appbar::set_reserved(&window, true, d.edge, d.height))
            .transpose();
          if !acquired || reservation.is_err() {
            lease.release();
            log::warn!("dock reservation is occupied or unavailable; continuing as overlay Dock");
            let mut overlay = d.clone();
            overlay.reserve_space = false;
            dock::remember_dock_state(window.app_handle(), &overlay);
          }
        }
      }

      #[cfg(target_os = "windows")]
      if app
        .state::<dock::DockedFlag>()
        .0
        .load(std::sync::atomic::Ordering::Relaxed)
      {
        if let Some(dock) = boot_dock.as_ref() {
          appbar::set_above_full_screen(&window, dock.above_full_screen)
            .map_err(|e| format!("appbar above full screen: {e}"))?;
        }
        appbar::watch_fullscreen(&window, true)
          .map_err(|e| format!("appbar fullscreen watch: {e}"))?;
      }

      app
        .state::<dock::DockBootReady>()
        .0
        .store(true, std::sync::atomic::Ordering::Release);

      feedback_diagnostics::watch_environment(window.clone());
      #[cfg(target_os = "linux")]
      linux_dock::watch(&window)?;

      // Persist geometry on move/resize, debounced via a dirty flag + short flush thread.
      use std::sync::atomic::{AtomicBool, Ordering};
      use std::sync::Arc as StdArc;
      let dirty = StdArc::new(AtomicBool::new(false));
      {
        let dirty = dirty.clone();
        window.on_window_event(move |event| {
          if matches!(
            event,
            tauri::WindowEvent::Moved(_)
              | tauri::WindowEvent::Resized(_)
              | tauri::WindowEvent::ScaleFactorChanged { .. }
          ) {
            dirty.store(true, Ordering::Relaxed);
          }
        });
      }
      {
        let dirty = dirty.clone();
        let win = window.clone();
        let docked = app.state::<dock::DockedFlag>().0.clone();
        std::thread::Builder::new()
          .name("window-state-flush".into())
          .spawn(move || loop {
            std::thread::sleep(Duration::from_millis(400));
            if dirty.swap(false, Ordering::Relaxed) && !docked.load(Ordering::Relaxed) {
              let window = win.clone();
              let docked = docked.clone();
              // Capture and write on the same thread as explicit Window Control saves.
              if let Err(error) = win.run_on_main_thread(move || {
                if !docked.load(Ordering::Relaxed) {
                  crate::window_state::save_window_bounds(&window);
                }
              }) {
                log::warn!("Could not schedule window bounds save: {error}");
              }
            }
          })
          .map_err(|e| format!("window-state thread: {e}"))?;
      }

      let handle = app.handle().clone();
      std::thread::Builder::new()
        .name("device-watch".into())
        .spawn(move || {
          let mut prev = None;
          loop {
            std::thread::sleep(Duration::from_secs(2));
            if let Ok(list) =
              crate::audio::AudioCapture::list_devices(&crate::audio::AppAudioBackend)
            {
              // Switching the system default output leaves the list untouched but moves
              // Automatic capture to another device, so the observation includes the default.
              let default_output = crate::ipc::commands::read_audio_device_preview("default").ok();
              let observed = (list, default_output);
              if prev.as_ref() != Some(&observed) {
                let list = observed.0.clone();
                prev = Some(observed);
                let _ = handle.emit("device-list-changed", list);
              }
            }
          }
        })
        .map_err(|e| format!("device watch thread: {e}"))?;
      Ok(())
    })
    .build(update_runtime::app_context())
    .expect("error while building tauri application")
    .run(|app, event| {
      if app
        .try_state::<hardware_display::HardwareDisplayState>()
        .is_some_and(|state| state.ensure_idle().is_err())
      {
        match &event {
          tauri::RunEvent::ExitRequested { api, .. } => {
            api.prevent_exit();
            return;
          }
          tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
          } if label == "main" => {
            api.prevent_close();
            return;
          }
          _ => {}
        }
      }

      if let tauri::RunEvent::WindowEvent {
        label,
        event: tauri::WindowEvent::Destroyed,
        ..
      } = &event
      {
        if let Some(state) = app.try_state::<AppState>() {
          state.live.readers.detach_window(label);
        }
        if let Some(session) = app.try_state::<engine::live_history::Session>() {
          session.detach(label);
        }
      }
      if matches!(event, tauri::RunEvent::Exit) {
        if let Some(display) = app.try_state::<hardware_display::HardwareDisplayState>() {
          display.shutdown();
        }
        if let Some(watch) = app.try_state::<coordinator::RuntimeCommandWatch>() {
          watch.stop();
        }
        if let Some(workspace_exit) = app.try_state::<coordinator::WorkbenchExit>() {
          if let Err(error) = workspace_exit.finish(app) {
            log::warn!("Unable to finish individual Workbench exit: {error}");
          }
        }
      }
      #[cfg(target_os = "macos")]
      if matches!(
        event,
        tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
      ) {
        if let Err(error) = macos_dock::stop() {
          log::warn!("Dock exit recovery deferred: {error}");
        }
      }
      #[cfg(target_os = "macos")]
      if let tauri::RunEvent::Reopen {
        has_visible_windows,
        ..
      } = event
      {
        // AppKit also counts the transparent Space probe. Only an actual PLVS
        // WebView can make Reopen mean "open another workbench". Preserve the
        // system's hidden-application visibility veto as well.
        let main_window_visible = app
          .get_webview_window("main")
          .and_then(|window| window.is_visible().ok())
          .unwrap_or(has_visible_windows);
        match macos_reopen_action(has_visible_windows, main_window_visible) {
          MacosReopenAction::OpenAdditionalWorkbench => {
            let context = app.state::<AppLaunchContext>();
            if let Err(error) =
              coordinator::spawn_ordinary_workbench(context.isolated_app_data.as_deref())
            {
              log::warn!("Unable to handle the macOS reopen request: {error}");
            }
          }
          MacosReopenAction::ShowExistingWorkbench => {
            if let Some(window) = app.get_webview_window("main") {
              if app
                .state::<dock::DockedFlag>()
                .0
                .load(std::sync::atomic::Ordering::Relaxed)
              {
                // Resume through React's lifecycle owner, including AX reservation and
                // suspended state, instead of showing a native window behind its back.
                let result = app
                  .state::<persistence::commands::PersistenceRuntime>()
                  .identity_root()
                  .and_then(|root| {
                    let mut nonce = [0_u8; 8];
                    getrandom::fill(&mut nonce).map_err(|error| error.to_string())?;
                    coordinator::RuntimeCommandMailbox::open(&root)?
                      .issue(
                        app
                          .state::<runtime_identity::RuntimeIdentity>()
                          .instance_id(),
                        &format!("reopen-{:016x}", u64::from_ne_bytes(nonce)),
                        "show",
                      )
                      .map(|_| ())
                  });
                if let Err(error) = result {
                  log::warn!("Unable to show the Dock workbench: {error}");
                }
              } else {
                let _ = window.show();
                let _ = window.set_focus();
              }
            }
          }
        }
      }
    });
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  /// Reads the snapshot back the way the webview does: the global's name is part of the
  /// contract, so parse through it rather than around it.
  fn parse_snapshot(script: &str) -> serde_json::Value {
    let body = script
      .strip_prefix("window.__PLVS_INITIAL_STATE__ = ")
      .and_then(|rest| rest.strip_suffix(';'))
      .unwrap_or_else(|| panic!("script does not assign the global the frontend reads: {script}"));
    serde_json::from_str(body).expect("snapshot body is JSON")
  }

  fn dock_record() -> dock::DockStateRecord {
    dock::DockStateRecord {
      macos_normal_chrome: None,
      enabled: true,
      edge: dock::DockEdge::Top,
      monitor: Some("\\\\.\\DISPLAY1".into()),
      reserve_space: true,
      height: 96,
      above_full_screen: true,
    }
  }

  #[test]
  fn macos_reopen_opens_an_additional_workbench_only_while_one_is_visible() {
    assert_eq!(
      macos_reopen_action(true, true),
      MacosReopenAction::OpenAdditionalWorkbench
    );
    assert_eq!(
      macos_reopen_action(true, false),
      MacosReopenAction::ShowExistingWorkbench
    );
    // An ordered window must not override AppKit saying that the app has no visible windows.
    assert_eq!(
      macos_reopen_action(false, true),
      MacosReopenAction::ShowExistingWorkbench
    );
    assert_eq!(
      macos_reopen_action(false, false),
      MacosReopenAction::ShowExistingWorkbench
    );
  }

  #[test]
  fn isolated_desktop_runs_require_an_explicit_absolute_data_root() {
    assert_eq!(test_app_data_root(&[]).unwrap(), None);
    assert!(test_app_data_root(&[TEST_APP_DATA_ROOT_ARG.to_string()]).is_err());
    assert!(test_app_data_root(&[
      TEST_APP_DATA_ROOT_ARG.to_string(),
      "relative-root".to_string(),
    ])
    .is_err());
    let absolute = std::env::temp_dir().join("plvs-isolated-desktop-test");
    assert_eq!(
      test_app_data_root(&[
        TEST_APP_DATA_ROOT_ARG.to_string(),
        absolute.to_string_lossy().into_owned(),
      ])
      .unwrap(),
      Some(absolute)
    );
  }

  #[test]
  fn injects_every_key_the_frontend_reads() {
    let snapshot = parse_snapshot(&initial_state_script(InitialStateValues {
      settings: &json!({}),
      workspace: &json!({}),
      presets: &json!({}),
      themes: &json!({}),
      source_mixes: &json!({}),
      dock_state: &None,
      agent_control: &json!({}),
      capture_device_id: &json!("default"),
      global_preferences: &json!({}),
      multi_instance_persistence: &json!({}),
      is_coordinator: true,
      instance_id: "instance-a",
      workspace_id: "default",
      development_event_fixtures: true,
      hardware_display_available: false,
    }));
    let mut keys: Vec<&String> = snapshot
      .as_object()
      .expect("snapshot is an object")
      .keys()
      .collect();
    keys.sort();
    assert_eq!(
      keys,
      vec![
        "agentControl",
        "captureDeviceId",
        "developmentEventFixtures",
        "dockState",
        "globalPreferences",
        "hardwareDisplayAvailable",
        "instanceId",
        "isCoordinator",
        "multiInstancePersistence",
        "plvs:presets",
        "plvs:settings",
        "plvs:sourceMixes",
        "plvs:themes",
        "plvs:workspace",
        "workspaceId",
      ]
    );
    // `dockState` is spelled twice in Rust: as the literal above and as `dock::DOCK_STATE_KEY`,
    // which is what `store.get` reads -- the injected value *is* that key's value. Nothing else
    // ties the two together, so renaming one alone still compiles and the only symptom is dock
    // state failing to come back at boot.
    assert!(
      keys.iter().any(|key| key.as_str() == dock::DOCK_STATE_KEY),
      "the injected snapshot must carry the key `store.get` reads: {}",
      dock::DOCK_STATE_KEY
    );
  }

  #[test]
  fn passes_each_domain_value_through_unreshaped() {
    let settings = json!({ "referenceLufs": -20, "nested": { "a": [1, 2] } });
    let workspace = json!({ "panelOrder": ["loudness", "spectrum"] });
    let presets = json!({ "list": [{ "id": "p1" }], "activeId": "p1" });
    let themes = json!({ "custom": [] });
    let agent_control = json!({ "available": true, "enabled": false });
    let snapshot = parse_snapshot(&initial_state_script(InitialStateValues {
      settings: &settings,
      workspace: &workspace,
      presets: &presets,
      themes: &themes,
      source_mixes: &json!({}),
      dock_state: &None,
      agent_control: &agent_control,
      capture_device_id: &json!("default"),
      global_preferences: &json!({}),
      multi_instance_persistence: &json!({}),
      is_coordinator: true,
      instance_id: "instance-a",
      workspace_id: "default",
      development_event_fixtures: false,
      hardware_display_available: false,
    }));
    assert_eq!(snapshot["plvs:settings"], settings);
    assert_eq!(snapshot["plvs:workspace"], workspace);
    assert_eq!(snapshot["plvs:presets"], presets);
    assert_eq!(snapshot["plvs:themes"], themes);
    assert_eq!(snapshot["agentControl"], agent_control);
  }

  #[test]
  fn carries_dock_state_under_the_field_names_the_frontend_reads() {
    let snapshot = parse_snapshot(&initial_state_script(InitialStateValues {
      settings: &json!({}),
      workspace: &json!({}),
      presets: &json!({}),
      themes: &json!({}),
      source_mixes: &json!({}),
      dock_state: &Some(dock_record()),
      agent_control: &json!({}),
      capture_device_id: &json!("default"),
      global_preferences: &json!({}),
      multi_instance_persistence: &json!({}),
      is_coordinator: true,
      instance_id: "instance-a",
      workspace_id: "default",
      development_event_fixtures: false,
      hardware_display_available: false,
    }));
    // `normalizeDockState` in hooks/useDockMode.js reads exactly these names, and a mismatch
    // reads as a default rather than an error -- `reserveSpace` even defaults to the opposite.
    assert_eq!(
      snapshot["dockState"],
      json!({
        "enabled": true,
        "edge": "top",
        "monitor": "\\\\.\\DISPLAY1",
        "reserveSpace": true,
        "height": 96,
        "aboveFullScreen": true,
      })
    );
  }
}
