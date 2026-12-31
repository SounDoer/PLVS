mod dock;

use serde::Serialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::ExitCode;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::agent_control::discovery::{
  descriptor_path, instance_descriptor_path, is_process_alive, read_descriptor_at,
  read_instance_descriptor_at, AgentControlDescriptor, DescriptorApp, DiscoveryError,
  DiscoveryErrorKind,
};
use crate::agent_control::protocol::JsonRpcRequest;
use crate::cli_contract::CLI_SCHEMA_VERSION;

const MAX_SAFE_REVISION: u64 = 9_007_199_254_740_991;
// Keep in sync with MAX_PACK_BYTES in src/transfer/packV2.js.
const MAX_LIBRARY_PACK_BYTES: usize = 2 * 1024 * 1024;
static REQUEST_SEQUENCE: AtomicU64 = AtomicU64::new(1);

pub fn is_command(command: &str) -> bool {
  crate::cli_manifest::command_families("runningApp").contains(&command)
}

fn is_private_command_for_build(
  command: &str,
  development_identity: bool,
  debug_build: bool,
) -> bool {
  (development_identity || debug_build) && command == "dev"
}

pub fn is_private_command(command: &str) -> bool {
  is_private_command_for_build(
    command,
    cfg!(feature = "dev-identity"),
    cfg!(debug_assertions),
  )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ControlCommand {
  Help,
  FamilyHelp(String),
  Text(Box<ControlCommand>),
  Capabilities,
  Inspect,
  UiInspect,
  UiShowSettings {
    section: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UiShowPanelSettings {
    panel_id: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UiShowThemeEditor {
    mode: String,
    theme_id: Option<String>,
    page: Option<String>,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UiShowLoudnessProfileEditor {
    mode: String,
    profile_id: Option<String>,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UiShowFeedback {
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UiShowToolbarMenu {
    menu: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UiShowDockToolbar {
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UiShowNamed {
    method: String,
    field: Option<(String, String)>,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UiQuickTour {
    action: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UiTargets,
  NamedParams {
    method: String,
    params: Value,
  },
  UiLocate {
    target: String,
  },
  PointerMove {
    target: String,
    duration_ms: Option<u64>,
    expected_revision: u64,
  },
  Paced {
    inner: Box<ControlCommand>,
    steps: u64,
    duration_ms: u64,
  },
  PanelGesture {
    method: String,
    panel_id: String,
    duration_ms: Option<u64>,
    expected_revision: u64,
  },
  UiDecide {
    surface_id: String,
    choice: String,
    expected_revision: u64,
    expected_ui_generation: u64,
    dry_run: bool,
  },
  UiClose {
    surface_id: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  TrayInspect,
  TrayAction {
    action: String,
    item: Option<String>,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  WindowInspect,
  WindowResize {
    width: u64,
    height: u64,
    expected_revision: u64,
  },
  WindowMove {
    monitor: String,
    x: u64,
    y: u64,
    expected_revision: u64,
  },
  WindowVisibility {
    method: String,
    expected_revision: u64,
  },
  WorkbenchLifecycle {
    method: String,
    expected_revision: u64,
  },
  UpdateInspect,
  UpdateCheck {
    expected_revision: u64,
  },
  UpdateShowDetails {
    version: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  UpdateInstall {
    version: String,
    expected_revision: u64,
  },
  UiCancel {
    surface_id: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  EditorDraftRead {
    method: String,
    kind: String,
    surface_id: Option<String>,
  },
  EditorDraftMutation {
    method: String,
    kind: String,
    surface_id: String,
    input: Option<String>,
    decision_surface_id: Option<String>,
    expected_revision: u64,
    expected_ui_generation: u64,
    expected_draft_generation: u64,
  },
  DevFixtureEstablish {
    name: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  DevFixtureReset {
    fixture_id: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  DevPerformanceInspect,
  DevPerformanceStall {
    milliseconds: u64,
  },
  DevUpdatePreferences {
    surface_id: String,
    auto_check: bool,
    auto_download: bool,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  DevUpdateOpen {
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  DevUpdateConfirm {
    surface_id: String,
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  DevUpdateQuit {
    expected_revision: u64,
    expected_ui_generation: u64,
  },
  MeasurementRead {
    method: String,
  },
  MeasurementSpectrum {
    panel_id: String,
    resolution: Option<String>,
  },
  MeasurementWait {
    after_generation: u64,
    after_sequence: Option<u64>,
    timeout_ms: u64,
  },
  MeasurementWaitUntil {
    input: String,
    timeout_ms: u64,
  },
  ViewRead {
    method: String,
  },
  ViewMutation {
    method: String,
    input: Option<String>,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  ModuleList,
  ModuleDescribe {
    module_id: String,
  },
  PanelDescribe {
    panel_id: String,
  },
  WorkspaceApply {
    input: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  WorkspaceReset {
    expected_revision: u64,
    dry_run: bool,
  },
  PanelUpdate {
    panel_id: String,
    input: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  PanelReset {
    panel_id: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  AxisDescribe,
  AxisInspect,
  AxisSharedUpdate {
    kind: String,
    input: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  AxisSharedReset {
    kind: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  AxisPanelUpdate {
    panel_id: String,
    kind: String,
    input: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  AxisPanelReset {
    panel_id: String,
    kind: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  PresetList,
  PresetDescribe {
    preset_id: String,
  },
  PresetSave {
    name: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  PresetUpdate {
    preset_id: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  PresetApply {
    preset_id: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  PresetRename {
    preset_id: String,
    name: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  PresetDelete {
    preset_id: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  PresetReorder {
    input: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  LibraryList {
    family: String,
  },
  LibraryExport {
    family: String,
    /// None exports the whole library.
    ids: Option<Vec<String>>,
    out: Option<String>,
  },
  LibraryImport {
    family: String,
    input: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  ThemeRead {
    method: String,
    theme_id: Option<String>,
  },
  ThemeMutation {
    method: String,
    theme_id: Option<String>,
    name: Option<String>,
    input: Option<String>,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  LoudnessProfileDescribe {
    profile_id: String,
  },
  LoudnessProfileMutation {
    method: String,
    profile_id: Option<String>,
    name: Option<String>,
    input: Option<String>,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  ConfigExport {
    out: Option<String>,
  },
  ConfigReset {
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  ConfigImport {
    input: String,
    expected_revision: Option<u64>,
    dry_run: bool,
  },
  SettingsDescribe,
  SettingsInspect,
  DeviceRead {
    method: String,
  },
  MixCommand {
    method: String,
    params: Value,
  },
  DeviceSelect {
    device_id: String,
    expected_revision: Option<u64>,
    expected_generation: Option<u64>,
    allow_measurement_restart: bool,
    dry_run: bool,
  },
  TransportInspect,
  TransportBatch {
    action: String,
    input: Option<String>,
    item_id: Option<u64>,
    track_index: Option<u32>,
    expected_revision: Option<u64>,
  },
  TransportStatisticsExport {
    input: String,
    out: String,
  },
  TransportFileWait {
    session_id: String,
    run_id: u64,
    timeout_ms: u64,
  },
  TransportReport {
    session_id: String,
    out: Option<String>,
    report_format: Option<String>,
  },
  TransportMutation {
    method: String,
    target_key: Option<String>,
    target: Option<String>,
    expected_revision: Option<u64>,
    allow_stop_file_analysis: bool,
    track_index: Option<u32>,
    dry_run: bool,
  },
  DockRead {
    method: String,
  },
  DockCommand(dock::DockMutation),
  VisualDescribe,
  VisualScreenshot {
    target: String,
    panel_id: Option<String>,
    target_id: Option<String>,
    expected_revision: Option<u64>,
    expected_ui_generation: Option<u64>,
    out: String,
  },
  VisualRecordingStart {
    target: String,
    audio: Option<String>,
    cursor: String,
    indicator: String,
    fps: u32,
    max_duration_seconds: u32,
    expected_revision: Option<u64>,
  },
  VisualRecordingInspect {
    recording_id: String,
  },
  VisualRecordingWait {
    recording_id: String,
    timeout_ms: u64,
    out: Option<String>,
  },
  VisualRecordingStop {
    recording_id: String,
    out: Option<String>,
  },
  SettingsUpdate {
    input: String,
    expected_revision: Option<u64>,
    allow_measurement_restart: bool,
    dry_run: bool,
  },
  Wait {
    after_revision: u64,
    timeout_ms: u64,
  },
}

/// Commands whose change can be applied in evenly spaced steps for a recording.
fn is_paced_command(args: &[String]) -> bool {
  let words: Vec<&str> = args.iter().take(3).map(String::as_str).collect();
  matches!(
    words.as_slice(),
    ["axis", "shared", "update"]
      | ["axis", "panel", "update"]
      | ["panel", "update", ..]
      | ["transport", "snapshot", "select"]
  )
}

/// Takes `--steps` and `--duration-ms` off a paced command, parses the rest as usual and wraps it.
fn parse_paced_args(args: &[String]) -> Result<Option<ControlCommand>, String> {
  if !is_paced_command(args)
    || !args
      .iter()
      .any(|arg| arg == "--steps" || arg == "--duration-ms")
  {
    return Ok(None);
  }
  let mut rest = Vec::new();
  let mut steps = None;
  let mut duration_ms = None;
  let mut index = 0;
  while index < args.len() {
    match args[index].as_str() {
      "--steps" if steps.is_none() => {
        steps = Some(
          args
            .get(index + 1)
            .and_then(|raw| raw.parse::<u64>().ok())
            .filter(|value| (2..=60).contains(value))
            .ok_or_else(|| "The --steps value must be an integer from 2 to 60.".to_string())?,
        );
        index += 2;
      }
      "--duration-ms" if duration_ms.is_none() => {
        duration_ms = Some(
          args
            .get(index + 1)
            .and_then(|raw| raw.parse::<u64>().ok())
            .filter(|value| *value <= 10_000)
            .ok_or_else(|| {
              "The --duration-ms value must be an integer from 0 to 10000.".to_string()
            })?,
        );
        index += 2;
      }
      value => {
        rest.push(value.to_string());
        index += 1;
      }
    }
  }
  let steps = steps.ok_or_else(|| "--duration-ms requires --steps.".to_string())?;
  if rest.iter().any(|arg| arg == "--dry-run") {
    return Err("--steps cannot be combined with --dry-run.".to_string());
  }
  Ok(Some(ControlCommand::Paced {
    inner: Box::new(parse_control_args(&rest)?),
    steps,
    duration_ms: duration_ms.unwrap_or(0),
  }))
}

pub fn parse_control_args(args: &[String]) -> Result<ControlCommand, String> {
  if let Some(command) = parse_paced_args(args)? {
    return Ok(command);
  }
  if args.iter().any(|argument| argument == "--format") {
    return parse_text_control_args(args);
  }
  match args {
    [command, rest @ ..] if is_private_command(command) => return parse_development_args(rest),
    [flag] if is_help(flag) => return Ok(ControlCommand::Help),
    [command, rest @ ..]
      if is_command(command) && rest.iter().any(|argument| is_help(argument)) =>
    {
      return Ok(ControlCommand::FamilyHelp(command.clone()));
    }
    [command, flag] if (command == "capabilities" || command == "inspect") && flag == "--json" => {
      return Ok(if command == "capabilities" {
        ControlCommand::Capabilities
      } else {
        ControlCommand::Inspect
      });
    }
    [command, ..] if command == "capabilities" || command == "inspect" => {
      return Err(format!("The {command} command requires --json."));
    }
    [command, rest @ ..] if command == "workspace" => return parse_workspace_args(rest),
    [command, rest @ ..] if command == "ui" => return parse_ui_args(rest),
    [command, rest @ ..] if command == "tray" => return parse_tray_args(rest),
    [command, rest @ ..] if command == "window" => return parse_window_args(rest),
    [command, rest @ ..] if command == "workbench" => return parse_workbench_args(rest),
    [command, rest @ ..] if command == "update" => return parse_update_args(rest),
    [command, rest @ ..] if command == "pointer" => return parse_pointer_args(rest),
    [command, rest @ ..] if command == "editor-draft" => return parse_editor_draft_args(rest),
    [command, rest @ ..] if command == "measurement" => return parse_measurement_args(rest),
    [command, rest @ ..] if command == "view" => return parse_view_args(rest),
    [command, rest @ ..] if command == "module" => return parse_module_args(rest),
    [family, action, ..]
      if matches!(family.as_str(), "display" | "desktop" | "firmware")
        || (family == "panel"
          && matches!(
            action.as_str(),
            "rename" | "reset-title" | "add" | "confirm-placement"
          )) =>
    {
      return parse_required_options(args)
    }
    [family] if matches!(family.as_str(), "display" | "desktop" | "firmware") => {
      return Ok(ControlCommand::FamilyHelp(family.clone()))
    }
    [command, rest @ ..] if command == "panel" => return parse_panel_args(rest),
    [command, rest @ ..] if command == "axis" => return parse_axis_args(rest),
    [command, rest @ ..] if command == "preset" => return parse_preset_args(rest),
    [command, rest @ ..] if command == "theme" => return parse_theme_args(rest),
    [command, rest @ ..] if command == "loudness-profile" => {
      return parse_loudness_profile_args(rest)
    }
    [command, rest @ ..] if command == "config" => return parse_config_args(rest),
    [command, rest @ ..] if command == "settings" => return parse_settings_args(rest),
    [command, rest @ ..] if command == "transport" => return parse_transport_args(rest),
    [command, rest @ ..] if command == "device" => return parse_device_args(rest),
    [command, rest @ ..] if command == "mix" => return parse_mix_args(rest),
    [command, rest @ ..] if command == "dock" => return dock::parse_args(rest),
    [command, rest @ ..] if command == "visual" => return parse_visual_args(rest),
    [command, rest @ ..] if command == "wait" => return parse_wait_args(rest),
    [command, ..] => return Err(format!("Unknown control command: {command}")),
    [] => {}
  }
  Err("Usage: plvs-cli <capabilities|inspect|ui|tray|window|update|pointer|editor-draft|measurement|view|wait|module|workspace|panel|axis|preset|theme|loudness-profile|config|settings|transport|device|dock|visual> ...".to_string())
}

fn parse_development_args(args: &[String]) -> Result<ControlCommand, String> {
  match args.first().map(String::as_str) {
    Some("fixture") => parse_development_fixture_args(args),
    Some("performance") => parse_development_performance_args(&args[1..]),
    Some("update") => parse_development_update_args(&args[1..]),
    _ => Err("Development command is invalid.".to_string()),
  }
}

fn parse_development_update_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Development update command is invalid.";
  let operation = args
    .first()
    .map(String::as_str)
    .ok_or_else(|| USAGE.to_string())?;
  if !matches!(operation, "preferences" | "open" | "confirm" | "quit") {
    return Err(USAGE.to_string());
  }
  let mut surface_id = None;
  let mut auto_check = None;
  let mut auto_download = None;
  let mut expected_revision = None;
  let mut expected_ui_generation = None;
  let mut json = false;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--surface-id" if surface_id.is_none() => {
        surface_id = args.get(index + 1).cloned();
        index += 2;
      }
      "--auto-check" if auto_check.is_none() => {
        auto_check = Some(parse_development_bool(args.get(index + 1), "--auto-check")?);
        index += 2;
      }
      "--auto-download" if auto_download.is_none() => {
        auto_download = Some(parse_development_bool(
          args.get(index + 1),
          "--auto-download",
        )?);
        index += 2;
      }
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          args.get(index + 1),
          "--expected-revision",
        )?);
        index += 2;
      }
      "--expected-ui-generation" if expected_ui_generation.is_none() => {
        expected_ui_generation = Some(parse_ui_safe_integer(
          args.get(index + 1),
          "--expected-ui-generation",
        )?);
        index += 2;
      }
      "--json" if !json => {
        json = true;
        index += 1;
      }
      _ => return Err(USAGE.to_string()),
    }
  }
  if !json {
    return Err("Development update actions require --json.".to_string());
  }
  let expected_revision = expected_revision
    .ok_or_else(|| "Development update actions require --expected-revision.".to_string())?;
  let expected_ui_generation = expected_ui_generation
    .ok_or_else(|| "Development update actions require --expected-ui-generation.".to_string())?;
  let require_surface = || {
    let value = surface_id.clone().ok_or_else(|| USAGE.to_string())?;
    if !value.starts_with("ui-") {
      return Err(USAGE.to_string());
    }
    Ok(value)
  };
  match operation {
    "preferences" => {
      let auto_check = auto_check.ok_or_else(|| USAGE.to_string())?;
      let auto_download = auto_download.ok_or_else(|| USAGE.to_string())?;
      if auto_download && !auto_check {
        return Err("Automatic update downloads require automatic checks.".to_string());
      }
      Ok(ControlCommand::DevUpdatePreferences {
        surface_id: require_surface()?,
        auto_check,
        auto_download,
        expected_revision,
        expected_ui_generation,
      })
    }
    "open" if surface_id.is_none() && auto_check.is_none() && auto_download.is_none() => {
      Ok(ControlCommand::DevUpdateOpen {
        expected_revision,
        expected_ui_generation,
      })
    }
    "confirm" if auto_check.is_none() && auto_download.is_none() => {
      Ok(ControlCommand::DevUpdateConfirm {
        surface_id: require_surface()?,
        expected_revision,
        expected_ui_generation,
      })
    }
    "quit" if surface_id.is_none() && auto_check.is_none() && auto_download.is_none() => {
      Ok(ControlCommand::DevUpdateQuit {
        expected_revision,
        expected_ui_generation,
      })
    }
    _ => Err(USAGE.to_string()),
  }
}

fn parse_development_bool(raw: Option<&String>, option: &str) -> Result<bool, String> {
  match raw.map(String::as_str) {
    Some("true") => Ok(true),
    Some("false") => Ok(false),
    _ => Err(format!("The {option} value must be true or false.")),
  }
}

fn parse_development_performance_args(args: &[String]) -> Result<ControlCommand, String> {
  match args {
    [operation, json] if operation == "inspect" && json == "--json" => {
      Ok(ControlCommand::DevPerformanceInspect)
    }
    [operation, milliseconds, json] if operation == "stall" && json == "--json" => {
      let milliseconds = milliseconds.parse::<u64>().map_err(|_| {
        "Development performance stall must be an integer from 100 to 30000 ms.".to_string()
      })?;
      if !(100..=30_000).contains(&milliseconds) {
        return Err(
          "Development performance stall must be an integer from 100 to 30000 ms.".to_string(),
        );
      }
      Ok(ControlCommand::DevPerformanceStall { milliseconds })
    }
    _ => Err("Development performance command is invalid.".to_string()),
  }
}

fn parse_editor_draft_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|argument| is_help(argument)) {
    return Ok(ControlCommand::FamilyHelp("editor-draft".to_string()));
  }
  let read = match args {
    [action, kind, json] if action == "describe" && json == "--json" => {
      Some((action.as_str(), kind.clone(), None))
    }
    [action, kind, surface_id, json] if action == "inspect" && json == "--json" => {
      Some((action.as_str(), kind.clone(), Some(surface_id.clone())))
    }
    _ => None,
  };
  if let Some((action, kind, surface_id)) = read {
    if !matches!(
      kind.as_str(),
      "theme" | "loudness-profile" | "feedback" | "welcome" | "mix"
    ) {
      return Err("Editor draft kind is unavailable for this command.".to_string());
    }
    if surface_id
      .as_ref()
      .is_some_and(|value| !valid_editor_surface_id(value))
    {
      return Err("Editor draft surface ID is invalid.".to_string());
    }
    return Ok(ControlCommand::EditorDraftRead {
      method: format!("editorDraft.{action}"),
      kind,
      surface_id,
    });
  }

  let action = args
    .first()
    .filter(|action| {
      matches!(
        action.as_str(),
        "patch" | "undo" | "redo" | "discard" | "save"
      )
    })
    .ok_or_else(|| "Editor draft command is invalid.".to_string())?;
  let mut positionals = Vec::new();
  let mut decision_surface_id = None;
  let mut expected_revision = None;
  let mut expected_ui_generation = None;
  let mut expected_draft_generation = None;
  let mut json = false;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--decision-surface-id" if decision_surface_id.is_none() => {
        decision_surface_id = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --decision-surface-id.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          args.get(index + 1),
          "--expected-revision",
        )?);
        index += 2;
      }
      "--expected-ui-generation" if expected_ui_generation.is_none() => {
        expected_ui_generation = Some(parse_ui_safe_integer(
          args.get(index + 1),
          "--expected-ui-generation",
        )?);
        index += 2;
      }
      "--expected-draft-generation" if expected_draft_generation.is_none() => {
        expected_draft_generation = Some(parse_ui_safe_integer(
          args.get(index + 1),
          "--expected-draft-generation",
        )?);
        index += 2;
      }
      "--json" if !json => {
        json = true;
        index += 1;
      }
      value if value.starts_with("--") => {
        return Err(format!("Unknown or duplicate option: {value}"))
      }
      value => {
        positionals.push(value.to_string());
        index += 1;
      }
    }
  }
  if !json {
    return Err("Editor draft mutations require --json.".to_string());
  }
  let expected_revision = expected_revision
    .ok_or_else(|| "Editor draft mutations require --expected-revision.".to_string())?;
  let expected_ui_generation = expected_ui_generation
    .ok_or_else(|| "Editor draft mutations require --expected-ui-generation.".to_string())?;
  let expected_draft_generation = expected_draft_generation
    .ok_or_else(|| "Editor draft mutations require --expected-draft-generation.".to_string())?;
  let expected_positionals = if action == "patch" { 3 } else { 2 };
  if positionals.len() != expected_positionals {
    return Err("Editor draft mutation positionals are invalid.".to_string());
  }
  let kind = positionals.remove(0);
  if !(matches!(kind.as_str(), "theme" | "loudness-profile")
    || (matches!(kind.as_str(), "feedback" | "welcome") && action == "patch")
    || (kind == "mix" && matches!(action.as_str(), "patch" | "save")))
  {
    return Err("Editor draft kind is unavailable for this command.".to_string());
  }
  if matches!(action.as_str(), "undo" | "redo") && kind != "theme" {
    return Err("Editor draft history is available only for theme.".to_string());
  }
  let surface_id = positionals.remove(0);
  if !valid_editor_surface_id(&surface_id)
    || decision_surface_id
      .as_ref()
      .is_some_and(|value| !valid_editor_surface_id(value))
  {
    return Err("Editor draft surface ID is invalid.".to_string());
  }
  if (action == "discard") != decision_surface_id.is_some() {
    return Err("Only discard requires --decision-surface-id.".to_string());
  }
  Ok(ControlCommand::EditorDraftMutation {
    method: format!("editorDraft.{action}"),
    kind,
    surface_id,
    input: (action == "patch").then(|| positionals.remove(0)),
    decision_surface_id,
    expected_revision,
    expected_ui_generation,
    expected_draft_generation,
  })
}

fn parse_mix_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Usage: plvs-cli mix <list|rename|delete> ... --json";
  let Some((action, rest)) = args.split_first() else {
    return Err(USAGE.into());
  };
  if action == "list" && rest == ["--json"] {
    return Ok(ControlCommand::MixCommand {
      method: "mix.list".into(),
      params: serde_json::json!({}),
    });
  }
  if !matches!(action.as_str(), "rename" | "delete") {
    return Err(USAGE.into());
  }
  let mut positionals = Vec::new();
  let mut revision = None;
  let mut json = false;
  let mut dry_run = false;
  let mut remaining = rest.iter();
  while let Some(argument) = remaining.next() {
    match argument.as_str() {
      "--json" if !json => json = true,
      "--dry-run" if !dry_run => dry_run = true,
      "--expected-revision" if revision.is_none() => {
        revision = Some(parse_ui_safe_integer(remaining.next(), argument)?);
      }
      value if value.starts_with("--") => {
        return Err(format!("Unknown or duplicate option: {value}"))
      }
      value => positionals.push(value),
    }
  }
  let expected_revision = revision.ok_or("Mix changes require --expected-revision.")?;
  let params = match (action.as_str(), positionals.as_slice(), json) {
    ("rename", [id, name], true) if !id.is_empty() && !name.trim().is_empty() => {
      serde_json::json!({ "mixId": id, "name": name, "expectedRevision": expected_revision, "dryRun": dry_run })
    }
    ("delete", [id], true) if !id.is_empty() => {
      serde_json::json!({ "mixId": id, "expectedRevision": expected_revision, "dryRun": dry_run })
    }
    _ => return Err(USAGE.into()),
  };
  Ok(ControlCommand::MixCommand {
    method: format!("mix.{action}"),
    params,
  })
}

fn valid_editor_surface_id(value: &str) -> bool {
  value.starts_with("ui-")
    && (19..=63).contains(&value.len())
    && value.chars().skip(3).all(|character| {
      character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-'
    })
}

fn parse_development_fixture_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Development fixture command is invalid.";
  let (operation, value, rest) = match args {
    [fixture, operation, value, rest @ ..]
      if fixture == "fixture" && matches!(operation.as_str(), "establish" | "reset") =>
    {
      (operation.as_str(), value.clone(), rest)
    }
    _ => return Err(USAGE.to_string()),
  };
  let mut expected_revision = None;
  let mut expected_ui_generation = None;
  let mut json = false;
  let mut index = 0;
  while index < rest.len() {
    match rest[index].as_str() {
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          rest.get(index + 1),
          "--expected-revision",
        )?);
        index += 2;
      }
      "--expected-ui-generation" if expected_ui_generation.is_none() => {
        expected_ui_generation = Some(parse_ui_safe_integer(
          rest.get(index + 1),
          "--expected-ui-generation",
        )?);
        index += 2;
      }
      "--json" if !json => {
        json = true;
        index += 1;
      }
      _ => return Err(USAGE.to_string()),
    }
  }
  if !json {
    return Err("Development fixture actions require --json.".to_string());
  }
  let expected_revision = expected_revision
    .ok_or_else(|| "Development fixture actions require --expected-revision.".to_string())?;
  let expected_ui_generation = expected_ui_generation
    .ok_or_else(|| "Development fixture actions require --expected-ui-generation.".to_string())?;
  if operation == "establish" {
    if !matches!(
      value.as_str(),
      "update.available"
        | "status.layout"
        | "status.summary"
        | "status.details"
        | "status.capture-failed"
        | "status.speaker-layout"
        | "status.update"
        | "status.update-ready"
        | "status.update-failed"
        | "update-preferences.pending"
        | "import-review.pending"
        | "import-complete.pending"
        | "import-complete.multiple"
        | "library-export.pending"
        | "crash-report.pending"
        | "close-confirmation.requested"
        | "library-conflict.pending"
        | "tutorial.update-available"
    ) {
      return Err("Unknown development event fixture.".to_string());
    }
    return Ok(ControlCommand::DevFixtureEstablish {
      name: value,
      expected_revision,
      expected_ui_generation,
    });
  }
  let fixture_suffix = value.strip_prefix("fixture-");
  if !fixture_suffix.is_some_and(|suffix| {
    (16..=60).contains(&suffix.len())
      && suffix
        .bytes()
        .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
  }) {
    return Err("The development fixture ID is invalid.".to_string());
  }
  Ok(ControlCommand::DevFixtureReset {
    fixture_id: value,
    expected_revision,
    expected_ui_generation,
  })
}

fn parse_ui_safe_integer(raw: Option<&String>, option: &str) -> Result<u64, String> {
  let raw = raw.ok_or_else(|| format!("Missing value for {option}."))?;
  let value = raw
    .parse::<u64>()
    .map_err(|_| format!("The {option} value must be a non-negative safe integer."))?;
  if value > MAX_SAFE_REVISION {
    return Err(format!(
      "The {option} value must be a non-negative safe integer."
    ));
  }
  Ok(value)
}

fn parse_ui_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Usage:\n  plvs-cli ui inspect <--json|--format text>\n  plvs-cli ui show settings --section <section> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show panel-settings --panel-id <id> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show theme-editor --mode <create|edit|customize|duplicate> [--theme-id <id>] [--page <core|palettes|advanced>] --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show loudness-profile-editor --mode <create|edit> [--profile-id <id>] --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show feedback --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show toolbar-menu --menu <sources|loudness-profile|panels|views|presets|status> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show dock-toolbar --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show panel-help --panel-id <id> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show panel-fullscreen --panel-id <id> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show add-panel --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show source-group --group <channels|mixes|output|input|applications> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui show dropdown --control <target-id> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui quick-tour <start|next|back> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui action --target <target-id> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui scroll --target <target-id> [--axis <x|y>] (--to <top|bottom|left|right> | --by <px> | --percent <0..100>) [--duration-ms <0..3000>] --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui reveal --target <target-id> [--duration-ms <0..3000>] --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui targets --json\n  plvs-cli ui locate --target <target-id> --json\n  plvs-cli ui decide --surface-id <surface-id> --choice <id> --expected-revision <n> --expected-ui-generation <n> --json [--dry-run]\n  plvs-cli ui close <surface-id> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli ui cancel <surface-id> --expected-revision <n> --expected-ui-generation <n> --json";
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::FamilyHelp("ui".to_string()));
  }
  if args == ["inspect", "--json"] {
    return Ok(ControlCommand::UiInspect);
  }
  if args == ["targets", "--json"] {
    return Ok(ControlCommand::UiTargets);
  }
  if let [locate, flag, target, json] = args {
    if locate == "locate" && flag == "--target" && json == "--json" {
      return Ok(ControlCommand::UiLocate {
        target: target.clone(),
      });
    }
  }
  let (kind, mut index) = match args {
    [show, target, ..] if show == "show" && target == "settings" => ("settings", 2),
    [show, target, ..] if show == "show" && target == "panel-settings" => ("panel-settings", 2),
    [show, target, ..] if show == "show" && target == "theme-editor" => ("theme-editor", 2),
    [show, target, ..] if show == "show" && target == "loudness-profile-editor" => {
      ("loudness-profile-editor", 2)
    }
    [show, target, ..] if show == "show" && target == "feedback" => ("feedback", 2),
    [show, target, ..] if show == "show" && target == "toolbar-menu" => ("toolbar-menu", 2),
    [show, target, ..] if show == "show" && target == "dock-toolbar" => ("dock-toolbar", 2),
    [show, target, ..] if show == "show" && target == "panel-help" => ("panel-help", 2),
    [show, target, ..] if show == "show" && target == "panel-fullscreen" => ("panel-fullscreen", 2),
    [show, target, ..] if show == "show" && target == "add-panel" => ("add-panel", 2),
    [show, target, ..] if show == "show" && target == "source-group" => ("source-group", 2),
    [show, target, ..] if show == "show" && target == "dropdown" => ("dropdown", 2),
    [tour, action, ..]
      if tour == "quick-tour" && matches!(action.as_str(), "start" | "next" | "back") =>
    {
      ("quick-tour", 2)
    }
    [action, ..] if matches!(action.as_str(), "scroll" | "reveal") => (action.as_str(), 1),
    [action, ..] if action == "action" => ("action", 1),
    [decide, ..] if decide == "decide" => ("decide", 1),
    [close, ..] if close == "close" => ("close", 1),
    [cancel, ..] if cancel == "cancel" => ("cancel", 1),
    _ => return Err(USAGE.to_string()),
  };
  let mut section = None;
  let mut panel_id = None;
  let mut surface_id = None;
  let mut choice = None;
  let mut dry_run = false;
  let mut mode = None;
  let mut theme_id = None;
  let mut profile_id = None;
  let mut page = None;
  let mut menu = None;
  let mut group = None;
  let mut control = None;
  let mut scroll = Map::new();
  let mut expected_revision = None;
  let mut expected_ui_generation = None;
  let mut json = false;
  while index < args.len() {
    let option = args[index].as_str();
    match option {
      "--json" if !json => {
        json = true;
        index += 1;
      }
      "--surface-id" if kind == "decide" && surface_id.is_none() => {
        surface_id = Some(
          args
            .get(index + 1)
            .ok_or("Missing value for --surface-id.")?
            .clone(),
        );
        index += 2;
      }
      "--choice" if kind == "decide" && choice.is_none() => {
        choice = Some(
          args
            .get(index + 1)
            .ok_or("Missing value for --choice.")?
            .clone(),
        );
        index += 2;
      }
      "--dry-run" if kind == "decide" && !dry_run => {
        dry_run = true;
        index += 1;
      }
      "--section" if kind == "settings" && section.is_none() => {
        section = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --section.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--panel-id"
        if matches!(kind, "panel-settings" | "panel-help" | "panel-fullscreen")
          && panel_id.is_none() =>
      {
        panel_id = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --panel-id.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--mode" if matches!(kind, "theme-editor" | "loudness-profile-editor") && mode.is_none() => {
        mode = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --mode.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--theme-id" if kind == "theme-editor" && theme_id.is_none() => {
        theme_id = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --theme-id.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--profile-id" if kind == "loudness-profile-editor" && profile_id.is_none() => {
        profile_id = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --profile-id.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--group" if kind == "source-group" && group.is_none() => {
        group = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --group.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--control" if kind == "dropdown" && control.is_none() => {
        control = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --control.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--duration-ms"
        if matches!(kind, "scroll" | "reveal") && !scroll.contains_key("durationMs") =>
      {
        let duration = parse_ui_safe_integer(args.get(index + 1), option)?;
        if duration > 3000 {
          return Err("Duration must be 0 to 3000 ms.".into());
        }
        scroll.insert("durationMs".into(), duration.into());
        index += 2;
      }
      "--axis" if kind == "scroll" && !scroll.contains_key("axis") => {
        let axis = args.get(index + 1).ok_or("Missing scroll axis.")?;
        if !matches!(axis.as_str(), "x" | "y") {
          return Err("Expected x or y.".into());
        }
        scroll.insert("axis".into(), Value::String(axis.clone()));
        index += 2;
      }
      "--to" | "--by" | "--percent" if kind == "scroll" => {
        if scroll
          .keys()
          .any(|key| matches!(key.as_str(), "to" | "by" | "percent"))
        {
          return Err("Choose exactly one scroll destination.".into());
        }
        let raw = args.get(index + 1).ok_or("Missing scroll destination.")?;
        let value = match option {
          "--to" if matches!(raw.as_str(), "top" | "bottom" | "left" | "right") => {
            Value::String(raw.clone())
          }
          "--by" => raw
            .parse::<i32>()
            .map_err(|_| "Expected an integer CSS pixel offset.")?
            .into(),
          "--percent" => raw
            .parse::<u8>()
            .ok()
            .filter(|v| *v <= 100)
            .ok_or("Expected an integer from 0 to 100.")?
            .into(),
          _ => return Err("Expected top, bottom, left or right.".into()),
        };
        scroll.insert(option[2..].into(), value);
        index += 2;
      }
      "--target" if matches!(kind, "action" | "scroll" | "reveal") && control.is_none() => {
        control = Some(
          args
            .get(index + 1)
            .ok_or("Missing value for --target.")?
            .clone(),
        );
        index += 2;
      }
      "--menu" if kind == "toolbar-menu" && menu.is_none() => {
        menu = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --menu.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--page" if kind == "theme-editor" && page.is_none() => {
        page = Some(
          args
            .get(index + 1)
            .ok_or_else(|| "Missing value for --page.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          args.get(index + 1),
          "--expected-revision",
        )?);
        index += 2;
      }
      "--expected-ui-generation" if expected_ui_generation.is_none() => {
        expected_ui_generation = Some(parse_ui_safe_integer(
          args.get(index + 1),
          "--expected-ui-generation",
        )?);
        index += 2;
      }
      value
        if matches!(kind, "close" | "cancel")
          && !value.starts_with("--")
          && surface_id.is_none() =>
      {
        surface_id = Some(value.to_string());
        index += 1;
      }
      value if value.starts_with("--") => {
        return Err(format!("Unknown or duplicate option: {value}"))
      }
      value => return Err(format!("Unexpected argument: {value}")),
    }
  }
  if !json {
    return Err("UI navigation actions require --json.".to_string());
  }
  let expected_revision = expected_revision
    .ok_or_else(|| "UI navigation actions require --expected-revision.".to_string())?;
  let expected_ui_generation = expected_ui_generation
    .ok_or_else(|| "UI navigation actions require --expected-ui-generation.".to_string())?;
  match kind {
    "settings" => {
      let section = section.ok_or_else(|| "The Settings target requires --section.".to_string())?;
      if ![
        "behavior",
        "shortcuts",
        "appearance",
        "analysis",
        "transfer",
        "agent-control",
        "hardware-display",
        "about",
      ]
      .contains(&section.as_str())
      {
        return Err("Unknown Settings section.".to_string());
      }
      Ok(ControlCommand::UiShowSettings {
        section,
        expected_revision,
        expected_ui_generation,
      })
    }
    "panel-settings" => {
      let panel_id = panel_id
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "The Panel Settings target requires --panel-id.".to_string())?;
      Ok(ControlCommand::UiShowPanelSettings {
        panel_id,
        expected_revision,
        expected_ui_generation,
      })
    }
    "theme-editor" => {
      let mode = mode.ok_or_else(|| "The Theme Editor target requires --mode.".to_string())?;
      if !["create", "edit", "customize", "duplicate"].contains(&mode.as_str()) {
        return Err("Unknown Theme Editor mode.".to_string());
      }
      let needs_theme_id = mode != "create";
      if needs_theme_id
        && theme_id
          .as_ref()
          .is_none_or(|value| value.trim().is_empty())
      {
        return Err("This Theme Editor mode requires --theme-id.".to_string());
      }
      if !needs_theme_id && theme_id.is_some() {
        return Err("The --theme-id option is not valid for create mode.".to_string());
      }
      if page
        .as_ref()
        .is_some_and(|value| !["core", "palettes", "advanced"].contains(&value.as_str()))
      {
        return Err("Unknown Theme Editor page.".to_string());
      }
      Ok(ControlCommand::UiShowThemeEditor {
        mode,
        theme_id,
        page,
        expected_revision,
        expected_ui_generation,
      })
    }
    "loudness-profile-editor" => {
      let mode =
        mode.ok_or_else(|| "The Loudness Profile Editor target requires --mode.".to_string())?;
      if !["create", "edit"].contains(&mode.as_str()) {
        return Err("Unknown Loudness Profile Editor mode.".to_string());
      }
      let needs_profile_id = mode == "edit";
      if needs_profile_id
        && profile_id
          .as_ref()
          .is_none_or(|value| value.trim().is_empty())
      {
        return Err("Edit mode requires --profile-id.".to_string());
      }
      if !needs_profile_id && profile_id.is_some() {
        return Err("The --profile-id option is not valid for create mode.".to_string());
      }
      Ok(ControlCommand::UiShowLoudnessProfileEditor {
        mode,
        profile_id,
        expected_revision,
        expected_ui_generation,
      })
    }
    "feedback" => Ok(ControlCommand::UiShowFeedback {
      expected_revision,
      expected_ui_generation,
    }),
    "toolbar-menu" => {
      let menu = menu.ok_or_else(|| "The toolbar menu target requires --menu.".to_string())?;
      if ![
        "sources",
        "loudness-profile",
        "panels",
        "views",
        "presets",
        "status",
      ]
      .contains(&menu.as_str())
      {
        return Err("Unknown toolbar menu.".to_string());
      }
      Ok(ControlCommand::UiShowToolbarMenu {
        menu,
        expected_revision,
        expected_ui_generation,
      })
    }
    "dock-toolbar" => Ok(ControlCommand::UiShowDockToolbar {
      expected_revision,
      expected_ui_generation,
    }),
    "panel-help" => Ok(ControlCommand::UiShowNamed {
      method: "ui.show.panelHelp".to_string(),
      field: Some((
        "panelId".to_string(),
        panel_id
          .filter(|value| !value.trim().is_empty())
          .ok_or_else(|| "The panel help target requires --panel-id.".to_string())?,
      )),
      expected_revision,
      expected_ui_generation,
    }),
    "panel-fullscreen" => Ok(ControlCommand::UiShowNamed {
      method: "ui.show.panelFullscreen".to_string(),
      field: Some((
        "panelId".to_string(),
        panel_id
          .filter(|value| !value.trim().is_empty())
          .ok_or_else(|| "The panel fullscreen target requires --panel-id.".to_string())?,
      )),
      expected_revision,
      expected_ui_generation,
    }),
    "add-panel" => Ok(ControlCommand::UiShowNamed {
      method: "ui.show.addPanel".to_string(),
      field: None,
      expected_revision,
      expected_ui_generation,
    }),
    "source-group" => {
      let group = group.ok_or_else(|| "The source group target requires --group.".to_string())?;
      if !["channels", "mixes", "output", "input", "applications"].contains(&group.as_str()) {
        return Err("Unknown Sources group.".to_string());
      }
      Ok(ControlCommand::UiShowNamed {
        method: "ui.show.sourceGroup".to_string(),
        field: Some(("group".to_string(), group)),
        expected_revision,
        expected_ui_generation,
      })
    }
    "dropdown" => Ok(ControlCommand::UiShowNamed {
      method: "ui.show.dropdown".to_string(),
      field: Some((
        "control".to_string(),
        control.ok_or_else(|| "The dropdown target requires --control.".to_string())?,
      )),
      expected_revision,
      expected_ui_generation,
    }),
    "scroll" | "reveal" => {
      if let (Some(axis), Some(to)) = (scroll.get("axis"), scroll.get("to")) {
        if (axis == "x") != (to == "left" || to == "right") {
          return Err("Destination conflicts with axis.".into());
        }
      }
      if kind == "scroll"
        && !scroll
          .keys()
          .any(|key| matches!(key.as_str(), "to" | "by" | "percent"))
      {
        return Err("Choose --to, --by or --percent.".into());
      }
      scroll.insert("target".into(), control.ok_or("Missing --target.")?.into());
      scroll.insert("expectedRevision".into(), expected_revision.into());
      scroll.insert("expectedUiGeneration".into(), expected_ui_generation.into());
      Ok(ControlCommand::NamedParams {
        method: format!("ui.{kind}"),
        params: Value::Object(scroll),
      })
    }
    "action" => Ok(ControlCommand::UiShowNamed {
      method: "ui.action".to_string(),
      field: Some((
        "target".to_string(),
        control.ok_or("The UI action requires --target.")?,
      )),
      expected_revision,
      expected_ui_generation,
    }),
    "quick-tour" => Ok(ControlCommand::UiQuickTour {
      action: args[1].clone(),
      expected_revision,
      expected_ui_generation,
    }),
    "close" | "cancel" | "decide" => {
      let surface_id =
        surface_id.ok_or_else(|| format!("The UI {kind} action requires a surface ID."))?;
      let entropy = surface_id.strip_prefix("ui-").unwrap_or("");
      if !(16..=60).contains(&entropy.len())
        || !entropy.chars().all(|character| {
          character.is_ascii_lowercase() || character.is_ascii_digit() || character == '-'
        })
      {
        return Err(format!(
          "The UI {kind} action requires an exact UI surface ID."
        ));
      }
      if kind == "decide" {
        let choice = choice.ok_or("The UI decide action requires --choice.")?;
        if !(1..=128).contains(&choice.len())
          || !choice.as_bytes()[0].is_ascii_lowercase() && !choice.as_bytes()[0].is_ascii_digit()
          || !choice
            .bytes()
            .all(|value| value.is_ascii_alphanumeric() || b":_-".contains(&value))
        {
          return Err("The UI decide action requires a valid choice ID.".to_string());
        }
        Ok(ControlCommand::UiDecide {
          surface_id,
          choice,
          expected_revision,
          expected_ui_generation,
          dry_run,
        })
      } else if kind == "close" {
        Ok(ControlCommand::UiClose {
          surface_id,
          expected_revision,
          expected_ui_generation,
        })
      } else {
        Ok(ControlCommand::UiCancel {
          surface_id,
          expected_revision,
          expected_ui_generation,
        })
      }
    }
    _ => unreachable!("UI kind was validated above"),
  }
}

fn parse_tray_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::FamilyHelp("tray".to_string()));
  }
  if args == ["inspect", "--json"] {
    return Ok(ControlCommand::TrayInspect);
  }
  let [action, options @ ..] = args else {
    return Err("Expected tray inspect, open, close, or activate.".to_string());
  };
  if !matches!(action.as_str(), "open" | "close" | "activate") {
    return Err("Expected tray inspect, open, close, or activate.".to_string());
  }
  let mut item = None;
  let mut revision = None;
  let mut generation = None;
  let mut json = false;
  let mut remaining = options.iter();
  while let Some(option) = remaining.next() {
    match option.as_str() {
      "--json" if !json => json = true,
      "--item" if action != "close" && item.is_none() => {
        item = Some(
          remaining
            .next()
            .filter(|key| !key.trim().is_empty())
            .ok_or("Provide a Tray item key after --item.")?
            .clone(),
        );
      }
      "--expected-revision" if revision.is_none() => {
        revision = Some(parse_ui_safe_integer(remaining.next(), option)?);
      }
      "--expected-ui-generation" if generation.is_none() => {
        generation = Some(parse_ui_safe_integer(remaining.next(), option)?);
      }
      option => return Err(format!("Unknown or duplicate Tray option: {option}")),
    }
  }
  if !json || (action == "activate" && item.is_none()) {
    return Err("Tray actions require --json. Tray activate also requires --item.".to_string());
  }
  Ok(ControlCommand::TrayAction {
    action: action.clone(),
    item,
    expected_revision: revision.ok_or("Tray actions require --expected-revision.")?,
    expected_ui_generation: generation.ok_or("Tray actions require --expected-ui-generation.")?,
  })
}

fn parse_window_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Usage:\n  plvs-cli window inspect --json\n  plvs-cli window resize --width <css-px> --height <css-px> --expected-revision <n> --json\n  plvs-cli window move --monitor <monitor-id> --x <css-px> --y <css-px> --expected-revision <n> --json\n  plvs-cli window hide --expected-revision <n> --json\n  plvs-cli window show --expected-revision <n> --json\n  plvs-cli window locate --expected-revision <n> --json\n  plvs-cli window maximize --expected-revision <n> --json\n  plvs-cli window unmaximize --expected-revision <n> --json\n  plvs-cli window minimize --expected-revision <n> --json";
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::FamilyHelp("window".to_string()));
  }
  if args == ["inspect", "--json"] {
    return Ok(ControlCommand::WindowInspect);
  }
  let [action, options @ ..] = args else {
    return Err(USAGE.to_string());
  };
  if !matches!(
    action.as_str(),
    "resize" | "move" | "hide" | "show" | "locate" | "maximize" | "unmaximize" | "minimize"
  ) {
    return Err(USAGE.to_string());
  }
  let resize = action == "resize";
  let moving = action == "move";
  let mut width = None;
  let mut height = None;
  let mut monitor = None;
  let mut x = None;
  let mut y = None;
  let mut expected_revision = None;
  let mut json = false;
  let mut index = 0;
  while index < options.len() {
    match options[index].as_str() {
      "--json" if !json => {
        json = true;
        index += 1;
      }
      option @ ("--width" | "--height")
        if resize && (if option == "--width" { width } else { height }).is_none() =>
      {
        let value = options
          .get(index + 1)
          .and_then(|raw| raw.parse::<u64>().ok())
          .filter(|value| (320..=7680).contains(value))
          .ok_or_else(|| format!("The {option} value must be an integer from 320 to 7680."))?;
        if option == "--width" {
          width = Some(value);
        } else {
          height = Some(value);
        }
        index += 2;
      }
      "--monitor" if moving && monitor.is_none() => {
        monitor = Some(
          options
            .get(index + 1)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Missing value for --monitor.".to_string())?
            .clone(),
        );
        index += 2;
      }
      option @ ("--x" | "--y") if moving && (if option == "--x" { x } else { y }).is_none() => {
        let value = options
          .get(index + 1)
          .and_then(|raw| raw.parse::<u64>().ok())
          .filter(|value| *value <= 7680)
          .ok_or_else(|| format!("The {option} value must be an integer from 0 to 7680."))?;
        if option == "--x" {
          x = Some(value);
        } else {
          y = Some(value);
        }
        index += 2;
      }
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          options.get(index + 1),
          "--expected-revision",
        )?);
        index += 2;
      }
      value => return Err(format!("Unknown or duplicate window option: {value}")),
    }
  }
  if !json {
    return Err("Window actions require --json.".to_string());
  }
  let expected_revision =
    expected_revision.ok_or_else(|| "Window actions require --expected-revision.".to_string())?;
  if moving {
    return Ok(ControlCommand::WindowMove {
      monitor: monitor.ok_or_else(|| "The window move action requires --monitor.".to_string())?,
      x: x.ok_or_else(|| "The window move action requires --x.".to_string())?,
      y: y.ok_or_else(|| "The window move action requires --y.".to_string())?,
      expected_revision,
    });
  }
  if !resize {
    return Ok(ControlCommand::WindowVisibility {
      method: format!("window.{action}"),
      expected_revision,
    });
  }
  Ok(ControlCommand::WindowResize {
    width: width.ok_or_else(|| "The window resize action requires --width.".to_string())?,
    height: height.ok_or_else(|| "The window resize action requires --height.".to_string())?,
    expected_revision,
  })
}

fn parse_workbench_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Usage:\n  plvs-cli workbench open --expected-revision <n> --json\n  plvs-cli workbench quit --expected-revision <n> --json\n  plvs-cli workbench quit-all --expected-revision <n> --json";
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::FamilyHelp("workbench".to_string()));
  }
  let [action, options @ ..] = args else {
    return Err(USAGE.to_string());
  };
  let method = match action.as_str() {
    "open" => "workbench.open",
    "quit" => "workbench.quit",
    "quit-all" => "workbench.quitAll",
    _ => return Err(USAGE.to_string()),
  };
  let mut expected_revision = None;
  let mut json = false;
  let mut index = 0;
  while index < options.len() {
    match options[index].as_str() {
      "--json" if !json => {
        json = true;
        index += 1;
      }
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          options.get(index + 1),
          "--expected-revision",
        )?);
        index += 2;
      }
      value => return Err(format!("Unknown or duplicate workbench option: {value}")),
    }
  }
  if !json {
    return Err("Workbench actions require --json.".to_string());
  }
  Ok(ControlCommand::WorkbenchLifecycle {
    method: method.to_string(),
    expected_revision: expected_revision
      .ok_or_else(|| "Workbench actions require --expected-revision.".to_string())?,
  })
}

fn parse_update_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Usage:\n  plvs-cli update inspect --json\n  plvs-cli update check --expected-revision <n> --json\n  plvs-cli update show-details --version <version> --expected-revision <n> --expected-ui-generation <n> --json\n  plvs-cli update install --version <version> --expected-revision <n> --json";
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::FamilyHelp("update".to_string()));
  }
  if args == ["inspect", "--json"] {
    return Ok(ControlCommand::UpdateInspect);
  }
  let [action, options @ ..] = args else {
    return Err(USAGE.to_string());
  };
  if !matches!(action.as_str(), "check" | "install" | "show-details") {
    return Err(USAGE.to_string());
  }
  let details = action == "show-details";
  let installing = action == "install";
  let mut expected_ui_generation = None;
  let mut version = None;
  let mut expected_revision = None;
  let mut json = false;
  let mut index = 0;
  while index < options.len() {
    match options[index].as_str() {
      "--json" if !json => {
        json = true;
        index += 1;
      }
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          options.get(index + 1),
          "--expected-revision",
        )?);
        index += 2;
      }
      "--expected-ui-generation" if details && expected_ui_generation.is_none() => {
        expected_ui_generation = Some(parse_ui_safe_integer(
          options.get(index + 1),
          "--expected-ui-generation",
        )?);
        index += 2;
      }
      "--version" if (installing || details) && version.is_none() => {
        version = Some(
          options
            .get(index + 1)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Missing value for --version.".to_string())?
            .clone(),
        );
        index += 2;
      }
      value => return Err(format!("Unknown or duplicate update option: {value}")),
    }
  }
  if !json {
    return Err(format!("The update {action} action requires --json."));
  }
  if details {
    return Ok(ControlCommand::UpdateShowDetails {
      version: version.ok_or("The update show-details action requires --version.")?,
      expected_revision: expected_revision
        .ok_or("The update show-details action requires --expected-revision.")?,
      expected_ui_generation: expected_ui_generation
        .ok_or("The update show-details action requires --expected-ui-generation.")?,
    });
  }
  if installing {
    return Ok(ControlCommand::UpdateInstall {
      version: version
        .ok_or_else(|| "The update install action requires --version.".to_string())?,
      expected_revision: expected_revision
        .ok_or_else(|| "The update install action requires --expected-revision.".to_string())?,
    });
  }
  Ok(ControlCommand::UpdateCheck {
    expected_revision: expected_revision
      .ok_or_else(|| "The update check action requires --expected-revision.".to_string())?,
  })
}

fn parse_pointer_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Usage: plvs-cli pointer move --target <target-id> [--duration-ms <0..3000>] --expected-revision <n> --json";
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::FamilyHelp("pointer".to_string()));
  }
  let [action, options @ ..] = args else {
    return Err(USAGE.to_string());
  };
  if action != "move" {
    return Err(USAGE.to_string());
  }
  let mut target = None;
  let mut duration_ms = None;
  let mut expected_revision = None;
  let mut json = false;
  let mut index = 0;
  while index < options.len() {
    match options[index].as_str() {
      "--json" if !json => {
        json = true;
        index += 1;
      }
      "--target" if target.is_none() => {
        target = Some(
          options
            .get(index + 1)
            .ok_or_else(|| "Missing value for --target.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--duration-ms" if duration_ms.is_none() => {
        duration_ms = Some(
          options
            .get(index + 1)
            .and_then(|raw| raw.parse::<u64>().ok())
            .filter(|value| *value <= 3000)
            .ok_or_else(|| {
              "The --duration-ms value must be an integer from 0 to 3000.".to_string()
            })?,
        );
        index += 2;
      }
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          options.get(index + 1),
          "--expected-revision",
        )?);
        index += 2;
      }
      value => return Err(format!("Unknown or duplicate pointer option: {value}")),
    }
  }
  if !json {
    return Err("The pointer move action requires --json.".to_string());
  }
  Ok(ControlCommand::PointerMove {
    target: target.ok_or_else(|| "The pointer move action requires --target.".to_string())?,
    duration_ms,
    expected_revision: expected_revision
      .ok_or_else(|| "The pointer move action requires --expected-revision.".to_string())?,
  })
}

fn parse_text_control_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|argument| argument == "--json") {
    return Err("Use either --json or --format text, not both.".to_string());
  }
  let positions = args
    .iter()
    .enumerate()
    .filter_map(|(index, argument)| (argument == "--format").then_some(index))
    .collect::<Vec<_>>();
  if positions.len() != 1 {
    return Err("The --format option may be specified only once.".to_string());
  }
  let index = positions[0];
  if args.get(index + 1).map(String::as_str) != Some("text") {
    return Err("The --format value must be text.".to_string());
  }
  let mut json_args = args.to_vec();
  json_args.splice(index..=index + 1, ["--json".to_string()]);
  let command = parse_control_args(&json_args)?;
  let command_id = command_name(&command);
  let entry = crate::cli_manifest::command_by_id(&command_id)
    .ok_or_else(|| format!("The {command_id} command has no manifest entry."))?;
  if entry.operation != "query" || entry.output_file != "none" {
    return Err("--format text is available only for read-oriented commands.".to_string());
  }
  Ok(ControlCommand::Text(Box::new(command)))
}

fn parse_visual_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|argument| is_help(argument)) {
    return Ok(ControlCommand::FamilyHelp("visual".to_string()));
  }
  if let [action, json] = args {
    if action == "describe" && json == "--json" {
      return Ok(ControlCommand::VisualDescribe);
    }
  }
  let [action, rest @ ..] = args else {
    return Err("Usage: plvs-cli visual <describe|screenshot|recording> ... --json".to_string());
  };
  if action == "recording" {
    return parse_visual_recording_args(rest);
  }
  if action != "screenshot" {
    return Err("Usage: plvs-cli visual <describe|screenshot|recording> ... --json".to_string());
  }

  let mut target = None;
  let mut panel_id = None;
  let mut target_id = None;
  let mut expected_revision = None;
  let mut expected_ui_generation = None;
  let mut out = None;
  let mut json = false;
  let mut index = 0;
  while index < rest.len() {
    let flag = rest[index].as_str();
    match flag {
      "--json" if !json => {
        json = true;
        index += 1;
      }
      "--target"
      | "--target-id"
      | "--panel-id"
      | "--expected-revision"
      | "--expected-ui-generation"
      | "--out" => {
        let Some(value) = rest.get(index + 1) else {
          return Err(format!("The {flag} option requires a value."));
        };
        if value.trim().is_empty() || value.starts_with("--") {
          return Err(format!("The {flag} option requires a value."));
        }
        match flag {
          "--target" if target.is_none() => target = Some(value.clone()),
          "--target-id" if target_id.is_none() => target_id = Some(value.clone()),
          "--panel-id" if panel_id.is_none() => panel_id = Some(value.clone()),
          "--out" if out.is_none() => out = Some(value.clone()),
          "--expected-revision" if expected_revision.is_none() => {
            let revision = value.parse::<u64>().map_err(|_| {
              "The --expected-revision option must be a non-negative integer.".to_string()
            })?;
            if revision > MAX_SAFE_REVISION {
              return Err(format!(
                "The --expected-revision option must be at most {MAX_SAFE_REVISION}."
              ));
            }
            expected_revision = Some(revision);
          }
          "--expected-ui-generation" if expected_ui_generation.is_none() => {
            expected_ui_generation = Some(parse_ui_safe_integer(
              Some(value),
              "--expected-ui-generation",
            )?);
          }
          _ => return Err(format!("The {flag} option may be specified only once.")),
        }
        index += 2;
      }
      _ => return Err(format!("Unknown visual screenshot option: {flag}")),
    }
  }
  if !json {
    return Err("The visual screenshot command requires --json.".to_string());
  }
  if target.is_some() && target_id.is_some() {
    return Err("Specify exactly one of --target and --target-id.".to_string());
  }
  let target = match target.as_deref() {
    Some("main") => "main",
    Some("workspace") => "workspace",
    Some("panel") => "panel",
    Some("dock-header") => "dockHeader",
    Some("dock-editor") => "dockEditor",
    Some("dock-import") => "dockImport",
    Some("dock-update") => "dockUpdate",
    Some("dock-settings") => "dockSettings",
    Some("tray") => "tray",
    Some("hardware-display") => "hardwareDisplay",
    Some(value) => {
      return Err(format!(
        "Unknown visual screenshot target: {value}. Expected main, workspace, panel, dock-header, dock-editor, dock-update, dock-import, dock-settings, tray, or hardware-display."
      ))
    }
    None if target_id.is_some() => "named",
    None => return Err("The visual screenshot command requires --target or --target-id.".to_string()),
  };
  if target == "panel" && panel_id.is_none() {
    return Err("The panel target requires --panel-id.".to_string());
  }
  if target != "panel" && panel_id.is_some() {
    return Err("The --panel-id option is valid only with --target panel.".to_string());
  }
  let Some(out) = out else {
    return Err("The visual screenshot command requires --out.".to_string());
  };

  Ok(ControlCommand::VisualScreenshot {
    target: target.to_string(),
    panel_id,
    target_id,
    expected_revision,
    expected_ui_generation,
    out,
  })
}

fn valid_recording_id(value: &str) -> bool {
  value.len() == 36
    && value.starts_with("rec-")
    && value[4..]
      .bytes()
      .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn parse_visual_recording_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Usage:\n  plvs-cli visual recording start --target <main|workspace|dock> [--audio <none|measured-source>] [--cursor <none|visible>] [--indicator <visible|hidden>] [--fps <15|30|60>] [--max-duration-seconds <1..1800>] [--expected-revision <n>] --json\n  plvs-cli visual recording inspect <recording-id> --json\n  plvs-cli visual recording wait <recording-id> [--timeout-ms <100..300000>] [--out <file>] --json\n  plvs-cli visual recording stop <recording-id> [--out <file>] --json";
  let Some(action) = args.first().map(String::as_str) else {
    return Err(USAGE.to_string());
  };
  if !matches!(action, "start" | "inspect" | "wait" | "stop") {
    return Err(USAGE.to_string());
  }
  let mut positionals = Vec::new();
  let mut target = None;
  let mut audio = None;
  let mut cursor = "none".to_string();
  let mut indicator = "visible".to_string();
  let mut fps = 30_u32;
  let mut max_duration_seconds = 60_u32;
  let mut expected_revision = None;
  let mut timeout_ms = 30_000_u64;
  let mut out = None;
  let mut json = false;
  let mut seen = std::collections::HashSet::new();
  let mut index = 1;
  while index < args.len() {
    let flag = args[index].as_str();
    if flag == "--json" {
      if !seen.insert(flag) {
        return Err("The --json option may be specified only once.".to_string());
      }
      json = true;
      index += 1;
      continue;
    }
    if matches!(
      flag,
      "--target"
        | "--audio"
        | "--cursor"
        | "--indicator"
        | "--fps"
        | "--max-duration-seconds"
        | "--expected-revision"
        | "--timeout-ms"
        | "--out"
    ) {
      if !seen.insert(flag) {
        return Err(format!("The {flag} option may be specified only once."));
      }
      let value = args
        .get(index + 1)
        .filter(|value| !value.trim().is_empty() && !value.starts_with("--"))
        .ok_or_else(|| format!("The {flag} option requires a value."))?;
      match flag {
        "--target" => target = Some(value.clone()),
        "--audio" => {
          audio = Some(match value.as_str() {
            "none" => "none".to_string(),
            "measured-source" => "measuredSource".to_string(),
            _ => return Err("The --audio value must be none or measured-source.".to_string()),
          })
        }
        "--cursor" => {
          cursor = match value.as_str() {
            "none" => "none".to_string(),
            "visible" => "visible".to_string(),
            _ => return Err("The --cursor value must be none or visible.".to_string()),
          }
        }
        "--indicator" => {
          indicator = match value.as_str() {
            "visible" | "hidden" => value.clone(),
            _ => return Err("The --indicator value must be visible or hidden.".to_string()),
          };
        }
        "--fps" => {
          fps = value
            .parse()
            .map_err(|_| "The --fps value must be 15, 30, or 60.".to_string())?
        }
        "--max-duration-seconds" => {
          max_duration_seconds = value.parse().map_err(|_| {
            "The --max-duration-seconds value must be an integer from 1 through 1800.".to_string()
          })?
        }
        "--expected-revision" => {
          let revision = value.parse::<u64>().map_err(|_| {
            "The --expected-revision option must be a non-negative safe integer.".to_string()
          })?;
          if revision > MAX_SAFE_REVISION {
            return Err(
              "The --expected-revision option must be a non-negative safe integer.".to_string(),
            );
          }
          expected_revision = Some(revision);
        }
        "--timeout-ms" => {
          timeout_ms = value.parse().map_err(|_| {
            "The --timeout-ms value must be an integer from 100 through 300000.".to_string()
          })?
        }
        "--out" => out = Some(value.clone()),
        _ => unreachable!(),
      }
      index += 2;
      continue;
    }
    if flag.starts_with("--") {
      return Err(format!("Unknown visual recording option: {flag}"));
    }
    positionals.push(args[index].clone());
    index += 1;
  }
  if !json {
    return Err(format!(
      "The visual recording {action} command requires --json."
    ));
  }

  if action == "start" {
    if !positionals.is_empty() || out.is_some() || seen.contains("--timeout-ms") {
      return Err(USAGE.to_string());
    }
    let target =
      target.ok_or_else(|| "The visual recording start command requires --target.".to_string())?;
    if !matches!(target.as_str(), "main" | "workspace" | "dock") {
      return Err("The recording target must be main, workspace or dock.".to_string());
    }
    if !matches!(fps, 15 | 30 | 60) {
      return Err("The --fps value must be 15, 30, or 60.".to_string());
    }
    if !(1..=1800).contains(&max_duration_seconds) {
      return Err(
        "The --max-duration-seconds value must be an integer from 1 through 1800.".to_string(),
      );
    }
    return Ok(ControlCommand::VisualRecordingStart {
      target,
      audio,
      cursor,
      indicator,
      fps,
      max_duration_seconds,
      expected_revision,
    });
  }

  if positionals.len() != 1 || !valid_recording_id(&positionals[0]) || target.is_some() {
    return Err(USAGE.to_string());
  }
  if expected_revision.is_some()
    || audio.is_some()
    || seen.contains("--cursor")
    || seen.contains("--indicator")
    || seen.contains("--fps")
    || seen.contains("--max-duration-seconds")
  {
    return Err(USAGE.to_string());
  }
  let recording_id = positionals.remove(0);
  match action {
    "inspect" if out.is_none() && !seen.contains("--timeout-ms") => {
      Ok(ControlCommand::VisualRecordingInspect { recording_id })
    }
    "wait" if (100..=300_000).contains(&timeout_ms) => Ok(ControlCommand::VisualRecordingWait {
      recording_id,
      timeout_ms,
      out,
    }),
    "stop" if !seen.contains("--timeout-ms") => {
      Ok(ControlCommand::VisualRecordingStop { recording_id, out })
    }
    _ => Err(USAGE.to_string()),
  }
}

fn parse_module_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|argument| is_help(argument)) {
    return Ok(ControlCommand::FamilyHelp("module".to_string()));
  }
  match args {
    [action, json] if action == "list" && json == "--json" => Ok(ControlCommand::ModuleList),
    [action, module_id, json]
      if action == "describe" && !module_id.trim().is_empty() && json == "--json" =>
    {
      Ok(ControlCommand::ModuleDescribe {
        module_id: module_id.clone(),
      })
    }
    _ => Err(
      "Usage:\n  plvs-cli module list --json\n  plvs-cli module describe <module-id> --json"
        .to_string(),
    ),
  }
}

/// Panel actions addressed by Panel ID: the chart gestures with no other command (`measurement
/// reset-hold`, `measurement reset-true-peak-max`, `panel hold-slow`) and the header's
/// `panel pin` / `panel unpin`.
fn parse_panel_gesture_args(method: &str, options: &[String]) -> Result<ControlCommand, String> {
  let hold = method == "panel.holdSlow";
  let subject = if matches!(method, "panel.pin" | "panel.unpin") {
    "Panel pin commands"
  } else {
    "Chart gesture commands"
  };
  let mut panel_id = None;
  let mut duration_ms = None;
  let mut expected_revision = None;
  let mut json = false;
  let mut index = 0;
  while index < options.len() {
    match options[index].as_str() {
      "--json" if !json => {
        json = true;
        index += 1;
      }
      "--panel-id" if panel_id.is_none() => {
        panel_id = Some(
          options
            .get(index + 1)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Missing value for --panel-id.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--duration-ms" if hold && duration_ms.is_none() => {
        duration_ms = Some(
          options
            .get(index + 1)
            .and_then(|raw| raw.parse::<u64>().ok())
            .filter(|value| (100..=10_000).contains(value))
            .ok_or_else(|| {
              "The --duration-ms value must be an integer from 100 to 10000.".to_string()
            })?,
        );
        index += 2;
      }
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          options.get(index + 1),
          "--expected-revision",
        )?);
        index += 2;
      }
      value => return Err(format!("Unknown or duplicate option: {value}")),
    }
  }
  if !json {
    return Err(format!("{subject} require --json."));
  }
  if hold && duration_ms.is_none() {
    return Err("The panel hold-slow command requires --duration-ms.".to_string());
  }
  Ok(ControlCommand::PanelGesture {
    method: method.to_string(),
    panel_id: panel_id.ok_or_else(|| format!("{subject} require --panel-id."))?,
    duration_ms,
    expected_revision: expected_revision
      .ok_or_else(|| format!("{subject} require --expected-revision."))?,
  })
}

const SPECTRUM_RESOLUTIONS: [&str; 5] = ["octave", "third", "sixth", "twelfth", "full"];

fn parse_measurement_spectrum_args(options: &[String]) -> Result<ControlCommand, String> {
  let mut panel_id = None;
  let mut resolution = None;
  let mut json = false;
  let mut index = 0;
  while index < options.len() {
    match options[index].as_str() {
      "--json" if !json => {
        json = true;
        index += 1;
      }
      "--panel-id" if panel_id.is_none() => {
        panel_id = Some(
          options
            .get(index + 1)
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Missing value for --panel-id.".to_string())?
            .clone(),
        );
        index += 2;
      }
      "--resolution" if resolution.is_none() => {
        resolution = Some(
          options
            .get(index + 1)
            .filter(|value| SPECTRUM_RESOLUTIONS.contains(&value.as_str()))
            .ok_or_else(|| {
              format!(
                "The --resolution value must be one of {}.",
                SPECTRUM_RESOLUTIONS.join(", ")
              )
            })?
            .clone(),
        );
        index += 2;
      }
      value => return Err(format!("Unknown or duplicate option: {value}")),
    }
  }
  if !json {
    return Err("The measurement spectrum command requires --json or --format text.".to_string());
  }
  Ok(ControlCommand::MeasurementSpectrum {
    panel_id: panel_id
      .ok_or_else(|| "The measurement spectrum command requires --panel-id.".to_string())?,
    resolution,
  })
}

fn parse_measurement_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|argument| is_help(argument)) {
    return Ok(ControlCommand::FamilyHelp("measurement".to_string()));
  }
  match args.first().map(String::as_str) {
    Some("reset-hold") => return parse_panel_gesture_args("measurement.resetHold", &args[1..]),
    Some("reset-true-peak-max") => {
      return parse_panel_gesture_args("measurement.resetTruePeakMax", &args[1..])
    }
    Some("reset-sample-peak-max") => {
      return parse_panel_gesture_args("measurement.resetSamplePeakMax", &args[1..])
    }
    Some("spectrum") => return parse_measurement_spectrum_args(&args[1..]),
    _ => {}
  }
  if let [action, flag] = args {
    if matches!(action.as_str(), "describe" | "inspect") && flag == "--json" {
      return Ok(ControlCommand::MeasurementRead {
        method: format!("measurement.{action}"),
      });
    }
  }
  let [action, rest @ ..] = args else {
    return Err(
      "Usage: plvs-cli measurement <describe|inspect|wait|wait-until> ... --json".to_string(),
    );
  };
  if action == "wait-until" {
    let [input, options @ ..] = rest else {
      return Err(
        "Usage: plvs-cli measurement wait-until <file|-> [--timeout-ms <n>] --json".to_string(),
      );
    };
    if input.starts_with("--") {
      return Err("The measurement wait-until command requires a predicate file or -.".to_string());
    }
    let mut timeout_ms = 30_000;
    let mut json = false;
    let mut index = 0;
    while index < options.len() {
      match options[index].as_str() {
        "--json" => {
          json = true;
          index += 1;
        }
        "--timeout-ms" => {
          let raw = options
            .get(index + 1)
            .ok_or_else(|| "Missing value for --timeout-ms.".to_string())?;
          timeout_ms = raw
            .parse::<u64>()
            .map_err(|_| "The --timeout-ms value must be an integer.".to_string())?;
          index += 2;
        }
        value => return Err(format!("Unknown measurement wait-until option: {value}")),
      }
    }
    if !json {
      return Err("The measurement wait-until command requires --json.".to_string());
    }
    if !(100..=300_000).contains(&timeout_ms) {
      return Err("The --timeout-ms value must be from 100 to 300000.".to_string());
    }
    return Ok(ControlCommand::MeasurementWaitUntil {
      input: input.clone(),
      timeout_ms,
    });
  }
  if action != "wait" {
    return Err(
      "Usage: plvs-cli measurement <describe|inspect|wait|wait-until> ... --json".to_string(),
    );
  }
  let mut after_generation = None;
  let mut after_sequence = None;
  let mut timeout_ms = 30_000;
  let mut json = false;
  let mut index = 0;
  while index < rest.len() {
    match rest[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      option @ ("--after-generation" | "--after-sequence") => {
        let raw = rest
          .get(index + 1)
          .ok_or_else(|| format!("Missing value for {option}."))?;
        let value = raw
          .parse::<u64>()
          .map_err(|_| format!("The {option} value must be a non-negative safe integer."))?;
        if value > MAX_SAFE_REVISION {
          return Err(format!(
            "The {option} value must be a non-negative safe integer."
          ));
        }
        if option == "--after-generation" {
          after_generation = Some(value);
        } else {
          after_sequence = Some(value);
        }
        index += 2;
      }
      "--timeout-ms" => {
        let raw = rest
          .get(index + 1)
          .ok_or_else(|| "Missing value for --timeout-ms.".to_string())?;
        timeout_ms = raw
          .parse::<u64>()
          .map_err(|_| "The --timeout-ms value must be an integer.".to_string())?;
        index += 2;
      }
      value => return Err(format!("Unknown measurement wait option: {value}")),
    }
  }
  if !json {
    return Err("The measurement wait command requires --json.".to_string());
  }
  let after_generation = after_generation
    .ok_or_else(|| "The measurement wait command requires --after-generation.".to_string())?;
  if !(100..=300_000).contains(&timeout_ms) {
    return Err("The --timeout-ms value must be from 100 to 300000.".to_string());
  }
  Ok(ControlCommand::MeasurementWait {
    after_generation,
    after_sequence,
    timeout_ms,
  })
}

fn parse_view_args(args: &[String]) -> Result<ControlCommand, String> {
  const USAGE: &str = "Usage: plvs-cli view <describe|inspect|update|reset> ... --json";
  if args.iter().any(|argument| is_help(argument)) {
    return Ok(ControlCommand::FamilyHelp("view".to_string()));
  }
  if let [action, flag] = args {
    if matches!(action.as_str(), "describe" | "inspect") && flag == "--json" {
      return Ok(ControlCommand::ViewRead {
        method: format!("view.{action}"),
      });
    }
  }
  let [action, rest @ ..] = args else {
    return Err(USAGE.to_string());
  };
  if !matches!(action.as_str(), "update" | "reset") {
    return Err(USAGE.to_string());
  }
  let (input, options) = if action == "update" {
    let [input, options @ ..] = rest else {
      return Err(USAGE.to_string());
    };
    (Some(input.clone()), options)
  } else {
    (None, rest)
  };
  let mut expected_revision = None;
  let mut dry_run = false;
  let mut json = false;
  let mut index = 0;
  while index < options.len() {
    match options[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      "--expected-revision" => {
        let raw = options
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let revision = raw.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if revision > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(revision);
        index += 2;
      }
      value => return Err(format!("Unknown view option: {value}")),
    }
  }
  if !json {
    return Err("The view command requires --json.".to_string());
  }
  if expected_revision.is_none() {
    return Err("The view mutation requires --expected-revision.".to_string());
  }
  Ok(ControlCommand::ViewMutation {
    method: format!("view.{action}"),
    input,
    expected_revision,
    dry_run,
  })
}

fn parse_device_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|argument| is_help(argument)) {
    return Ok(ControlCommand::FamilyHelp("device".to_string()));
  }
  if let [action, flag] = args {
    if matches!(action.as_str(), "list" | "inspect") && flag == "--json" {
      return Ok(ControlCommand::DeviceRead {
        method: format!("device.{action}"),
      });
    }
  }

  let [action, device_id, rest @ ..] = args else {
    return Err("Usage: plvs-cli device <list|inspect|select> ... --json".to_string());
  };
  if action != "select" {
    return Err("Usage: plvs-cli device <list|inspect|select> ... --json".to_string());
  }
  if !is_device_id(device_id) {
    return Err(
      "The device ID must be default or an exact lb-, cap- or app-<32 lowercase hex> ID returned by device list."
        .to_string(),
    );
  }

  let mut expected_revision = None;
  let mut expected_generation = None;
  let mut allow_measurement_restart = false;
  let mut dry_run = false;
  let mut json = false;
  let mut index = 0;
  while index < rest.len() {
    match rest[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--allow-measurement-restart" => {
        allow_measurement_restart = true;
        index += 1;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      "--expected-revision" | "--expected-generation" => {
        let option = rest[index].clone();
        let raw = rest
          .get(index + 1)
          .ok_or_else(|| format!("Missing value for {option}."))?;
        let parsed = raw
          .parse::<u64>()
          .map_err(|_| format!("The {option} value must be a non-negative safe integer."))?;
        if parsed > MAX_SAFE_REVISION {
          return Err(format!(
            "The {option} value must be a non-negative safe integer."
          ));
        }
        if option == "--expected-revision" {
          expected_revision = Some(parsed);
        } else {
          expected_generation = Some(parsed);
        }
        index += 2;
      }
      value => return Err(format!("Unexpected device argument: {value}")),
    }
  }
  if !json {
    return Err("The device command requires --json.".to_string());
  }
  if expected_revision.is_none() {
    return Err("The device.select command requires --expected-revision.".to_string());
  }
  if expected_generation.is_none() {
    return Err("The device.select command requires --expected-generation.".to_string());
  }
  Ok(ControlCommand::DeviceSelect {
    device_id: device_id.clone(),
    expected_revision,
    expected_generation,
    allow_measurement_restart,
    dry_run,
  })
}

fn is_device_id(value: &str) -> bool {
  if value == "default" {
    return true;
  }
  let Some(hex) = value
    .strip_prefix("lb-")
    .or_else(|| value.strip_prefix("cap-"))
    .or_else(|| value.strip_prefix("app-"))
  else {
    return false;
  };
  hex.len() == 32
    && hex
      .bytes()
      .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn parse_config_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|argument| is_help(argument)) {
    return Ok(ControlCommand::FamilyHelp("config".to_string()));
  }
  let [action, rest @ ..] = args else {
    return Err("Usage: plvs-cli config <export|import|reset> ... --json".to_string());
  };
  if action == "reset" {
    let (expected_revision, dry_run, json) = parse_mutation_flags(rest, "config reset")?;
    if !json {
      return Err("The config reset command requires --json.".to_string());
    }
    return Ok(ControlCommand::ConfigReset {
      expected_revision,
      dry_run,
    });
  }
  if action == "import" {
    let Some(input) = rest.first() else {
      return Err(
        "Usage: plvs-cli config import <file|-> --expected-revision <n> --json [--dry-run]"
          .to_string(),
      );
    };
    let (expected_revision, dry_run, json) = parse_mutation_flags(&rest[1..], "config import")?;
    if !json {
      return Err("The config import command requires --json.".to_string());
    }
    return Ok(ControlCommand::ConfigImport {
      input: input.clone(),
      expected_revision,
      dry_run,
    });
  }
  if action != "export" {
    return Err(format!("Unknown config subcommand: {action}"));
  }
  let mut json = false;
  let mut out = None;
  let mut index = 0;
  while index < rest.len() {
    match rest[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--out" => {
        let value = rest
          .get(index + 1)
          .ok_or_else(|| "Missing value for --out.".to_string())?;
        if value.starts_with("--") || value.is_empty() {
          return Err("Missing value for --out.".to_string());
        }
        out = Some(value.clone());
        index += 2;
      }
      value => return Err(format!("Unexpected config export argument: {value}")),
    }
  }
  if !json {
    return Err("The config export command requires --json.".to_string());
  }
  Ok(ControlCommand::ConfigExport { out })
}

fn parse_mutation_flags(
  args: &[String],
  command: &str,
) -> Result<(Option<u64>, bool, bool), String> {
  let mut expected_revision = None;
  let mut dry_run = false;
  let mut json = false;
  let mut index = 0;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      "--expected-revision" => {
        let value = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let parsed = value.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if parsed > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(parsed);
        index += 2;
      }
      value => return Err(format!("Unexpected {command} argument: {value}")),
    }
  }
  if expected_revision.is_none() {
    return Err(format!(
      "The {command} command requires --expected-revision."
    ));
  }
  Ok((expected_revision, dry_run, json))
}

fn parse_transport_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::Help);
  }
  if args.first().map(String::as_str) == Some("inspect") {
    return if args == ["inspect", "--json"] {
      Ok(ControlCommand::TransportInspect)
    } else {
      Err("Usage: plvs-cli transport inspect --json".to_string())
    };
  }
  if let [scope, action, rest @ ..] = args {
    if scope == "file" && action == "batch" {
      return parse_transport_batch_args(rest);
    }
    if scope == "file" && action == "wait" {
      return parse_transport_file_wait_args(rest);
    }
    if scope == "file" && action == "export-statistics" {
      return parse_transport_statistics_export_args(rest);
    }
  }
  if args.first().map(String::as_str) == Some("file")
    && args.get(1).map(String::as_str) == Some("report")
  {
    return parse_transport_report_args(&args[2..]);
  }

  let (method, mut target_key, mut target, consumed) = match args {
    [scope, value, ..] if scope == "source" && matches!(value.as_str(), "live" | "file") => (
      format!("transport.source.{value}"),
      None,
      None,
      2,
    ),
    [scope, action, ..]
      if scope == "live" && matches!(action.as_str(), "start" | "stop" | "clear") =>
    {
      (format!("transport.live.{action}"), None, None, 2)
    }
    [scope, action, ..]
      if scope == "snapshot" && matches!(action.as_str(), "select" | "clear") =>
    {
      (format!("transport.snapshot.{action}"), None, None, 2)
    }
    [scope, action, value, ..]
      if scope == "file"
        && matches!(
          action.as_str(),
          "analyze" | "reanalyze" | "restore" | "stop" | "select" | "remove"
        ) =>
    {
      (
        format!("transport.file.{action}"),
        Some(if action == "analyze" { "path" } else { "sessionId" }.to_string()),
        Some(value.clone()),
        3,
      )
    }
    [scope, action, ..] if scope == "file" && action == "clear" => {
      ("transport.file.clear".to_string(), None, None, 2)
    }
    _ => {
      return Err(
        "Usage: plvs-cli transport <inspect|source live|source file|live start|live stop|live clear|snapshot select|snapshot clear|file analyze|file reanalyze|file restore|file stop|file select|file remove|file clear|file report> ... --json"
          .to_string(),
      )
    }
  };
  let action = is_transport_action(&method);
  let mut expected_revision = None;
  let mut allow_stop_file_analysis = false;
  let mut track_index = None;
  let mut dry_run = false;
  let mut json = false;
  let mut index = consumed;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" if !action => {
        dry_run = true;
        index += 1;
      }
      "--dry-run" => {
        return Err(format!("The {method} action does not accept --dry-run."));
      }
      "--offset-sec" if method == "transport.snapshot.select" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --offset-sec.".to_string())?;
        let parsed = raw.parse::<f64>().map_err(|_| {
          "The --offset-sec value must be a finite non-negative number.".to_string()
        })?;
        if !parsed.is_finite() || parsed < 0.0 {
          return Err("The --offset-sec value must be a finite non-negative number.".to_string());
        }
        target_key = Some("offsetSec".to_string());
        target = Some(raw.clone());
        index += 2;
      }
      "--track" if method == "transport.file.analyze" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --track.".to_string())?;
        track_index = Some(
          raw
            .parse::<u32>()
            .map_err(|_| "The --track value must be a non-negative integer.".to_string())?,
        );
        index += 2;
      }
      "--allow-stop-file-analysis" => {
        if !matches!(
          method.as_str(),
          "transport.source.live" | "transport.live.start"
        ) {
          return Err(format!(
            "The {method} command does not accept --allow-stop-file-analysis."
          ));
        }
        allow_stop_file_analysis = true;
        index += 1;
      }
      "--expected-revision" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let revision = raw.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if revision > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(revision);
        index += 2;
      }
      value => return Err(format!("Unexpected transport argument: {value}")),
    }
  }
  if !json {
    return Err("The transport command requires --json.".to_string());
  }
  if expected_revision.is_none() {
    return Err(format!(
      "The {method} command requires --expected-revision."
    ));
  }
  if method == "transport.snapshot.select" && target.is_none() {
    return Err("The transport.snapshot.select command requires --offset-sec.".to_string());
  }
  Ok(ControlCommand::TransportMutation {
    method,
    target_key,
    target,
    expected_revision,
    allow_stop_file_analysis,
    track_index,
    dry_run,
  })
}

fn parse_transport_batch_args(args: &[String]) -> Result<ControlCommand, String> {
  let usage = "Usage: plvs-cli transport file batch <inspect|enqueue|choose-track|stop|cancel|resume> ... --json";
  let (action, rest) = args.split_first().ok_or(usage)?;
  if action == "inspect" && rest == ["--json"] {
    return Ok(ControlCommand::TransportBatch {
      action: action.clone(),
      input: None,
      item_id: None,
      track_index: None,
      expected_revision: None,
    });
  }
  let (input, item_id, options) = match (action.as_str(), rest) {
    ("enqueue", [input, options @ ..]) => (Some(input.clone()), None, options),
    ("choose-track" | "stop", [id, options @ ..]) => {
      let id = id
        .parse::<u64>()
        .ok()
        .filter(|id| *id > 0 && *id <= MAX_SAFE_REVISION)
        .ok_or("Invalid batch item ID.")?;
      (None, Some(id), options)
    }
    ("cancel" | "resume", options) => (None, None, options),
    _ => return Err(usage.to_string()),
  };
  let mut track_index = None;
  let mut expected_revision = None;
  let mut json = false;
  let mut options = options.iter();
  while let Some(option) = options.next() {
    match option.as_str() {
      "--json" if !json => json = true,
      "--expected-revision" if expected_revision.is_none() => {
        expected_revision = Some(parse_ui_safe_integer(
          options.next(),
          "--expected-revision",
        )?);
      }
      "--track" if action == "choose-track" && track_index.is_none() => {
        track_index = Some(
          options
            .next()
            .and_then(|value| value.parse::<u32>().ok())
            .ok_or("Invalid --track index.")?,
        );
      }
      _ => return Err(format!("Unexpected batch argument: {option}")),
    }
  }
  if !json || expected_revision.is_none() || (action == "choose-track" && track_index.is_none()) {
    return Err(usage.to_string());
  }
  Ok(ControlCommand::TransportBatch {
    action: if action == "choose-track" {
      "chooseTrack".to_string()
    } else {
      action.clone()
    },
    input,
    item_id,
    track_index,
    expected_revision,
  })
}

fn parse_transport_statistics_export_args(args: &[String]) -> Result<ControlCommand, String> {
  let (input, out) = match args {
    [input, flag, out, json] if flag == "--out" && json == "--json" => (input, out),
    [input, json, flag, out] if flag == "--out" && json == "--json" => (input, out),
    _ => {
      return Err(
        "Usage: plvs-cli transport file export-statistics <file|-> --out <file> --json".to_string(),
      )
    }
  };
  if input.trim().is_empty()
    || input.starts_with("--")
    || out.trim().is_empty()
    || out.starts_with("--")
  {
    return Err("Statistics export requires an input document and an output path.".to_string());
  }
  Ok(ControlCommand::TransportStatisticsExport {
    input: input.clone(),
    out: out.clone(),
  })
}

fn parse_transport_file_wait_args(args: &[String]) -> Result<ControlCommand, String> {
  let [session_id, rest @ ..] = args else {
    return Err("File wait requires a session ID.".to_string());
  };
  if session_id.trim().is_empty() || session_id.starts_with("--") {
    return Err("File wait requires a session ID.".to_string());
  }
  let mut run_id = None;
  let mut timeout_ms = 30_000;
  let mut json = false;
  let mut remaining = rest;
  while let [option, tail @ ..] = remaining {
    if option == "--json" {
      json = true;
      remaining = tail;
      continue;
    }
    let [value, tail @ ..] = tail else {
      return Err(format!("Missing value for {option}."));
    };
    match option.as_str() {
      "--run-id" => {
        run_id = value
          .parse::<u64>()
          .ok()
          .filter(|id| (1..=MAX_SAFE_REVISION).contains(id));
        if run_id.is_none() {
          return Err("--run-id must be a positive safe integer.".to_string());
        }
      }
      "--timeout-ms" => {
        timeout_ms = value
          .parse::<u64>()
          .ok()
          .filter(|ms| (100..=300_000).contains(ms))
          .ok_or_else(|| "--timeout-ms must be an integer from 100 to 300000.".to_string())?;
      }
      _ => return Err(format!("Unknown file wait option: {option}")),
    }
    remaining = tail;
  }
  if !json {
    return Err("File wait requires --json.".to_string());
  }
  Ok(ControlCommand::TransportFileWait {
    session_id: session_id.to_string(),
    run_id: run_id.ok_or_else(|| "File wait requires --run-id.".to_string())?,
    timeout_ms,
  })
}

fn parse_transport_report_args(args: &[String]) -> Result<ControlCommand, String> {
  let session_id = match args.first() {
    Some(value) if !value.starts_with("--") && !value.trim().is_empty() => value.clone(),
    _ => {
      return Err(
        "Usage: plvs-cli transport file report <session-id> --json [--report-format <json|markdown>] [--out <file>]".to_string(),
      )
    }
  };
  let mut json = false;
  let mut out = None;
  let mut report_format = None;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--out" => {
        let value = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --out.".to_string())?;
        if value.starts_with("--") || value.is_empty() {
          return Err("Missing value for --out.".to_string());
        }
        out = Some(value.clone());
        index += 2;
      }
      "--report-format" => {
        let value = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --report-format.".to_string())?;
        if value.starts_with("--") || value.is_empty() {
          return Err("Missing value for --report-format.".to_string());
        }
        if !matches!(value.as_str(), "json" | "markdown") {
          return Err("The --report-format value must be json or markdown.".to_string());
        }
        report_format = Some(value.clone());
        index += 2;
      }
      value => {
        return Err(format!(
          "Unexpected transport file report argument: {value}"
        ))
      }
    }
  }
  if !json {
    return Err("The transport file report command requires --json.".to_string());
  }
  Ok(ControlCommand::TransportReport {
    session_id,
    out,
    report_format,
  })
}

fn is_transport_action(method: &str) -> bool {
  matches!(
    method,
    "transport.live.start"
      | "transport.live.stop"
      | "transport.file.analyze"
      | "transport.file.reanalyze"
      | "transport.file.restore"
      | "transport.file.stop"
  )
}

fn parse_wait_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::Help);
  }
  let mut after_revision = None;
  let mut timeout_ms = 30_000;
  let mut json = false;
  let mut index = 0;
  while index < args.len() {
    let option = args[index].as_str();
    if option == "--json" {
      json = true;
      index += 1;
      continue;
    }
    match option {
      "--after-revision" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --after-revision.".to_string())?;
        let revision = raw.parse::<u64>().map_err(|_| {
          "The --after-revision value must be a non-negative safe integer.".to_string()
        })?;
        if revision > MAX_SAFE_REVISION {
          return Err(
            "The --after-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        after_revision = Some(revision);
        index += 2;
      }
      "--timeout-ms" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --timeout-ms.".to_string())?;
        timeout_ms = raw
          .parse::<u64>()
          .map_err(|_| "The --timeout-ms value must be an integer.".to_string())?;
        index += 2;
      }
      value => return Err(format!("Unknown wait option: {value}")),
    }
  }
  if !json {
    return Err("The wait command requires --json.".to_string());
  }
  let after_revision =
    after_revision.ok_or_else(|| "The wait command requires --after-revision.".to_string())?;
  if !(100..=300_000).contains(&timeout_ms) {
    return Err("The --timeout-ms value must be from 100 to 300000.".to_string());
  }
  Ok(ControlCommand::Wait {
    after_revision,
    timeout_ms,
  })
}

fn parse_settings_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::Help);
  }
  match args {
    [command, json] if command == "describe" && json == "--json" => {
      return Ok(ControlCommand::SettingsDescribe);
    }
    [command, json] if command == "inspect" && json == "--json" => {
      return Ok(ControlCommand::SettingsInspect);
    }
    [command, ..] if command == "describe" || command == "inspect" => {
      return Err(format!("The settings {command} command requires --json."));
    }
    _ => {}
  }
  const USAGE: &str = "Usage: plvs-cli settings update <file|-> --json [--expected-revision <n>] [--allow-measurement-restart] [--dry-run]";
  if args.first().map(String::as_str) != Some("update") {
    return Err(USAGE.to_string());
  }
  let mut input = None;
  let mut expected_revision = None;
  let mut allow_measurement_restart = false;
  let mut dry_run = false;
  let mut json = false;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      "--allow-measurement-restart" => {
        allow_measurement_restart = true;
        index += 1;
      }
      "--expected-revision" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let revision = raw.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if revision > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(revision);
        index += 2;
      }
      value if value.starts_with("--") => return Err(format!("Unknown option: {value}")),
      value if input.is_none() => {
        input = Some(value.to_string());
        index += 1;
      }
      value => return Err(format!("Unexpected argument: {value}")),
    }
  }
  if !json {
    return Err("The settings update command requires --json.".to_string());
  }
  if expected_revision.is_none() {
    return Err("The settings update command requires --expected-revision.".to_string());
  }
  Ok(ControlCommand::SettingsUpdate {
    input: input.ok_or_else(|| USAGE.to_string())?,
    expected_revision,
    allow_measurement_restart,
    dry_run,
  })
}

fn parse_workspace_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::Help);
  }
  if args.first().map(String::as_str) == Some("reset") {
    let mut json = false;
    let mut expected_revision = None;
    let mut dry_run = false;
    let mut index = 1;
    while index < args.len() {
      match args[index].as_str() {
        "--json" if !json => {
          json = true;
          index += 1;
        }
        "--dry-run" if !dry_run => {
          dry_run = true;
          index += 1;
        }
        "--expected-revision" if expected_revision.is_none() => {
          expected_revision = Some(parse_ui_safe_integer(
            args.get(index + 1),
            "--expected-revision",
          )?);
          index += 2;
        }
        value => {
          return Err(format!(
            "Unknown or duplicate workspace reset option: {value}"
          ))
        }
      }
    }
    if !json {
      return Err("The workspace reset command requires --json.".to_string());
    }
    return Ok(ControlCommand::WorkspaceReset {
      expected_revision: expected_revision
        .ok_or_else(|| "The workspace reset command requires --expected-revision.".to_string())?,
      dry_run,
    });
  }
  if args.first().map(String::as_str) != Some("apply") {
    return Err(
      "Usage: plvs-cli workspace apply <file|-> --json [--expected-revision <n>] [--dry-run]"
        .to_string(),
    );
  }

  let mut input = None;
  let mut json = false;
  let mut expected_revision = None;
  let mut dry_run = false;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      "--expected-revision" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let revision = raw.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if revision > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(revision);
        index += 2;
      }
      value if value.starts_with("--") => return Err(format!("Unknown option: {value}")),
      value if input.is_none() => {
        input = Some(value.to_string());
        index += 1;
      }
      value => return Err(format!("Unexpected argument: {value}")),
    }
  }
  if !json {
    return Err("The workspace apply command requires --json.".to_string());
  }
  if expected_revision.is_none() {
    return Err("The workspace apply command requires --expected-revision.".to_string());
  }
  let input = input.ok_or_else(|| {
    "Usage: plvs-cli workspace apply <file|-> --json [--expected-revision <n>] [--dry-run]"
      .to_string()
  })?;
  Ok(ControlCommand::WorkspaceApply {
    input,
    expected_revision,
    dry_run,
  })
}

// These commands have only required string options, --expected-revision and --json.
// Use the same field names as MCP and reject extra or duplicate options.
fn parse_required_options(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::FamilyHelp(args[0].clone()));
  }
  let entry = crate::cli_manifest::command_manifest()?
    .commands
    .iter()
    .find(|e| e.path == args[..2])
    .ok_or("Unknown command.")?;
  let mut params = serde_json::Map::new();
  let mut seen = std::collections::HashSet::new();
  let mut rest = args[2..].iter();
  while let Some(flag) = rest.next() {
    let option = entry
      .options
      .iter()
      .find(|o| o.name == *flag && (o.required || flag == "--json"))
      .filter(|_| seen.insert(flag))
      .ok_or_else(|| entry.usage.clone())?;
    if flag == "--json" {
      continue;
    }
    if matches!(
      flag.as_str(),
      "--expected-revision" | "--expected-ui-generation"
    ) {
      params.insert(
        if flag == "--expected-revision" {
          "expectedRevision"
        } else {
          "expectedUiGeneration"
        }
        .into(),
        parse_ui_safe_integer(rest.next(), flag)?.into(),
      );
    } else {
      let value = rest
        .next()
        .filter(|v| !v.trim().is_empty() && !v.starts_with("--"))
        .filter(|v| {
          option
            .value
            .enum_values
            .as_ref()
            .is_none_or(|values| values.iter().any(|item| item.as_str() == Some(v.as_str())))
        })
        .ok_or_else(|| entry.usage.clone())?;
      params.insert(
        option.maps_to.clone().ok_or("Missing parameter mapping.")?,
        value.clone().into(),
      );
    }
  }
  if !seen.iter().any(|flag| flag.as_str() == "--json")
    || entry
      .options
      .iter()
      .any(|o| o.required && !seen.contains(&o.name))
  {
    return Err(entry.usage.clone());
  }
  Ok(ControlCommand::NamedParams {
    method: entry.id.clone(),
    params: Value::Object(params),
  })
}

fn parse_panel_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::Help);
  }
  match args.first().map(String::as_str) {
    Some("hold-slow") => return parse_panel_gesture_args("panel.holdSlow", &args[1..]),
    Some("pin") => return parse_panel_gesture_args("panel.pin", &args[1..]),
    Some("unpin") => return parse_panel_gesture_args("panel.unpin", &args[1..]),
    _ => {}
  }
  const UPDATE_USAGE: &str =
    "Usage: plvs-cli panel update <panel-id> <file|-> --json [--expected-revision <n>] [--dry-run]";
  const RESET_USAGE: &str =
    "Usage: plvs-cli panel reset <panel-id> --json [--expected-revision <n>] [--dry-run]";
  const DESCRIBE_USAGE: &str = "Usage: plvs-cli panel describe <panel-id> --json";
  let action = args.first().map(String::as_str);
  let usage = match action {
    Some("update") => UPDATE_USAGE,
    Some("reset") => RESET_USAGE,
    Some("describe") => DESCRIBE_USAGE,
    _ => return Err(format!("{DESCRIBE_USAGE}\n{UPDATE_USAGE}\n{RESET_USAGE}")),
  };

  let mut positionals = Vec::new();
  let mut json = false;
  let mut expected_revision = None;
  let mut dry_run = false;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" => {
        if action == Some("describe") {
          return Err("Unknown option: --dry-run".to_string());
        }
        dry_run = true;
        index += 1;
      }
      "--expected-revision" => {
        if action == Some("describe") {
          return Err("Unknown option: --expected-revision".to_string());
        }
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let revision = raw.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if revision > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(revision);
        index += 2;
      }
      value if value.starts_with("--") => return Err(format!("Unknown option: {value}")),
      value => {
        positionals.push(value.to_string());
        index += 1;
      }
    }
  }
  if !json {
    return Err(format!(
      "The panel {} command requires --json.",
      action.unwrap()
    ));
  }
  if action != Some("describe") && expected_revision.is_none() {
    return Err(format!(
      "The panel {} command requires --expected-revision.",
      action.unwrap()
    ));
  }
  let expected_positionals = if action == Some("update") { 2 } else { 1 };
  if positionals.len() != expected_positionals || positionals[0].trim().is_empty() {
    return Err(usage.to_string());
  }
  match action {
    Some("update") => Ok(ControlCommand::PanelUpdate {
      panel_id: positionals[0].clone(),
      input: positionals[1].clone(),
      expected_revision,
      dry_run,
    }),
    Some("reset") => Ok(ControlCommand::PanelReset {
      panel_id: positionals[0].clone(),
      expected_revision,
      dry_run,
    }),
    Some("describe") => Ok(ControlCommand::PanelDescribe {
      panel_id: positionals[0].clone(),
    }),
    _ => unreachable!("panel action was validated above"),
  }
}

fn parse_axis_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::Help);
  }
  match args {
    [command, json] if (command == "describe" || command == "inspect") && json == "--json" => {
      return Ok(if command == "describe" {
        ControlCommand::AxisDescribe
      } else {
        ControlCommand::AxisInspect
      });
    }
    [command, ..] if command == "describe" || command == "inspect" => {
      return Err(format!("The axis {command} command requires --json."));
    }
    _ => {}
  }

  const USAGE: &str = "Usage:\n  plvs-cli axis shared update <frequency|time> <file|-> --json [--expected-revision <n>] [--dry-run]\n  plvs-cli axis shared reset <frequency|time> --json [--expected-revision <n>] [--dry-run]\n  plvs-cli axis panel update <panel-id> <frequency|time> <file|-> --json [--expected-revision <n>] [--dry-run]\n  plvs-cli axis panel reset <panel-id> <frequency|time> --json [--expected-revision <n>] [--dry-run]";
  let scope = args.first().map(String::as_str);
  let action = args.get(1).map(String::as_str);
  if !matches!(scope, Some("shared" | "panel")) || !matches!(action, Some("update" | "reset")) {
    return Err(USAGE.to_string());
  }

  let mut positionals = Vec::new();
  let mut json = false;
  let mut expected_revision = None;
  let mut dry_run = false;
  let mut index = 2;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      "--expected-revision" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let revision = raw.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if revision > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(revision);
        index += 2;
      }
      value if value.starts_with("--") => return Err(format!("Unknown option: {value}")),
      value => {
        positionals.push(value.to_string());
        index += 1;
      }
    }
  }
  if !json {
    return Err(format!(
      "The axis {} {} command requires --json.",
      scope.unwrap(),
      action.unwrap()
    ));
  }
  if expected_revision.is_none() {
    return Err("The axis mutation command requires --expected-revision.".to_string());
  }
  let expected_positionals = match (scope, action) {
    (Some("shared"), Some("update")) => 2,
    (Some("shared"), Some("reset")) => 1,
    (Some("panel"), Some("update")) => 3,
    (Some("panel"), Some("reset")) => 2,
    _ => unreachable!("axis command was validated above"),
  };
  if positionals.len() != expected_positionals
    || positionals.iter().any(|value| value.trim().is_empty())
  {
    return Err(USAGE.to_string());
  }

  match (scope, action) {
    (Some("shared"), Some("update")) => Ok(ControlCommand::AxisSharedUpdate {
      kind: positionals[0].clone(),
      input: positionals[1].clone(),
      expected_revision,
      dry_run,
    }),
    (Some("shared"), Some("reset")) => Ok(ControlCommand::AxisSharedReset {
      kind: positionals[0].clone(),
      expected_revision,
      dry_run,
    }),
    (Some("panel"), Some("update")) => Ok(ControlCommand::AxisPanelUpdate {
      panel_id: positionals[0].clone(),
      kind: positionals[1].clone(),
      input: positionals[2].clone(),
      expected_revision,
      dry_run,
    }),
    (Some("panel"), Some("reset")) => Ok(ControlCommand::AxisPanelReset {
      panel_id: positionals[0].clone(),
      kind: positionals[1].clone(),
      expected_revision,
      dry_run,
    }),
    _ => unreachable!("axis command was validated above"),
  }
}

fn parse_preset_args(args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::Help);
  }
  match args {
    [command, json] if command == "list" && json == "--json" => {
      return Ok(ControlCommand::PresetList);
    }
    [command, ..] if command == "list" => {
      return Err("The preset list command requires --json.".to_string());
    }
    _ => {}
  }
  const USAGE: &str = "Usage: plvs-cli preset <describe|save|apply|update|rename|delete|reorder|export|import> ... --json [--expected-revision <n>] [--dry-run]";
  let command = args
    .first()
    .map(String::as_str)
    .ok_or_else(|| USAGE.to_string())?;
  if !matches!(
    command,
    "describe"
      | "save"
      | "apply"
      | "update"
      | "rename"
      | "delete"
      | "reorder"
      | "export"
      | "import"
  ) {
    return Err(USAGE.to_string());
  }
  if command == "export" || command == "import" {
    return parse_library_args("preset", args);
  }
  let mut positionals = Vec::new();
  let mut expected_revision = None;
  let mut json = false;
  let mut dry_run = false;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--expected-revision" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let revision = raw.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if revision > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(revision);
        index += 2;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      value if value.starts_with("--") => return Err(format!("Unknown option: {value}")),
      value => {
        positionals.push(value.to_string());
        index += 1;
      }
    }
  }
  if !json {
    return Err(format!("The preset {command} command requires --json."));
  }
  let expected_positionals = if command == "rename" { 2 } else { 1 };
  if positionals.len() != expected_positionals
    || positionals.iter().any(|value| value.trim().is_empty())
  {
    return Err(USAGE.to_string());
  }
  if command == "describe" && dry_run {
    return Err("The preset describe command does not accept --dry-run.".to_string());
  }
  if command == "describe" && expected_revision.is_some() {
    return Err("The preset describe command does not accept --expected-revision.".to_string());
  }
  if command != "describe" && expected_revision.is_none() {
    return Err(format!(
      "The preset {command} command requires --expected-revision."
    ));
  }
  Ok(match command {
    "describe" => ControlCommand::PresetDescribe {
      preset_id: positionals.remove(0),
    },
    "save" => ControlCommand::PresetSave {
      name: positionals.remove(0),
      expected_revision,
      dry_run,
    },
    "update" => ControlCommand::PresetUpdate {
      preset_id: positionals.remove(0),
      expected_revision,
      dry_run,
    },
    "apply" => ControlCommand::PresetApply {
      preset_id: positionals.remove(0),
      expected_revision,
      dry_run,
    },
    "rename" => ControlCommand::PresetRename {
      preset_id: positionals.remove(0),
      name: positionals.remove(0),
      expected_revision,
      dry_run,
    },
    "delete" => ControlCommand::PresetDelete {
      preset_id: positionals.remove(0),
      expected_revision,
      dry_run,
    },
    "reorder" => ControlCommand::PresetReorder {
      input: positionals.remove(0),
      expected_revision,
      dry_run,
    },
    _ => unreachable!("preset command was validated above"),
  })
}

fn parse_loudness_profile_args(args: &[String]) -> Result<ControlCommand, String> {
  let Some(action) = args.first().map(String::as_str) else {
    return Err("Usage: plvs-cli loudness-profile <list|describe|select|create|update|rename|delete|reorder|export|import> ... --json".to_string());
  };
  if matches!(action, "list" | "export" | "import") {
    return parse_library_args("loudnessProfile", args);
  }
  const USAGE: &str = "Usage: plvs-cli loudness-profile <describe|select|create|update|rename|delete|reorder> ... --json --expected-revision <n> [--dry-run]";
  if !matches!(
    action,
    "describe" | "select" | "create" | "update" | "rename" | "delete" | "reorder"
  ) {
    return Err(USAGE.to_string());
  }

  let mut positionals = Vec::new();
  let mut expected_revision = None;
  let mut dry_run = false;
  let mut json = false;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      "--expected-revision" => {
        let value = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let parsed = value.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if parsed > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(parsed);
        index += 2;
      }
      value if value.starts_with("--") => return Err(format!("Unknown option: {value}")),
      value => {
        positionals.push(value.to_string());
        index += 1;
      }
    }
  }
  if !json {
    return Err(format!(
      "The loudness-profile {action} command requires --json."
    ));
  }
  let expected_positionals = if matches!(action, "update" | "rename") {
    2
  } else {
    1
  };
  if positionals.len() != expected_positionals
    || positionals.iter().any(|value| value.trim().is_empty())
  {
    return Err(USAGE.to_string());
  }
  if action == "describe" {
    if dry_run || expected_revision.is_some() {
      return Err(
        "The loudness-profile describe command does not accept mutation options.".to_string(),
      );
    }
    return Ok(ControlCommand::LoudnessProfileDescribe {
      profile_id: positionals.remove(0),
    });
  }
  if expected_revision.is_none() {
    return Err(format!(
      "The loudness-profile {action} command requires --expected-revision."
    ));
  }

  let (profile_id, name, input) = match action {
    "select" | "delete" => (Some(positionals.remove(0)), None, None),
    "create" | "reorder" => (None, None, Some(positionals.remove(0))),
    "update" => (
      Some(positionals.remove(0)),
      None,
      Some(positionals.remove(0)),
    ),
    "rename" => (
      Some(positionals.remove(0)),
      Some(positionals.remove(0)),
      None,
    ),
    _ => unreachable!("loudness-profile action was validated above"),
  };
  Ok(ControlCommand::LoudnessProfileMutation {
    method: format!("loudnessProfile.{action}"),
    profile_id,
    name,
    input,
    expected_revision,
    dry_run,
  })
}

fn parse_theme_args(args: &[String]) -> Result<ControlCommand, String> {
  let Some(action) = args.first().map(String::as_str) else {
    return Err("Usage: plvs-cli theme <list|inspect|describe|select|follow-system|create|update|rename|duplicate|delete|reorder|export|import> ... --json".to_string());
  };
  if matches!(action, "list" | "export" | "import") {
    return parse_library_args("theme", args);
  }
  const USAGE: &str = "Usage: plvs-cli theme <inspect|describe|select|follow-system|create|update|rename|duplicate|delete|reorder> ... --json --expected-revision <n> [--dry-run]";
  if !matches!(
    action,
    "inspect"
      | "describe"
      | "select"
      | "follow-system"
      | "create"
      | "update"
      | "rename"
      | "duplicate"
      | "delete"
      | "reorder"
  ) {
    return Err(USAGE.to_string());
  }

  let mut positionals = Vec::new();
  let mut expected_revision = None;
  let mut dry_run = false;
  let mut json = false;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      "--expected-revision" => {
        let value = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let parsed = value.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if parsed > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(parsed);
        index += 2;
      }
      value if value.starts_with("--") => return Err(format!("Unknown option: {value}")),
      value => {
        positionals.push(value.to_string());
        index += 1;
      }
    }
  }
  if !json {
    return Err(format!("The theme {action} command requires --json."));
  }
  let expected_positionals = match action {
    "inspect" | "follow-system" => 0,
    "update" | "rename" | "duplicate" => 2,
    _ => 1,
  };
  if positionals.len() != expected_positionals
    || positionals.iter().any(|value| value.trim().is_empty())
  {
    return Err(USAGE.to_string());
  }
  if matches!(action, "inspect" | "describe") {
    if dry_run || expected_revision.is_some() {
      return Err(format!(
        "The theme {action} command does not accept mutation options."
      ));
    }
    return Ok(ControlCommand::ThemeRead {
      method: format!("theme.{action}"),
      theme_id: (action == "describe").then(|| positionals.remove(0)),
    });
  }
  if expected_revision.is_none() {
    return Err(format!(
      "The theme {action} command requires --expected-revision."
    ));
  }

  let wire_action = if action == "follow-system" {
    "followSystem"
  } else {
    action
  };
  let (theme_id, name, input) = match action {
    "follow-system" => (None, None, None),
    "select" | "delete" => (Some(positionals.remove(0)), None, None),
    "create" | "reorder" => (None, None, Some(positionals.remove(0))),
    "update" => (
      Some(positionals.remove(0)),
      None,
      Some(positionals.remove(0)),
    ),
    "rename" | "duplicate" => (
      Some(positionals.remove(0)),
      Some(positionals.remove(0)),
      None,
    ),
    _ => unreachable!("theme action was validated above"),
  };
  Ok(ControlCommand::ThemeMutation {
    method: format!("theme.{wire_action}"),
    theme_id,
    name,
    input,
    expected_revision,
    dry_run,
  })
}

/// One parser for all three libraries. The CLI family word is the caller's business (`theme`,
/// `loudness-profile`, `preset`); `family` here is already the wire name.
fn parse_library_args(family: &str, args: &[String]) -> Result<ControlCommand, String> {
  if args.iter().any(|arg| is_help(arg)) {
    return Ok(ControlCommand::Help);
  }
  // Every message a user reads names the word they typed, not the wire name: `loudnessProfile` is
  // not a command they can run.
  let label = if family == "loudnessProfile" {
    "loudness-profile"
  } else {
    family
  };
  let usage = format!("Usage: plvs-cli {label} <list|export|import> ... --json");
  let command = args
    .first()
    .map(String::as_str)
    .ok_or_else(|| usage.clone())?;
  if !matches!(command, "list" | "export" | "import") {
    return Err(usage);
  }

  let mut positionals = Vec::new();
  let mut json = false;
  let mut dry_run = false;
  let mut all = false;
  let mut ids: Option<Vec<String>> = None;
  let mut out = None;
  let mut expected_revision = None;
  let mut index = 1;
  while index < args.len() {
    match args[index].as_str() {
      "--json" => {
        json = true;
        index += 1;
      }
      "--dry-run" => {
        dry_run = true;
        index += 1;
      }
      "--all" => {
        all = true;
        index += 1;
      }
      "--ids" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --ids.".to_string())?;
        let parsed: Vec<String> = raw
          .split(',')
          .map(str::trim)
          .filter(|value| !value.is_empty())
          .map(str::to_string)
          .collect();
        if parsed.is_empty() {
          return Err("The --ids value must list at least one id.".to_string());
        }
        ids = Some(parsed);
        index += 2;
      }
      "--out" => {
        let value = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --out.".to_string())?;
        out = Some(value.clone());
        index += 2;
      }
      "--expected-revision" => {
        let raw = args
          .get(index + 1)
          .ok_or_else(|| "Missing value for --expected-revision.".to_string())?;
        let revision = raw.parse::<u64>().map_err(|_| {
          "The --expected-revision value must be a non-negative safe integer.".to_string()
        })?;
        if revision > MAX_SAFE_REVISION {
          return Err(
            "The --expected-revision value must be a non-negative safe integer.".to_string(),
          );
        }
        expected_revision = Some(revision);
        index += 2;
      }
      value if value.starts_with("--") => return Err(format!("Unknown option: {value}")),
      value => {
        positionals.push(value.to_string());
        index += 1;
      }
    }
  }
  if !json {
    return Err(format!("The {label} {command} command requires --json."));
  }

  match command {
    "list" => {
      if !positionals.is_empty() || all || ids.is_some() || out.is_some() || dry_run {
        return Err(format!(
          "The {label} list command takes no options other than --json."
        ));
      }
      if expected_revision.is_some() {
        return Err(format!(
          "The {label} list command does not accept --expected-revision."
        ));
      }
      Ok(ControlCommand::LibraryList {
        family: family.to_string(),
      })
    }
    "export" => {
      if !positionals.is_empty() {
        return Err(format!(
          "The {label} export command takes no positional arguments."
        ));
      }
      // Export is a read: it cannot conflict, and there is nothing to preview.
      if expected_revision.is_some() || dry_run {
        return Err(format!(
          "The {label} export command does not accept --expected-revision or --dry-run."
        ));
      }
      if all == ids.is_some() {
        return Err("Pass exactly one of --all or --ids.".to_string());
      }
      Ok(ControlCommand::LibraryExport {
        family: family.to_string(),
        ids,
        out,
      })
    }
    _ => {
      if positionals.len() != 1 || positionals[0].trim().is_empty() {
        return Err(format!(
          "Usage: plvs-cli {label} import <file|-> --json --expected-revision <n> [--dry-run]"
        ));
      }
      if all || ids.is_some() || out.is_some() {
        return Err(format!(
          "The {label} import command does not accept --all, --ids or --out."
        ));
      }
      if expected_revision.is_none() {
        return Err(format!(
          "The {label} import command requires --expected-revision."
        ));
      }
      Ok(ControlCommand::LibraryImport {
        family: family.to_string(),
        input: positionals.remove(0),
        expected_revision,
        dry_run,
      })
    }
  }
}

fn is_help(value: &str) -> bool {
  matches!(value, "--help" | "-h" | "help")
}

pub fn help_text() -> String {
  let usage = crate::cli_manifest::command_manifest()
    .map(|manifest| {
      manifest
        .commands
        .iter()
        .filter(|entry| entry.execution == "runningApp")
        .map(|entry| format!("  {}", entry.usage))
        .collect::<Vec<_>>()
        .join("\n")
    })
    .unwrap_or_default();
  format!(
    "PLVS CLI - Agent Control\n\nUsage:\n{usage}\n\nControls the already-running PLVS GUI with the same app identity as this CLI through its authenticated local endpoint.\nUse - to read one JSON document from stdin. This command family requires Agent Control\nto be enabled in PLVS Settings; it does not launch PLVS and does not use PATH discovery.\n\nExit codes:\n  0  success\n  1  runtime or system failure\n  2  app unavailable for control\n  3  invalid command input\n  4  current state refuses the operation\n  5  wait did not complete"
  )
}

pub fn family_help_text(command: &str) -> String {
  let usage = crate::cli_manifest::command_manifest()
    .map(|manifest| {
      manifest
        .commands
        .iter()
        .filter(|entry| entry.execution == "runningApp" && entry.family == command)
        .map(|entry| format!("  {}", entry.usage))
        .collect::<Vec<_>>()
        .join("\n")
    })
    .unwrap_or_default();

  debug_assert!(!usage.is_empty(), "missing help lines for {command}");
  format!(
    "PLVS CLI - {command}\n\nUsage:\n{usage}\n\nUse --json for stable machine-readable output. Read-only commands without file output also accept --format text. Use - to read one JSON document from stdin.\nRunning-app commands require Agent Control to be enabled and never launch PLVS.\nUse plvs-cli --help to list every command family."
  )
}

fn read_layout<R: Read>(input: &str, stdin: &mut R) -> Result<Value, String> {
  read_json_document(input, stdin, "layout")
}

fn read_json_document<R: Read>(input: &str, stdin: &mut R, subject: &str) -> Result<Value, String> {
  let mut bytes = Vec::new();
  if input == "-" {
    stdin
      .read_to_end(&mut bytes)
      .map_err(|error| format!("Unable to read {subject} JSON from stdin: {error}"))?;
  } else {
    bytes = fs::read(Path::new(input))
      .map_err(|error| format!("Unable to read {subject} JSON from {input}: {error}"))?;
  }
  let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
  serde_json::from_slice(bytes).map_err(|error| format!("Unable to parse {subject} JSON: {error}"))
}

#[derive(Debug, Clone)]
struct AppCall {
  app: DescriptorApp,
  response: Value,
}

trait ControlClient {
  fn call(&self, request: JsonRpcRequest) -> Result<AppCall, ControlFailure>;
}

struct LocalControlClient {
  instance_id: Option<String>,
  selection_error: Option<ControlFailure>,
}

fn test_identity_root() -> Option<std::path::PathBuf> {
  // The CLI side of `--plvs-test-app-data-root` in lib.rs, accepted by every build (ADR 0035).
  std::env::var_os("PLVS_TEST_IDENTITY_ROOT").map(std::path::PathBuf::from)
}

impl LocalControlClient {
  fn new(instance_id: Option<String>) -> Self {
    let selection_error = if instance_id.is_none() {
      live_instance_candidates()
        .ok()
        .filter(|instances| instances.len() > 1)
        .map(ControlFailure::instance_selection_required)
    } else {
      None
    };
    Self {
      instance_id,
      selection_error,
    }
  }

  fn descriptor(&self) -> Result<AgentControlDescriptor, DiscoveryError> {
    let Some(instance_id) = self.instance_id.as_deref() else {
      if let Some(identity_root) = test_identity_root() {
        let path =
          crate::agent_control::discovery::isolated_coordinator_descriptor_path(&identity_root);
        let coordinator = crate::coordinator::read_coordinator_descriptor(&identity_root)
          .map_err(|message| DiscoveryError::new(DiscoveryErrorKind::Missing, message))?;
        return read_instance_descriptor_at(
          &path,
          env!("PLVS_APP_ID"),
          &coordinator.instance_id,
          is_process_alive,
        );
      }
      let path = descriptor_path()?;
      return read_descriptor_at(&path, env!("PLVS_APP_ID"), is_process_alive);
    };
    if instance_id.is_empty()
      || !instance_id
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
      return Err(DiscoveryError::new(
        DiscoveryErrorKind::Malformed,
        "The selected PLVS instance ID is invalid.",
      ));
    }
    let identity_root = match test_identity_root() {
      Some(root) => root,
      None => crate::doctor::resolve_config_dir()
        .ok_or_else(|| {
          DiscoveryError::new(
            DiscoveryErrorKind::Unavailable,
            "The PLVS configuration directory is unavailable.",
          )
        })?
        .join("multi-instance"),
    };
    if crate::coordinator::read_coordinator_descriptor(&identity_root)
      .is_ok_and(|descriptor| descriptor.instance_id == instance_id)
    {
      match test_identity_root() {
        Some(_) => {
          let path =
            crate::agent_control::discovery::isolated_coordinator_descriptor_path(&identity_root);
          read_instance_descriptor_at(&path, env!("PLVS_APP_ID"), instance_id, is_process_alive)
        }
        None => {
          let path = descriptor_path()?;
          read_descriptor_at(&path, env!("PLVS_APP_ID"), is_process_alive)
        }
      }
    } else {
      let path = instance_descriptor_path(&identity_root, instance_id);
      read_instance_descriptor_at(&path, env!("PLVS_APP_ID"), instance_id, is_process_alive)
    }
  }
}

fn live_instance_candidates() -> Result<Vec<crate::coordinator::InstanceSummary>, String> {
  let root = match test_identity_root() {
    Some(root) => root,
    None => crate::doctor::resolve_config_dir()
      .ok_or_else(|| "The PLVS configuration directory is unavailable.".to_string())?
      .join("multi-instance"),
  };
  if !root.is_dir() {
    return Ok(Vec::new());
  }
  let registry = crate::coordinator::InstanceRegistry::open(&root)?;
  let _ = registry.remove_stale()?;
  Ok(crate::coordinator::summarize_instances(registry.list()?))
}

/// A discovery failure has several causes and they need different sentences. Only a missing
/// descriptor is ambiguous: it means either that the user never turned Agent Control on, or that
/// it is on and the app is closed, and an agent that cannot tell those apart sends the user to the
/// wrong fix. Every other kind is specific, and reporting it as a setting would hide a real fault
/// and point the user at a switch that is already on.
fn discovery_failure(error: &DiscoveryError, enabled: bool) -> ControlFailure {
  match error.kind {
    DiscoveryErrorKind::Missing if enabled => {
      ControlFailure::transport("appNotRunning", "PLVS is not running.".to_string(), None)
    }
    DiscoveryErrorKind::Missing => ControlFailure::transport(
      "agentControlDisabled",
      "Agent Control is disabled. Enable it in PLVS Settings.".to_string(),
      None,
    ),
    DiscoveryErrorKind::Stale => {
      ControlFailure::transport("appNotRunning", "PLVS is not running.".to_string(), None)
    }
    DiscoveryErrorKind::ProtocolMismatch => {
      ControlFailure::transport("protocolMismatch", error.to_string(), None)
    }
    DiscoveryErrorKind::Malformed | DiscoveryErrorKind::Unavailable | DiscoveryErrorKind::Io => {
      ControlFailure::transport("discoveryFailed", error.to_string(), None)
    }
  }
}

impl ControlClient for LocalControlClient {
  fn call(&self, request: JsonRpcRequest) -> Result<AppCall, ControlFailure> {
    if let Some(error) = self.selection_error.as_ref() {
      return Err(error.clone());
    }
    let enabled = test_identity_root()
      .as_deref()
      .map(crate::agent_control::toggle::read_enabled_from_identity_root)
      .unwrap_or_else(crate::agent_control::toggle::read_enabled_from_disk);
    if !enabled {
      return Err(discovery_failure(
        &DiscoveryError::new(DiscoveryErrorKind::Missing, "Agent Control is disabled."),
        false,
      ));
    }
    let descriptor = self
      .descriptor()
      .map_err(|error| discovery_failure(&error, enabled))?;
    call_descriptor(&descriptor, &request)
  }
}

fn call_descriptor(
  descriptor: &AgentControlDescriptor,
  request: &JsonRpcRequest,
) -> Result<AppCall, ControlFailure> {
  // The same budget the broker uses, plus a wider grace, so this end is always the last to give up
  // and the app's own answer is never replaced by a client-side timeout.
  let timeout = crate::agent_control::broker::frontend_budget(request)
    + crate::agent_control::broker::CLIENT_GRACE;
  let response = crate::agent_control::transport::call_with_timeout(descriptor, request, timeout)
    .map_err(|error| {
    let (reason, message) = match error.reason {
      crate::agent_control::transport::TransportErrorReason::Unauthorized => {
        ("authenticationFailed", error.to_string())
      }
      crate::agent_control::transport::TransportErrorReason::ConnectionFailed => {
        ("appNotRunning", "PLVS is not running.".to_string())
      }
      crate::agent_control::transport::TransportErrorReason::IoTimeout => {
        ("timeout", error.to_string())
      }
      _ => ("transportFailed", error.to_string()),
    };
    ControlFailure::transport(reason, message, Some(descriptor.app.clone()))
  })?;
  Ok(AppCall {
    app: descriptor.app.clone(),
    response,
  })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ControlError {
  code: String,
  message: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  details: Option<Value>,
}

#[derive(Debug, Clone)]
struct ControlFailure {
  error: Box<ControlError>,
  exit_code: u8,
}

impl ControlFailure {
  fn transport(code: &str, message: impl Into<String>, _app: Option<DescriptorApp>) -> Self {
    Self {
      error: Box::new(ControlError {
        code: code.to_string(),
        message: message.into(),
        details: None,
      }),
      exit_code: 2,
    }
  }

  fn invalid_arguments(message: impl Into<String>) -> Self {
    Self {
      error: Box::new(ControlError {
        code: "invalidArguments".to_string(),
        message: message.into(),
        details: None,
      }),
      exit_code: 3,
    }
  }

  fn instance_selection_required(instances: Vec<crate::coordinator::InstanceSummary>) -> Self {
    Self {
      error: Box::new(ControlError {
        code: "instanceSelectionRequired".to_string(),
        message:
          "Several PLVS workbenches are running. Choose one with --instance or PLVS_INSTANCE_ID."
            .to_string(),
        details: Some(serde_json::json!({ "instances": instances })),
      }),
      exit_code: 2,
    }
  }

  fn application(_app: DescriptorApp, error: ControlError, rpc_error_code: Option<i64>) -> Self {
    let exit_code = match (rpc_error_code, error.code.as_str()) {
      (Some(-32602), _)
      | (
        _,
        "revisionRequired"
        | "uiGenerationRequired"
        | "uiSurfaceNotFound"
        | "uiTargetNotFound"
        | "surfaceUnavailable"
        | "uiActionUnavailable"
        | "resourceNotFound"
        | "moduleNotFound"
        | "panelNotFound"
        | "axisNotFound"
        | "presetNotFound"
        | "themeNotFound"
        | "loudnessProfileNotFound"
        | "deviceNotFound"
        | "invalidProfile"
        | "invalidPermutation"
        | "fileSessionNotFound"
        | "fixtureNotFound"
        | "dockPanelNotFound"
        | "monitorNotFound"
        | "updateNotFound",
      ) => 3,
      (
        _,
        "revisionConflict"
        | "uiGenerationConflict"
        | "uiTargetNotVisible"
        | "uiConflict"
        | "uiBusy"
        | "editorActive"
        | "busy"
        | "operationNotAllowed"
        | "waitLimitReached"
        | "controlUnavailable"
        | "controlsUnavailable"
        | "axisUnavailable"
        | "transitionInProgress"
        | "analysisInProgress"
        | "dockActive"
        | "fileModeActive"
        | "fileAnalysisNotActive"
        | "fileAnalysisNotComplete"
        | "historyUnavailable"
        | "confirmationRequired"
        | "fileTrackSelectionRequired"
        | "channelConfigurationChanged"
        | "deviceInventoryChanged"
        | "deviceUnavailable"
        | "fixtureUnavailable"
        | "fixtureConflict"
        | "fixtureResetUnsafe"
        | "windowSizeUnavailable"
        | "windowPositionUnavailable"
        | "windowMinimized"
        | "windowHidden"
        | "quitRefused"
        | "workbenchUnavailable"
        | "updateVersionMismatch"
        | "updateInstallationUnsupported"
        | "updateUnavailable",
      ) => 4,
      (_, "timeout" | "cancelled" | "uiNotSettled") => 5,
      _ => 1,
    };
    Self {
      error: Box::new(error),
      exit_code,
    }
  }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ControlReport {
  schema_version: u32,
  ok: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  result: Option<Value>,
  #[serde(skip_serializing_if = "Option::is_none")]
  error: Option<ControlError>,
}

fn command_name(command: &ControlCommand) -> String {
  match command {
    ControlCommand::Text(command) => command_name(command),
    ControlCommand::Paced { inner, .. } => command_name(inner),
    ControlCommand::Help | ControlCommand::FamilyHelp(_) => {
      unreachable!("help does not have a wire method")
    }
    ControlCommand::Capabilities => "app.capabilities".to_string(),
    ControlCommand::Inspect => "app.inspect".to_string(),
    ControlCommand::UiInspect => "ui.inspect".to_string(),
    ControlCommand::UiShowSettings { .. } => "ui.show.settings".to_string(),
    ControlCommand::UiShowPanelSettings { .. } => "ui.show.panelSettings".to_string(),
    ControlCommand::UiShowThemeEditor { .. } => "ui.show.themeEditor".to_string(),
    ControlCommand::UiShowLoudnessProfileEditor { .. } => {
      "ui.show.loudnessProfileEditor".to_string()
    }
    ControlCommand::UiShowFeedback { .. } => "ui.show.feedback".to_string(),
    ControlCommand::UiShowToolbarMenu { .. } => "ui.show.toolbarMenu".to_string(),
    ControlCommand::UiShowDockToolbar { .. } => "ui.show.dockToolbar".to_string(),
    ControlCommand::UiQuickTour { action, .. } => format!("ui.quickTour.{action}"),
    ControlCommand::NamedParams { method, .. } | ControlCommand::UiShowNamed { method, .. } => {
      method.clone()
    }
    ControlCommand::UiTargets => "ui.targets".to_string(),
    ControlCommand::UiLocate { .. } => "ui.locate".to_string(),
    ControlCommand::PointerMove { .. } => "pointer.move".to_string(),
    ControlCommand::PanelGesture { method, .. } => method.clone(),
    ControlCommand::UiDecide { .. } => "ui.decide".to_string(),
    ControlCommand::UiClose { .. } => "ui.close".to_string(),
    ControlCommand::TrayInspect => "tray.inspect".to_string(),
    ControlCommand::TrayAction { action, .. } => format!("tray.{action}"),
    ControlCommand::WindowInspect => "window.inspect".to_string(),
    ControlCommand::WindowResize { .. } => "window.resize".to_string(),
    ControlCommand::WindowMove { .. } => "window.move".to_string(),
    ControlCommand::WindowVisibility { method, .. } => method.clone(),
    ControlCommand::WorkbenchLifecycle { method, .. } => method.clone(),
    ControlCommand::UpdateInspect => "update.inspect".to_string(),
    ControlCommand::UpdateCheck { .. } => "update.check".to_string(),
    ControlCommand::UpdateShowDetails { .. } => "update.showDetails".to_string(),
    ControlCommand::UpdateInstall { .. } => "update.install".to_string(),
    ControlCommand::UiCancel { .. } => "ui.cancel".to_string(),
    ControlCommand::EditorDraftRead { method, .. }
    | ControlCommand::EditorDraftMutation { method, .. } => method.clone(),
    ControlCommand::DevFixtureEstablish { .. } => "dev.fixture.establish".to_string(),
    ControlCommand::DevFixtureReset { .. } => "dev.fixture.reset".to_string(),
    ControlCommand::DevPerformanceInspect => "dev.performance.inspect".to_string(),
    ControlCommand::DevPerformanceStall { .. } => "dev.performance.stall".to_string(),
    ControlCommand::DevUpdatePreferences { .. } => "dev.update.preferences".to_string(),
    ControlCommand::DevUpdateOpen { .. } => "dev.update.open".to_string(),
    ControlCommand::DevUpdateConfirm { .. } => "dev.update.confirm".to_string(),
    ControlCommand::DevUpdateQuit { .. } => "dev.update.quit".to_string(),
    ControlCommand::MeasurementRead { method } => method.clone(),
    ControlCommand::MeasurementSpectrum { .. } => "measurement.spectrum".to_string(),
    ControlCommand::MeasurementWait { .. } => "measurement.wait".to_string(),
    ControlCommand::MeasurementWaitUntil { .. } => "measurement.waitUntil".to_string(),
    ControlCommand::ViewRead { method } | ControlCommand::ViewMutation { method, .. } => {
      method.clone()
    }
    ControlCommand::ModuleList => "module.list".to_string(),
    ControlCommand::ModuleDescribe { .. } => "module.describe".to_string(),
    ControlCommand::PanelDescribe { .. } => "panel.describe".to_string(),
    ControlCommand::WorkspaceApply { .. } => "workspace.applyLayout".to_string(),
    ControlCommand::WorkspaceReset { .. } => "workspace.reset".to_string(),
    ControlCommand::PanelUpdate { .. } => "panel.update".to_string(),
    ControlCommand::PanelReset { .. } => "panel.reset".to_string(),
    ControlCommand::AxisDescribe => "axis.describe".to_string(),
    ControlCommand::AxisInspect => "axis.inspect".to_string(),
    ControlCommand::AxisSharedUpdate { .. } => "axis.shared.update".to_string(),
    ControlCommand::AxisSharedReset { .. } => "axis.shared.reset".to_string(),
    ControlCommand::AxisPanelUpdate { .. } => "axis.panel.update".to_string(),
    ControlCommand::AxisPanelReset { .. } => "axis.panel.reset".to_string(),
    ControlCommand::PresetList => "preset.list".to_string(),
    ControlCommand::PresetDescribe { .. } => "preset.describe".to_string(),
    ControlCommand::PresetSave { .. } => "preset.save".to_string(),
    ControlCommand::PresetUpdate { .. } => "preset.update".to_string(),
    ControlCommand::PresetApply { .. } => "preset.apply".to_string(),
    ControlCommand::PresetRename { .. } => "preset.rename".to_string(),
    ControlCommand::PresetDelete { .. } => "preset.delete".to_string(),
    ControlCommand::PresetReorder { .. } => "preset.reorder".to_string(),
    ControlCommand::LibraryList { family } => format!("{family}.list"),
    ControlCommand::LibraryExport { family, .. } => format!("{family}.export"),
    ControlCommand::LibraryImport { family, .. } => format!("{family}.import"),
    ControlCommand::ThemeRead { method, .. } | ControlCommand::ThemeMutation { method, .. } => {
      method.clone()
    }
    ControlCommand::LoudnessProfileDescribe { .. } => "loudnessProfile.describe".to_string(),
    ControlCommand::LoudnessProfileMutation { method, .. } => method.clone(),
    ControlCommand::ConfigExport { .. } => "config.export".to_string(),
    ControlCommand::ConfigReset { .. } => "config.reset".to_string(),
    ControlCommand::ConfigImport { .. } => "config.import".to_string(),
    ControlCommand::SettingsDescribe => "settings.describe".to_string(),
    ControlCommand::SettingsInspect => "settings.inspect".to_string(),
    ControlCommand::DeviceRead { method } => method.clone(),
    ControlCommand::MixCommand { method, .. } => method.clone(),
    ControlCommand::DeviceSelect { .. } => "device.select".to_string(),
    ControlCommand::TransportInspect => "transport.inspect".to_string(),
    ControlCommand::TransportBatch { action, .. } => format!("transport.file.batch.{action}"),
    ControlCommand::TransportStatisticsExport { .. } => {
      "transport.file.exportStatistics".to_string()
    }
    ControlCommand::TransportFileWait { .. } => "transport.file.wait".to_string(),
    ControlCommand::TransportReport { .. } => "transport.file.report".to_string(),
    ControlCommand::TransportMutation { method, .. } => method.clone(),
    ControlCommand::DockRead { method } => method.clone(),
    ControlCommand::DockCommand(command) => command.method.clone(),
    ControlCommand::VisualDescribe => "visual.describe".to_string(),
    ControlCommand::VisualScreenshot { .. } => "visual.screenshot".to_string(),
    ControlCommand::VisualRecordingStart { .. } => "visual.recording.start".to_string(),
    ControlCommand::VisualRecordingInspect { .. } => "visual.recording.inspect".to_string(),
    ControlCommand::VisualRecordingWait { .. } => "visual.recording.wait".to_string(),
    ControlCommand::VisualRecordingStop { .. } => "visual.recording.stop".to_string(),
    ControlCommand::SettingsUpdate { .. } => "settings.update".to_string(),
    ControlCommand::Wait { .. } => "app.wait".to_string(),
  }
}

fn mutation_params<const N: usize>(
  fields: [(&str, Value); N],
  expected_revision: Option<u64>,
  dry_run: bool,
) -> Value {
  let mut params = serde_json::Map::from_iter(
    fields
      .into_iter()
      .map(|(key, value)| (key.to_string(), value)),
  );
  params.insert("dryRun".to_string(), Value::Bool(dry_run));
  if let Some(revision) = expected_revision {
    params.insert("expectedRevision".to_string(), Value::from(revision));
  }
  Value::Object(params)
}

fn request_for_command<R: Read>(
  command: &ControlCommand,
  stdin: &mut R,
) -> Result<JsonRpcRequest, ControlFailure> {
  if let ControlCommand::Text(command) = command {
    return request_for_command(command, stdin);
  }
  if let ControlCommand::Paced {
    inner,
    steps,
    duration_ms,
  } = command
  {
    let mut request = request_for_command(inner, stdin)?;
    if let Some(params) = request.params.as_object_mut() {
      params.insert("steps".to_string(), Value::from(*steps));
      params.insert("durationMs".to_string(), Value::from(*duration_ms));
    }
    return Ok(request);
  }
  let method = command_name(command);
  let params = match command {
    ControlCommand::Capabilities
    | ControlCommand::Inspect
    | ControlCommand::UiInspect
    | ControlCommand::WindowInspect
    | ControlCommand::TrayInspect
    | ControlCommand::UpdateInspect
    | ControlCommand::UiTargets
    | ControlCommand::MeasurementRead { .. }
    | ControlCommand::ViewRead { .. }
    | ControlCommand::ModuleList
    | ControlCommand::AxisDescribe
    | ControlCommand::AxisInspect
    | ControlCommand::PresetList
    | ControlCommand::LibraryList { .. }
    | ControlCommand::ConfigExport { .. }
    | ControlCommand::SettingsDescribe
    | ControlCommand::SettingsInspect
    | ControlCommand::DeviceRead { .. }
    | ControlCommand::TransportInspect
    | ControlCommand::VisualDescribe => serde_json::json!({}),
    ControlCommand::MixCommand { params, .. } => params.clone(),
    ControlCommand::EditorDraftRead {
      kind,
      surface_id: Some(surface_id),
      ..
    } => serde_json::json!({ "kind": kind, "surfaceId": surface_id }),
    ControlCommand::EditorDraftRead {
      kind,
      surface_id: None,
      ..
    } => serde_json::json!({ "kind": kind }),
    ControlCommand::EditorDraftMutation {
      kind,
      surface_id,
      input,
      decision_surface_id,
      expected_revision,
      expected_ui_generation,
      expected_draft_generation,
      ..
    } => {
      let mut params = serde_json::Map::from_iter([
        ("kind".to_string(), Value::String(kind.clone())),
        ("surfaceId".to_string(), Value::String(surface_id.clone())),
        (
          "expectedRevision".to_string(),
          Value::from(*expected_revision),
        ),
        (
          "expectedUiGeneration".to_string(),
          Value::from(*expected_ui_generation),
        ),
        (
          "expectedDraftGeneration".to_string(),
          Value::from(*expected_draft_generation),
        ),
      ]);
      if let Some(input) = input {
        let patch = read_json_document(input, stdin, "editor draft patch")
          .map_err(ControlFailure::invalid_arguments)?;
        params.insert("patch".to_string(), patch);
      }
      if let Some(decision_surface_id) = decision_surface_id {
        params.insert(
          "decisionSurfaceId".to_string(),
          Value::String(decision_surface_id.clone()),
        );
      }
      Value::Object(params)
    }
    ControlCommand::UiShowSettings {
      section,
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "section": section,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::UiShowPanelSettings {
      panel_id,
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "panelId": panel_id,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::UiShowThemeEditor {
      mode,
      theme_id,
      page,
      expected_revision,
      expected_ui_generation,
    } => {
      let mut params = serde_json::Map::from_iter([
        ("mode".to_string(), Value::String(mode.clone())),
        (
          "expectedRevision".to_string(),
          Value::from(*expected_revision),
        ),
        (
          "expectedUiGeneration".to_string(),
          Value::from(*expected_ui_generation),
        ),
      ]);
      if let Some(theme_id) = theme_id {
        params.insert("themeId".to_string(), Value::String(theme_id.clone()));
      }
      if let Some(page) = page {
        params.insert("page".to_string(), Value::String(page.clone()));
      }
      Value::Object(params)
    }
    ControlCommand::UiShowLoudnessProfileEditor {
      mode,
      profile_id,
      expected_revision,
      expected_ui_generation,
    } => {
      let mut params = serde_json::Map::from_iter([
        ("mode".to_string(), Value::String(mode.clone())),
        (
          "expectedRevision".to_string(),
          Value::from(*expected_revision),
        ),
        (
          "expectedUiGeneration".to_string(),
          Value::from(*expected_ui_generation),
        ),
      ]);
      if let Some(profile_id) = profile_id {
        params.insert("profileId".to_string(), Value::String(profile_id.clone()));
      }
      Value::Object(params)
    }
    ControlCommand::UiShowFeedback {
      expected_revision,
      expected_ui_generation,
    }
    | ControlCommand::UiShowDockToolbar {
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::UiQuickTour {
      expected_revision,
      expected_ui_generation,
      ..
    } => serde_json::json!({
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::NamedParams { params, .. } => params.clone(),
    ControlCommand::UiLocate { target } => serde_json::json!({ "target": target }),
    ControlCommand::UiShowNamed {
      field,
      expected_revision,
      expected_ui_generation,
      ..
    } => {
      let mut params = serde_json::json!({
        "expectedRevision": expected_revision,
        "expectedUiGeneration": expected_ui_generation,
      });
      if let Some((name, value)) = field {
        params[name.as_str()] = Value::String(value.clone());
      }
      params
    }
    ControlCommand::MeasurementSpectrum {
      panel_id,
      resolution,
    } => {
      let mut params = serde_json::json!({ "panelId": panel_id });
      if let Some(resolution) = resolution {
        params["resolution"] = Value::String(resolution.clone());
      }
      params
    }
    ControlCommand::PanelGesture {
      panel_id,
      duration_ms,
      expected_revision,
      ..
    } => {
      let mut params = serde_json::json!({
        "panelId": panel_id,
        "expectedRevision": expected_revision,
      });
      if let Some(duration_ms) = duration_ms {
        params["durationMs"] = Value::from(*duration_ms);
      }
      params
    }
    ControlCommand::PointerMove {
      target,
      duration_ms,
      expected_revision,
    } => {
      let mut params = serde_json::json!({
        "target": target,
        "expectedRevision": expected_revision,
      });
      if let Some(duration_ms) = duration_ms {
        params["durationMs"] = Value::from(*duration_ms);
      }
      params
    }
    ControlCommand::UiShowToolbarMenu {
      menu,
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "menu": menu,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::UiDecide {
      surface_id,
      choice,
      expected_revision,
      expected_ui_generation,
      dry_run,
    } => serde_json::json!({
      "surfaceId": surface_id,
      "choice": choice,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
      "dryRun": dry_run,
    }),
    ControlCommand::UiClose {
      surface_id,
      expected_revision,
      expected_ui_generation,
    }
    | ControlCommand::UiCancel {
      surface_id,
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "surfaceId": surface_id,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::WindowResize {
      width,
      height,
      expected_revision,
    } => serde_json::json!({
      "width": width,
      "height": height,
      "expectedRevision": expected_revision,
    }),
    ControlCommand::TrayAction {
      item,
      expected_revision,
      expected_ui_generation,
      ..
    } => {
      let mut params = serde_json::json!({
        "expectedRevision": expected_revision,
        "expectedUiGeneration": expected_ui_generation,
      });
      if let Some(item) = item {
        params["item"] = serde_json::json!(item);
      }
      params
    }
    ControlCommand::UpdateShowDetails {
      version,
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "version": version,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::UpdateInstall {
      version,
      expected_revision,
    } => serde_json::json!({
      "version": version,
      "expectedRevision": expected_revision,
    }),
    ControlCommand::WindowMove {
      monitor,
      x,
      y,
      expected_revision,
    } => serde_json::json!({
      "monitor": monitor,
      "x": x,
      "y": y,
      "expectedRevision": expected_revision,
    }),
    ControlCommand::WindowVisibility {
      expected_revision, ..
    }
    | ControlCommand::WorkbenchLifecycle {
      expected_revision, ..
    }
    | ControlCommand::UpdateCheck { expected_revision } => {
      serde_json::json!({ "expectedRevision": expected_revision })
    }
    ControlCommand::DevFixtureEstablish {
      name,
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "name": name,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::DevFixtureReset {
      fixture_id,
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "fixtureId": fixture_id,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::DevPerformanceInspect => serde_json::json!({}),
    ControlCommand::DevPerformanceStall { milliseconds } => {
      serde_json::json!({ "milliseconds": milliseconds })
    }
    ControlCommand::DevUpdatePreferences {
      surface_id,
      auto_check,
      auto_download,
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "surfaceId": surface_id,
      "autoCheck": auto_check,
      "autoDownload": auto_download,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::DevUpdateOpen {
      expected_revision,
      expected_ui_generation,
    }
    | ControlCommand::DevUpdateQuit {
      expected_revision,
      expected_ui_generation,
    } => {
      serde_json::json!({
        "expectedRevision": expected_revision,
        "expectedUiGeneration": expected_ui_generation,
      })
    }
    ControlCommand::DevUpdateConfirm {
      surface_id,
      expected_revision,
      expected_ui_generation,
    } => serde_json::json!({
      "surfaceId": surface_id,
      "expectedRevision": expected_revision,
      "expectedUiGeneration": expected_ui_generation,
    }),
    ControlCommand::TransportFileWait {
      session_id,
      run_id,
      timeout_ms,
    } => {
      serde_json::json!({ "sessionId": session_id, "runId": run_id, "timeoutMs": timeout_ms })
    }
    ControlCommand::TransportStatisticsExport { input, .. } => {
      let document = read_json_document(input, stdin, "File Statistics selection")
        .map_err(ControlFailure::invalid_arguments)?;
      let Some(object) = document.as_object() else {
        return Err(ControlFailure::invalid_arguments(
          "Expected a File Statistics selection object.",
        ));
      };
      if object.len() != 1 || !object.contains_key("sessionIds") {
        return Err(ControlFailure::invalid_arguments(
          "The File Statistics selection requires only sessionIds.",
        ));
      }
      document
    }
    ControlCommand::TransportReport {
      session_id,
      report_format,
      ..
    } => match report_format {
      Some(format) => serde_json::json!({ "sessionId": session_id, "reportFormat": format }),
      None => serde_json::json!({ "sessionId": session_id }),
    },
    ControlCommand::ModuleDescribe { module_id } => {
      serde_json::json!({ "moduleId": module_id })
    }
    ControlCommand::ThemeRead { theme_id, .. } => match theme_id {
      Some(theme_id) => serde_json::json!({ "themeId": theme_id }),
      None => serde_json::json!({}),
    },
    ControlCommand::ThemeMutation {
      method,
      theme_id,
      name,
      input,
      expected_revision,
      dry_run,
    } => {
      let mut params = serde_json::Map::new();
      if let Some(theme_id) = theme_id {
        params.insert("themeId".to_string(), Value::String(theme_id.clone()));
      }
      if let Some(name) = name {
        params.insert("name".to_string(), Value::String(name.clone()));
      }
      if let Some(input) = input {
        let document = read_json_document(
          input,
          stdin,
          if method == "theme.reorder" {
            "Theme order"
          } else {
            "Theme document"
          },
        )
        .map_err(ControlFailure::invalid_arguments)?;
        if method == "theme.reorder" {
          if !document.is_array() {
            return Err(ControlFailure::invalid_arguments(
              "Theme order JSON must be an array of Theme IDs.",
            ));
          }
          params.insert("themeIds".to_string(), document);
        } else {
          params.insert("document".to_string(), document);
        }
      }
      params.insert("dryRun".to_string(), Value::Bool(*dry_run));
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      Value::Object(params)
    }
    ControlCommand::LoudnessProfileDescribe { profile_id } => {
      serde_json::json!({ "profileId": profile_id })
    }
    ControlCommand::LoudnessProfileMutation {
      method,
      profile_id,
      name,
      input,
      expected_revision,
      dry_run,
    } => {
      let mut params = serde_json::Map::new();
      if let Some(profile_id) = profile_id {
        params.insert("profileId".to_string(), Value::String(profile_id.clone()));
      }
      if let Some(name) = name {
        params.insert("name".to_string(), Value::String(name.clone()));
      }
      if let Some(input) = input {
        let document = read_json_document(
          input,
          stdin,
          if method == "loudnessProfile.reorder" {
            "Loudness Profile order"
          } else {
            "Loudness Profile document"
          },
        )
        .map_err(ControlFailure::invalid_arguments)?;
        if method == "loudnessProfile.reorder" {
          if !document.is_array() {
            return Err(ControlFailure::invalid_arguments(
              "Loudness Profile order JSON must be an array of Profile IDs.",
            ));
          }
          params.insert("profileIds".to_string(), document);
        } else {
          params.insert("document".to_string(), document);
        }
      }
      params.insert("dryRun".to_string(), Value::Bool(*dry_run));
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      Value::Object(params)
    }
    ControlCommand::ConfigReset {
      expected_revision,
      dry_run,
    } => serde_json::json!({
      "expectedRevision": expected_revision,
      "dryRun": dry_run,
    }),
    ControlCommand::ConfigImport {
      input,
      expected_revision,
      dry_run,
    } => {
      let configuration = read_json_document(input, stdin, "configuration")
        .map_err(ControlFailure::invalid_arguments)?;
      mutation_params(
        [("configuration", configuration)],
        *expected_revision,
        *dry_run,
      )
    }
    ControlCommand::DockRead { .. } => serde_json::json!({}),
    ControlCommand::DockCommand(command) => command.params(stdin)?,
    ControlCommand::VisualScreenshot {
      target,
      panel_id,
      target_id,
      expected_revision,
      expected_ui_generation,
      ..
    } => {
      let mut target_value =
        serde_json::Map::from_iter([("kind".to_string(), Value::String(target.clone()))]);
      if let Some(panel_id) = panel_id {
        target_value.insert("panelId".to_string(), Value::String(panel_id.clone()));
      }
      if let Some(target_id) = target_id {
        target_value.insert("targetId".to_string(), Value::String(target_id.clone()));
      }
      let mut params =
        serde_json::Map::from_iter([("target".to_string(), Value::Object(target_value))]);
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      if let Some(generation) = expected_ui_generation {
        params.insert("expectedUiGeneration".to_string(), Value::from(*generation));
      }
      Value::Object(params)
    }
    ControlCommand::VisualRecordingStart {
      target,
      audio,
      cursor,
      indicator,
      fps,
      max_duration_seconds,
      expected_revision,
    } => {
      let mut params = serde_json::Map::from_iter([
        ("target".to_string(), serde_json::json!({ "kind": target })),
        ("cursor".to_string(), Value::String(cursor.clone())),
        ("indicator".to_string(), Value::String(indicator.clone())),
        ("fps".to_string(), Value::from(*fps)),
        (
          "maxDurationSeconds".to_string(),
          Value::from(*max_duration_seconds),
        ),
      ]);
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      if let Some(audio) = audio {
        params.insert("audio".to_string(), Value::String(audio.clone()));
      }
      Value::Object(params)
    }
    ControlCommand::VisualRecordingInspect { recording_id }
    | ControlCommand::VisualRecordingStop {
      recording_id,
      out: _,
    } => serde_json::json!({ "recordingId": recording_id }),
    ControlCommand::VisualRecordingWait {
      recording_id,
      timeout_ms,
      ..
    } => serde_json::json!({ "recordingId": recording_id, "timeoutMs": timeout_ms }),
    ControlCommand::TransportBatch {
      input,
      item_id,
      track_index,
      expected_revision,
      ..
    } => {
      let mut params = serde_json::Map::new();
      if let Some(input) = input {
        let document = read_json_document(input, stdin, "File batch paths")
          .map_err(ControlFailure::invalid_arguments)?;
        let paths = document
          .as_array()
          .filter(|paths| !paths.is_empty() && paths.len() <= 128)
          .ok_or_else(|| {
            ControlFailure::invalid_arguments("Expected an array of 1 to 128 file paths.")
          })?;
        let paths = paths
          .iter()
          .map(|path| {
            let path = path
              .as_str()
              .filter(|path| !path.trim().is_empty())
              .ok_or_else(|| {
                ControlFailure::invalid_arguments("Expected a non-empty file path.")
              })?;
            let path = std::path::absolute(path)
              .map_err(|error| ControlFailure::invalid_arguments(error.to_string()))?;
            Ok(Value::String(path.to_string_lossy().into_owned()))
          })
          .collect::<Result<Vec<_>, ControlFailure>>()?;
        params.insert("paths".to_string(), Value::Array(paths));
      }
      if let Some(value) = item_id {
        params.insert("itemId".to_string(), Value::from(*value));
      }
      if let Some(value) = track_index {
        params.insert("trackIndex".to_string(), Value::from(*value));
      }
      if let Some(value) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*value));
      }
      Value::Object(params)
    }
    ControlCommand::TransportMutation {
      method,
      target_key,
      target,
      expected_revision,
      allow_stop_file_analysis,
      track_index,
      dry_run,
    } => {
      let mut params = serde_json::Map::new();
      if let (Some(key), Some(value)) = (target_key, target) {
        let value = if method == "transport.file.analyze" {
          let canonical = fs::canonicalize(Path::new(value)).map_err(|error| {
            ControlFailure::invalid_arguments(format!(
              "Unable to resolve audio path {value}: {error}"
            ))
          })?;
          Value::String(canonical.to_string_lossy().into_owned())
        } else if method == "transport.snapshot.select" {
          Value::from(value.parse::<f64>().map_err(|_| {
            ControlFailure::invalid_arguments(
              "The --offset-sec value must be a finite non-negative number.",
            )
          })?)
        } else {
          Value::String(value.clone())
        };
        params.insert(key.clone(), value);
      }
      if !is_transport_action(method) {
        params.insert("dryRun".to_string(), Value::Bool(*dry_run));
      }
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      if *allow_stop_file_analysis {
        params.insert("allowStopFileAnalysis".to_string(), Value::Bool(true));
      }
      if let Some(track) = track_index {
        params.insert("trackIndex".to_string(), Value::from(*track));
      }
      Value::Object(params)
    }
    ControlCommand::DeviceSelect {
      device_id,
      expected_revision,
      expected_generation,
      allow_measurement_restart,
      dry_run,
    } => {
      let mut params = serde_json::Map::from_iter([
        ("deviceId".to_string(), Value::String(device_id.clone())),
        ("dryRun".to_string(), Value::Bool(*dry_run)),
        (
          "allowMeasurementRestart".to_string(),
          Value::Bool(*allow_measurement_restart),
        ),
      ]);
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      if let Some(generation) = expected_generation {
        params.insert("expectedGeneration".to_string(), Value::from(*generation));
      }
      Value::Object(params)
    }
    ControlCommand::PresetDescribe { preset_id } => {
      serde_json::json!({ "presetId": preset_id })
    }
    ControlCommand::PresetSave {
      name,
      expected_revision,
      dry_run,
    } => mutation_params(
      [("name", Value::String(name.clone()))],
      *expected_revision,
      *dry_run,
    ),
    ControlCommand::PresetUpdate {
      preset_id,
      expected_revision,
      dry_run,
    } => mutation_params(
      [("presetId", Value::String(preset_id.clone()))],
      *expected_revision,
      *dry_run,
    ),
    ControlCommand::PresetApply {
      preset_id,
      expected_revision,
      dry_run,
    } => mutation_params(
      [("presetId", Value::String(preset_id.clone()))],
      *expected_revision,
      *dry_run,
    ),
    ControlCommand::PresetRename {
      preset_id,
      name,
      expected_revision,
      dry_run,
    } => mutation_params(
      [
        ("presetId", Value::String(preset_id.clone())),
        ("name", Value::String(name.clone())),
      ],
      *expected_revision,
      *dry_run,
    ),
    ControlCommand::PresetDelete {
      preset_id,
      expected_revision,
      dry_run,
    } => mutation_params(
      [("presetId", Value::String(preset_id.clone()))],
      *expected_revision,
      *dry_run,
    ),
    ControlCommand::PresetReorder {
      input,
      expected_revision,
      dry_run,
    } => {
      let document = read_json_document(input, stdin, "preset order")
        .map_err(ControlFailure::invalid_arguments)?;
      let preset_ids = document
        .as_object()
        .and_then(|object| object.get("presetIds"))
        .cloned()
        .ok_or_else(|| {
          ControlFailure::invalid_arguments(
            "Preset order JSON must be an object containing presetIds.",
          )
        })?;
      mutation_params([("presetIds", preset_ids)], *expected_revision, *dry_run)
    }
    // A whole-library export omits `ids` entirely: the frontend reads an absent `ids` as the whole
    // library and rejects any value that is not a non-empty array of ids.
    ControlCommand::LibraryExport { ids, .. } => match ids {
      Some(values) => serde_json::json!({ "ids": values }),
      None => serde_json::json!({}),
    },
    ControlCommand::LibraryImport {
      input,
      expected_revision,
      dry_run,
      ..
    } => {
      let pack = read_json_document(input, stdin, "library pack")
        .map_err(ControlFailure::invalid_arguments)?;
      mutation_params([("pack", pack)], *expected_revision, *dry_run)
    }
    ControlCommand::SettingsUpdate {
      input,
      expected_revision,
      allow_measurement_restart,
      dry_run,
    } => {
      let patch = read_json_document(input, stdin, "Settings patch")
        .map_err(ControlFailure::invalid_arguments)?;
      let mut params = serde_json::Map::from_iter([
        ("patch".to_string(), patch),
        ("dryRun".to_string(), Value::Bool(*dry_run)),
        (
          "allowMeasurementRestart".to_string(),
          Value::Bool(*allow_measurement_restart),
        ),
      ]);
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      Value::Object(params)
    }
    ControlCommand::Wait {
      after_revision,
      timeout_ms,
    } => serde_json::json!({ "afterRevision": after_revision, "timeoutMs": timeout_ms }),
    ControlCommand::MeasurementWait {
      after_generation,
      after_sequence,
      timeout_ms,
    } => {
      let mut params = serde_json::Map::from_iter([
        (
          "afterGeneration".to_string(),
          Value::from(*after_generation),
        ),
        ("timeoutMs".to_string(), Value::from(*timeout_ms)),
      ]);
      if let Some(sequence) = after_sequence {
        params.insert("afterSequence".to_string(), Value::from(*sequence));
      }
      Value::Object(params)
    }
    ControlCommand::MeasurementWaitUntil { input, timeout_ms } => {
      let predicate = read_json_document(input, stdin, "measurement predicate")
        .map_err(ControlFailure::invalid_arguments)?;
      serde_json::json!({ "predicate": predicate, "timeoutMs": timeout_ms })
    }
    ControlCommand::ViewMutation {
      input,
      expected_revision,
      dry_run,
      ..
    } => {
      let mut params = serde_json::Map::from_iter([
        (
          "expectedRevision".to_string(),
          Value::from(*expected_revision),
        ),
        ("dryRun".to_string(), Value::Bool(*dry_run)),
      ]);
      if let Some(input) = input {
        let patch = read_json_document(input, stdin, "View patch")
          .map_err(ControlFailure::invalid_arguments)?;
        params.insert("patch".to_string(), patch);
      }
      Value::Object(params)
    }
    ControlCommand::PanelDescribe { panel_id } => {
      serde_json::json!({ "panelId": panel_id })
    }
    ControlCommand::WorkspaceReset {
      expected_revision,
      dry_run,
    } => serde_json::json!({ "expectedRevision": expected_revision, "dryRun": dry_run }),
    ControlCommand::WorkspaceApply {
      input,
      expected_revision,
      dry_run,
    } => {
      let layout = read_layout(input, stdin).map_err(ControlFailure::invalid_arguments)?;
      let mut params = serde_json::Map::from_iter([
        ("layout".to_string(), layout),
        ("dryRun".to_string(), Value::Bool(*dry_run)),
      ]);
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      Value::Object(params)
    }
    ControlCommand::PanelUpdate {
      panel_id,
      input,
      expected_revision,
      dry_run,
    } => {
      let patch = read_json_document(input, stdin, "panel controls")
        .map_err(ControlFailure::invalid_arguments)?;
      let mut params = serde_json::Map::from_iter([
        ("panelId".to_string(), Value::String(panel_id.clone())),
        ("patch".to_string(), patch),
        ("dryRun".to_string(), Value::Bool(*dry_run)),
      ]);
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      Value::Object(params)
    }
    ControlCommand::PanelReset {
      panel_id,
      expected_revision,
      dry_run,
    } => {
      let mut params = serde_json::Map::from_iter([
        ("panelId".to_string(), Value::String(panel_id.clone())),
        ("dryRun".to_string(), Value::Bool(*dry_run)),
      ]);
      if let Some(revision) = expected_revision {
        params.insert("expectedRevision".to_string(), Value::from(*revision));
      }
      Value::Object(params)
    }
    ControlCommand::AxisSharedUpdate {
      kind,
      input,
      expected_revision,
      dry_run,
    } => {
      let range = read_json_document(input, stdin, "axis range")
        .map_err(ControlFailure::invalid_arguments)?;
      mutation_params(
        [("kind", Value::String(kind.clone())), ("range", range)],
        *expected_revision,
        *dry_run,
      )
    }
    ControlCommand::AxisSharedReset {
      kind,
      expected_revision,
      dry_run,
    } => mutation_params(
      [("kind", Value::String(kind.clone()))],
      *expected_revision,
      *dry_run,
    ),
    ControlCommand::AxisPanelUpdate {
      panel_id,
      kind,
      input,
      expected_revision,
      dry_run,
    } => {
      let patch = read_json_document(input, stdin, "panel axis")
        .map_err(ControlFailure::invalid_arguments)?;
      mutation_params(
        [
          ("panelId", Value::String(panel_id.clone())),
          ("kind", Value::String(kind.clone())),
          ("patch", patch),
        ],
        *expected_revision,
        *dry_run,
      )
    }
    ControlCommand::AxisPanelReset {
      panel_id,
      kind,
      expected_revision,
      dry_run,
    } => mutation_params(
      [
        ("panelId", Value::String(panel_id.clone())),
        ("kind", Value::String(kind.clone())),
      ],
      *expected_revision,
      *dry_run,
    ),
    ControlCommand::Help
    | ControlCommand::FamilyHelp(_)
    | ControlCommand::Text(_)
    | ControlCommand::Paced { .. } => {
      unreachable!("help does not create a request")
    }
  };
  Ok(JsonRpcRequest {
    id: format!(
      "cli-{}-{}",
      std::process::id(),
      REQUEST_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ),
    method,
    params,
  })
}

/// Flattens the JSON-RPC error payload into the reported `details`.
///
/// The payload nests the real details one level down and repeats the reason that the report
/// already carries at the top level, so a caller had to read `error.details.details.issues` to
/// reach what the contract documents as `error.details.issues`. Keep `path`, which says which part
/// of the request was rejected, and let a detail of the same name win.
fn public_error_details(data: &Value) -> Option<Value> {
  let mut merged = serde_json::Map::new();
  if let Some(path) = data.get("path").and_then(Value::as_str) {
    merged.insert("path".to_string(), Value::from(path));
  }
  if let Some(Value::Object(details)) = data.get("details") {
    for (key, value) in details {
      merged.insert(key.clone(), value.clone());
    }
  }
  if merged.is_empty() {
    return None;
  }
  Some(Value::Object(merged))
}

fn execute<R: Read>(
  command: &ControlCommand,
  stdin: &mut R,
  client: &dyn ControlClient,
) -> (ControlReport, u8) {
  let request = match request_for_command(command, stdin) {
    Ok(request) => request,
    Err(failure) => return (failure_report(failure.clone()), failure.exit_code),
  };
  report_for_request(request, client, command == &ControlCommand::Capabilities)
}

/// Sends one wire request and turns PLVS's answer into the public envelope and exit class. Shared
/// by the argv parser and the MCP adapter, which builds wire requests directly from the manifest.
fn report_for_request(
  request: JsonRpcRequest,
  client: &dyn ControlClient,
  is_capabilities: bool,
) -> (ControlReport, u8) {
  let request_id = request.id.clone();
  match client.call(request) {
    Ok(call) => {
      // An empty id means PLVS failed before it could attribute the failure to this request (a
      // frame it could not parse or authenticate). That is still a real error with a real reason,
      // so report what it sent. Any other mismatch is a reply to somebody else's request.
      let id = call.response.get("id").and_then(Value::as_str);
      let attributed = id == Some(request_id.as_str());
      if call.response.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
        || !(attributed || id == Some(""))
      {
        let failure = ControlFailure::transport(
          "transportFailed",
          "PLVS returned a malformed or mismatched JSON-RPC response.",
          Some(call.app),
        );
        return (failure_report(failure), 2);
      }
      if let Some(result) = call.response.get("result") {
        let mut result = result.clone();
        if is_capabilities {
          if let Value::Object(fields) = &mut result {
            fields.insert(
              "cliVersion".to_string(),
              Value::String(env!("CARGO_PKG_VERSION").to_string()),
            );
          }
        }
        return (
          ControlReport {
            schema_version: CLI_SCHEMA_VERSION,
            ok: true,
            result: Some(result),
            error: None,
          },
          0,
        );
      }
      let rpc_error = call.response.get("error").cloned().unwrap_or(Value::Null);
      let reason = rpc_error
        .pointer("/data/reason")
        .and_then(Value::as_str)
        .unwrap_or("commandFailed");
      // Exit 1 is reserved for a valid app result. A failure tagged `transport` never reached the
      // application at all — it is the broker, the pipe, or the envelope — so it exits 2 while
      // keeping the reason PLVS actually reported.
      if rpc_error.pointer("/data/layer").and_then(Value::as_str) == Some("transport") {
        let message = rpc_error
          .get("message")
          .and_then(Value::as_str)
          .unwrap_or("PLVS could not deliver the command.");
        let failure = if reason == "unauthorized" {
          ControlFailure::transport("authenticationFailed", message, Some(call.app))
        } else {
          ControlFailure::transport(reason, message, Some(call.app))
        };
        return (failure_report(failure), 2);
      }
      let error = ControlError {
        code: if reason == "invalidParams" {
          "invalidArguments"
        } else {
          reason
        }
        .to_string(),
        message: rpc_error
          .get("message")
          .and_then(Value::as_str)
          .unwrap_or("PLVS rejected the command.")
          .to_string(),
        details: public_error_details(rpc_error.get("data").unwrap_or(&Value::Null)),
      };
      let failure = ControlFailure::application(
        call.app,
        error,
        rpc_error.get("code").and_then(Value::as_i64),
      );
      let exit_code = failure.exit_code;
      (failure_report(failure), exit_code)
    }
    Err(failure) => {
      let exit_code = failure.exit_code;
      (failure_report(failure), exit_code)
    }
  }
}

/// The MCP adapter's entry point: one wire method and its parameters, sent to the selected
/// instance exactly as the CLI would send them, answered with the same public envelope.
pub(crate) fn call_wire_method(
  method: &str,
  params: Value,
  instance_id: Option<String>,
) -> (Value, u8) {
  let request = JsonRpcRequest {
    id: format!(
      "mcp-{}-{}",
      std::process::id(),
      REQUEST_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ),
    method: method.to_string(),
    params,
  };
  let client = LocalControlClient::new(instance_id);
  let (report, exit_code) = report_for_request(request, &client, false);
  (
    serde_json::to_value(&report).unwrap_or(Value::Null),
    exit_code,
  )
}

/// Reads a staged visual artifact into memory after the same byte-count and SHA-256 checks the
/// `--out` copy applies. The MCP adapter returns screenshots inline instead of writing a file.
pub(crate) fn read_staged_artifact(
  artifact: &Value,
  expected_media_type: &str,
) -> Result<Vec<u8>, String> {
  if artifact.get("mediaType").and_then(Value::as_str) != Some(expected_media_type) {
    return Err("PLVS returned an artifact with an unexpected media type.".to_string());
  }
  let staged_path = artifact
    .get("stagedPath")
    .and_then(Value::as_str)
    .filter(|path| !path.is_empty())
    .ok_or_else(|| "PLVS returned an artifact without a staged path.".to_string())?;
  let expected_bytes = artifact
    .get("bytes")
    .and_then(Value::as_u64)
    .ok_or_else(|| "PLVS returned an artifact without a valid byte count.".to_string())?;
  let expected_sha256 = artifact
    .get("sha256")
    .and_then(Value::as_str)
    .ok_or_else(|| "PLVS returned an artifact without a SHA-256 digest.".to_string())?;
  let contents = fs::read(staged_path)
    .map_err(|error| format!("Unable to read the staged artifact at {staged_path}: {error}"))?;
  if contents.len() as u64 != expected_bytes {
    return Err("The staged artifact byte count did not match.".to_string());
  }
  let actual: String = Sha256::digest(&contents)
    .iter()
    .map(|byte| format!("{byte:02x}"))
    .collect();
  if !actual.eq_ignore_ascii_case(expected_sha256) {
    return Err("The staged artifact SHA-256 digest did not match.".to_string());
  }
  Ok(contents)
}

fn failure_report(failure: ControlFailure) -> ControlReport {
  ControlReport {
    schema_version: CLI_SCHEMA_VERSION,
    ok: false,
    result: None,
    error: Some(*failure.error),
  }
}

/// Moves one exported document out of the envelope and onto disk, leaving `result.out` behind. The
/// document and `out` never appear together, so a script can tell which it got without inspecting
/// sizes.
fn write_export_file(
  report: &mut ControlReport,
  path: &str,
  field: &str,
  subject: &str,
  raw: bool,
) -> Result<(), String> {
  let Some(result) = report.result.as_mut().and_then(Value::as_object_mut) else {
    return Ok(());
  };
  let Some(document) = result.get(field) else {
    return Ok(());
  };
  let contents = if raw {
    // The Markdown report is already rendered text, and the renderer ends it with a newline.
    document
      .as_str()
      .ok_or_else(|| format!("Expected the {subject} to be a string."))?
      .to_string()
  } else {
    format!(
      "{}\n",
      serde_json::to_string_pretty(document)
        .map_err(|error| format!("Unable to serialize {subject}: {error}"))?
    )
  };
  if field == "pack" && contents.len() > MAX_LIBRARY_PACK_BYTES {
    return Err(format!(
      "The Pack exceeds the {MAX_LIBRARY_PACK_BYTES}-byte limit. Select fewer items and try again."
    ));
  }
  // The swap happens only once the bytes are on disk. Taking the document out first loses the
  // export entirely on a write failure: no file, and an exit-1 envelope with no recoverable copy.
  let write_error = |error| format!("Unable to write the {subject} to {path}: {error}");
  crate::profile::write_export(Path::new(path), contents.as_bytes()).map_err(write_error)?;
  result.remove(field);
  result.insert("out".to_string(), Value::String(path.to_string()));
  Ok(())
}

#[cfg(test)]
fn write_pack_file(report: &mut ControlReport, path: &str) -> Result<(), String> {
  write_export_file(report, path, "pack", "pack", false)
}

/// The `--out` half of an export, kept out of `run` so it can be tested without a live app.
fn finish_export(command: &ControlCommand, report: &mut ControlReport, exit_code: u8) -> u8 {
  let (path, field, subject, raw) = match command {
    ControlCommand::LibraryExport {
      out: Some(path), ..
    } => (path, "pack", "pack", false),
    ControlCommand::ConfigExport { out: Some(path) } => {
      (path, "configuration", "configuration", false)
    }
    ControlCommand::TransportStatisticsExport { out, .. } => {
      (out, "csv", "File Statistics CSV", true)
    }
    ControlCommand::TransportReport {
      out: Some(path),
      report_format,
      ..
    } => {
      let markdown = report_format.as_deref() == Some("markdown");
      (
        path,
        if markdown { "markdown" } else { "report" },
        "report",
        markdown,
      )
    }
    _ => return exit_code,
  };
  match write_export_file(report, path, field, subject, raw) {
    Ok(()) => exit_code,
    Err(failure) => {
      eprintln!("{failure}");
      // 1, not 2: the app answered and the pack is in hand, so this is a local write failure, which
      // `docs/user/cli.md`'s exit-code table lists under 1. Reporting 2 would tell a script the app is
      // unreachable and send it into a retry that a full disk cannot satisfy.
      1
    }
  }
}

fn copy_visual_artifact(
  report: &mut ControlReport,
  out: &str,
  recording: bool,
) -> Result<(), String> {
  let artifact_pointer = if recording {
    "/recording/artifact"
  } else {
    "/artifact"
  };
  if recording
    && report
      .result
      .as_ref()
      .and_then(|result| result.pointer(artifact_pointer))
      .is_none()
  {
    let state = report
      .result
      .as_ref()
      .and_then(|result| result.pointer("/recording/state"))
      .and_then(Value::as_str);
    return if state == Some("completed") {
      Err("PLVS returned a completed recording without an artifact.".to_string())
    } else {
      Ok(())
    };
  }
  let artifact = report
    .result
    .as_ref()
    .and_then(|result| result.pointer(artifact_pointer))
    .and_then(Value::as_object)
    .ok_or_else(|| "PLVS returned no visual artifact to copy.".to_string())?;
  let subject = if recording { "recording" } else { "screenshot" };
  let media_type = if recording { "video/mp4" } else { "image/png" };
  let write_error = |error| format!("Unable to write the {subject} to {out}: {error}");
  let destination = stream_staged_artifact(
    artifact,
    subject,
    media_type,
    || crate::profile::open_export(Path::new(out)).map_err(write_error),
    write_error,
  )?;
  destination.commit().map_err(write_error)?;
  let artifact = report
    .result
    .as_mut()
    .and_then(|result| result.pointer_mut(artifact_pointer))
    .and_then(Value::as_object_mut)
    .expect("validated visual artifact changed before metadata update");
  artifact.remove("stagedPath");
  artifact.insert("out".to_string(), Value::String(out.to_string()));
  Ok(())
}

/// Streams a broker-produced visual artifact into an unpublished output and verifies its digest.
/// The caller publishes the file only after this succeeds.
pub(crate) fn stream_staged_artifact<W: Write>(
  artifact: &Map<String, Value>,
  subject: &str,
  media_type: &str,
  open_destination: impl FnOnce() -> Result<W, String>,
  write_error: impl Fn(std::io::Error) -> String,
) -> Result<W, String> {
  if artifact.get("kind").and_then(Value::as_str) != Some(subject) {
    return Err("PLVS returned an artifact with an unexpected kind.".to_string());
  }
  if artifact.get("mediaType").and_then(Value::as_str) != Some(media_type) {
    return Err(format!(
      "PLVS returned a {subject} with an unexpected media type."
    ));
  }
  let staged_path = artifact
    .get("stagedPath")
    .and_then(Value::as_str)
    .filter(|path| !path.is_empty())
    .ok_or_else(|| format!("PLVS returned a {subject} without a staged path."))?
    .to_string();
  let expected_bytes = artifact
    .get("bytes")
    .and_then(Value::as_u64)
    .ok_or_else(|| format!("PLVS returned a {subject} without a valid byte count."))?;
  let expected_sha256 = artifact
    .get("sha256")
    .and_then(Value::as_str)
    .filter(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
    .ok_or_else(|| format!("PLVS returned a {subject} without a valid SHA-256 digest."))?
    .to_string();

  let read_error = |error| format!("Unable to read the staged {subject} at {staged_path}: {error}");
  let mut source = fs::File::open(&staged_path).map_err(read_error)?;
  let mut destination = open_destination()?;
  let mut hasher = Sha256::new();
  let mut bytes = 0;
  let mut buffer = [0; 64 * 1024];
  loop {
    let chunk = source.read(&mut buffer).map_err(read_error)?;
    if chunk == 0 {
      break;
    }
    bytes += chunk as u64;
    if bytes > expected_bytes {
      break;
    }
    hasher.update(&buffer[..chunk]);
    destination
      .write_all(&buffer[..chunk])
      .map_err(&write_error)?;
  }
  if bytes != expected_bytes {
    return Err(format!(
      "The staged {subject} byte count did not match: expected {expected_bytes}, read {bytes}."
    ));
  }
  let actual_sha256 = hasher
    .finalize()
    .iter()
    .map(|byte| format!("{byte:02x}"))
    .collect::<String>();
  if !actual_sha256.eq_ignore_ascii_case(&expected_sha256) {
    return Err(format!(
      "The staged {subject} SHA-256 digest did not match."
    ));
  }

  Ok(destination)
}

/// Materializes successful screenshot artifacts without ever sending the caller's path to PLVS.
fn finish_visual_output(command: &ControlCommand, report: &mut ControlReport, exit_code: u8) -> u8 {
  let (out, recording) = match command {
    ControlCommand::VisualScreenshot { out, .. } => (out, false),
    ControlCommand::VisualRecordingWait { out: Some(out), .. }
    | ControlCommand::VisualRecordingStop { out: Some(out), .. } => (out, true),
    _ => return exit_code,
  };
  if exit_code != 0 {
    return exit_code;
  }
  match copy_visual_artifact(report, out, recording) {
    Ok(()) => exit_code,
    Err(failure) => {
      eprintln!("{failure}");
      1
    }
  }
}

pub fn run(command: ControlCommand) -> ExitCode {
  run_for_instance(command, None)
}

pub fn run_for_instance(command: ControlCommand, instance_id: Option<String>) -> ExitCode {
  match &command {
    ControlCommand::Help => {
      println!("{}", help_text());
      return ExitCode::SUCCESS;
    }
    ControlCommand::FamilyHelp(family) => {
      println!("{}", family_help_text(family));
      return ExitCode::SUCCESS;
    }
    _ => {}
  }
  let (command, text_output) = match command {
    ControlCommand::Text(command) => (*command, true),
    command => (command, false),
  };
  let client = LocalControlClient::new(instance_id);
  let (mut report, exit_code) = execute(&command, &mut io::stdin().lock(), &client);
  let exit_code = finish_export(&command, &mut report, exit_code);
  let exit_code = finish_visual_output(&command, &mut report, exit_code);
  if text_output {
    if let Some(result) = report.result.as_ref() {
      println!("{}", render_control_text(result));
    } else if let Some(error) = report.error.as_ref() {
      eprintln!("{}: {}", error.code, error.message);
    }
    return ExitCode::from(exit_code);
  }
  match serde_json::to_string(&report) {
    Ok(json) => println!("{json}"),
    Err(error) => {
      eprintln!("Unable to serialize app-control report: {error}");
      return ExitCode::from(2);
    }
  }
  ExitCode::from(exit_code)
}

/// Human-readable text for a control result. JSON keeps raw engine precision; text is for reading,
/// so it rounds fractions to three decimals and spells units and acronyms as PLVS shows them.
fn render_control_text(value: &Value) -> String {
  fn word(word: &str) -> String {
    match word {
      "Lufs" => "LUFS",
      "Dbfs" => "dBFS",
      "Dbtp" => "dBTP",
      "Db" => "dB",
      "Lu" => "LU",
      "Hz" => "Hz",
      "Ms" => "ms",
      "Psr" => "PSR",
      "Plr" => "PLR",
      "Rms" => "RMS",
      "Tp" => "TP",
      "Id" => "ID",
      "Ids" => "IDs",
      "Ui" => "UI",
      "Url" => "URL",
      "Vad" => "VAD",
      "Cli" => "CLI",
      "Lra" => "LRA",
      _ => return word.to_string(),
    }
    .to_string()
  }

  fn label(key: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    for (index, character) in key.chars().enumerate() {
      if index == 0 || character.is_ascii_uppercase() {
        words.push(character.to_uppercase().collect());
      } else if let Some(current) = words.last_mut() {
        current.push(character);
      }
    }
    words
      .iter()
      .map(|current| word(current))
      .collect::<Vec<_>>()
      .join(" ")
  }

  fn number(value: &serde_json::Number) -> String {
    if value.is_i64() || value.is_u64() {
      return value.to_string();
    }
    let Some(float) = value.as_f64() else {
      return value.to_string();
    };
    let rounded = format!("{float:.3}");
    let trimmed = rounded.trim_end_matches('0').trim_end_matches('.');
    if trimmed == "-0" {
      "0".to_string()
    } else {
      trimmed.to_string()
    }
  }

  fn scalar(value: &Value) -> String {
    match value {
      Value::Null => "—".to_string(),
      Value::Bool(value) => if *value { "Yes" } else { "No" }.to_string(),
      Value::String(value) => value.clone(),
      Value::Number(value) => number(value),
      _ => unreachable!("containers are rendered recursively"),
    }
  }

  fn render_table(items: &[Value], indent: usize, output: &mut Vec<String>) -> bool {
    let Some(rows) = items
      .iter()
      .map(Value::as_object)
      .collect::<Option<Vec<_>>>()
    else {
      return false;
    };
    let columns = rows
      .iter()
      .flat_map(|row| row.keys())
      .cloned()
      .collect::<BTreeSet<_>>()
      .into_iter()
      .collect::<Vec<_>>();
    if columns.is_empty()
      || rows
        .iter()
        .flat_map(|row| row.values())
        .any(|value| matches!(value, Value::Object(_) | Value::Array(_)))
    {
      return false;
    }
    let headers = columns.iter().map(|key| label(key)).collect::<Vec<_>>();
    let cells = rows
      .iter()
      .map(|row| {
        columns
          .iter()
          .map(|key| scalar(row.get(key).unwrap_or(&Value::Null)))
          .collect::<Vec<_>>()
      })
      .collect::<Vec<_>>();
    let widths = (0..columns.len())
      .map(|index| {
        cells
          .iter()
          .map(|row| row[index].chars().count())
          .chain(std::iter::once(headers[index].chars().count()))
          .max()
          .unwrap_or(0)
      })
      .collect::<Vec<_>>();
    let format_row = |values: &[String]| {
      values
        .iter()
        .enumerate()
        .map(|(index, value)| format!("{value:<width$}", width = widths[index]))
        .collect::<Vec<_>>()
        .join("  ")
    };
    let padding = " ".repeat(indent);
    output.push(format!("{padding}{}", format_row(&headers)));
    output.push(format!(
      "{padding}{}",
      widths
        .iter()
        .map(|width| "-".repeat(*width))
        .collect::<Vec<_>>()
        .join("  ")
    ));
    for row in cells {
      output.push(format!("{padding}{}", format_row(&row)));
    }
    true
  }

  fn render(value: &Value, indent: usize, output: &mut Vec<String>) {
    let padding = " ".repeat(indent);
    match value {
      Value::Object(fields) if fields.is_empty() => output.push(format!("{padding}(none)")),
      Value::Object(fields) => {
        for (key, value) in fields {
          match value {
            Value::Object(_) | Value::Array(_) => {
              output.push(format!("{padding}{}:", label(key)));
              render(value, indent + 2, output);
            }
            _ => output.push(format!("{padding}{}: {}", label(key), scalar(value))),
          }
        }
      }
      Value::Array(items) if items.is_empty() => output.push(format!("{padding}(none)")),
      Value::Array(items) => {
        if render_table(items, indent, output) {
          return;
        }
        for item in items {
          match item {
            Value::Object(_) | Value::Array(_) => {
              output.push(format!("{padding}-"));
              render(item, indent + 2, output);
            }
            _ => output.push(format!("{padding}- {}", scalar(item))),
          }
        }
      }
      _ => output.push(format!("{padding}{}", scalar(value))),
    }
  }

  let mut lines = Vec::new();
  render(value, 0, &mut lines);
  lines.join("\n")
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::collections::BTreeSet;
  use std::io::Cursor;

  fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
  }

  #[test]
  fn parses_and_builds_editor_draft_read_commands() {
    let describe =
      parse_control_args(&args(&["editor-draft", "describe", "theme", "--json"])).unwrap();
    assert_eq!(
      describe,
      ControlCommand::EditorDraftRead {
        method: "editorDraft.describe".to_string(),
        kind: "theme".to_string(),
        surface_id: None,
      }
    );
    assert_eq!(
      request_for_command(&describe, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({ "kind": "theme" })
    );

    let surface_id = format!("ui-{}", "a".repeat(16));
    let inspect = parse_control_args(&args(&[
      "editor-draft",
      "inspect",
      "loudness-profile",
      &surface_id,
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      request_for_command(&inspect, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({ "kind": "loudness-profile", "surfaceId": surface_id })
    );
    assert!(parse_control_args(&args(&[
      "editor-draft",
      "inspect",
      "profile",
      "ui-short",
      "--json",
    ]))
    .is_err());
  }

  #[test]
  fn editor_draft_save_requires_exact_tokens_and_rejects_force_or_dry_run() {
    let surface = format!("ui-{}", "a".repeat(16));
    for kind in ["theme", "loudness-profile"] {
      let valid = args(&[
        "editor-draft",
        "save",
        kind,
        &surface,
        "--expected-revision",
        "2",
        "--expected-ui-generation",
        "3",
        "--expected-draft-generation",
        "4",
        "--json",
      ]);
      let command = parse_control_args(&valid).unwrap();
      let request = request_for_command(&command, &mut Cursor::new([])).unwrap();
      assert_eq!(request.method, "editorDraft.save");
      assert_eq!(
        request.params,
        serde_json::json!({"kind": kind, "surfaceId": surface,
        "expectedRevision": 2, "expectedUiGeneration": 3, "expectedDraftGeneration": 4})
      );
      for index in [4, 6, 8] {
        let mut missing = valid.clone();
        missing.drain(index..index + 2);
        assert!(parse_control_args(&missing).is_err());
      }
      for flag in ["--dry-run", "--force", "--decision-surface-id"] {
        let mut invalid = valid.clone();
        invalid.push(flag.to_string());
        assert!(parse_control_args(&invalid).is_err());
      }
    }
  }

  #[test]
  fn parses_and_builds_editor_draft_mutations() {
    let surface_id = format!("ui-{}", "a".repeat(16));
    let patch = parse_control_args(&args(&[
      "editor-draft",
      "patch",
      "theme",
      &surface_id,
      "-",
      "--expected-revision",
      "2",
      "--expected-ui-generation",
      "3",
      "--expected-draft-generation",
      "4",
      "--json",
    ]))
    .unwrap();
    let mut stdin = Cursor::new(br#"{"operations":[{"op":"setName","name":"After"}]}"#);
    assert_eq!(
      request_for_command(&patch, &mut stdin).unwrap().params,
      serde_json::json!({
        "kind": "theme",
        "surfaceId": surface_id,
        "patch": { "operations": [{ "op": "setName", "name": "After" }] },
        "expectedRevision": 2,
        "expectedUiGeneration": 3,
        "expectedDraftGeneration": 4,
      })
    );

    let decision_surface_id = format!("ui-{}", "b".repeat(16));
    let discard = parse_control_args(&args(&[
      "editor-draft",
      "discard",
      "loudness-profile",
      &surface_id,
      "--decision-surface-id",
      &decision_surface_id,
      "--expected-revision",
      "2",
      "--expected-ui-generation",
      "3",
      "--expected-draft-generation",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      request_for_command(&discard, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "kind": "loudness-profile",
        "surfaceId": surface_id,
        "decisionSurfaceId": decision_surface_id,
        "expectedRevision": 2,
        "expectedUiGeneration": 3,
        "expectedDraftGeneration": 4,
      })
    );
  }

  #[test]
  fn scroll_destinations_are_exclusive() {
    let parse = |extra: &[&str]| {
      let mut argv = args(&[
        "ui",
        "scroll",
        "--target",
        "scroll:settings",
        "--expected-revision",
        "4",
        "--expected-ui-generation",
        "7",
        "--json",
      ]);
      argv.extend(args(extra));
      parse_control_args(&argv)
    };
    let cmd = parse(&["--by", "-45", "--duration-ms", "300"]).unwrap();
    let params = request_for_command(&cmd, &mut Cursor::new([]))
      .unwrap()
      .params;
    assert_eq!(params["by"], -45);
    assert_eq!(params["durationMs"], 300);
    assert!(parse(&[]).is_err());
    assert!(parse(&["--percent", "101"]).is_err());
    assert!(parse(&["--axis", "x", "--to", "right"]).is_ok());
    assert!(parse(&["--to", "left", "--axis", "y"]).is_err());
    assert!(parse(&["--axis", "x"]).is_err());
    assert!(parse(&["--to", "bottom", "--by", "1"]).is_err());
  }

  #[test]
  fn parses_and_builds_ui_navigation_commands() {
    assert_eq!(
      parse_control_args(&args(&["ui", "inspect", "--json"])),
      Ok(ControlCommand::UiInspect)
    );
    assert_eq!(
      parse_control_args(&args(&["ui", "inspect", "--format", "text"])),
      Ok(ControlCommand::Text(Box::new(ControlCommand::UiInspect)))
    );

    let settings = parse_control_args(&args(&[
      "ui",
      "show",
      "settings",
      "--section",
      "appearance",
      "--expected-ui-generation",
      "7",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      settings,
      ControlCommand::UiShowSettings {
        section: "appearance".to_string(),
        expected_revision: 4,
        expected_ui_generation: 7,
      }
    );
    let request = request_for_command(&settings, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "ui.show.settings");
    assert_eq!(
      request.params,
      serde_json::json!({
        "section": "appearance",
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );

    let panel = parse_control_args(&args(&[
      "ui",
      "show",
      "panel-settings",
      "--panel-id",
      "stats-2",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&panel), "ui.show.panelSettings");
    assert_eq!(
      request_for_command(&panel, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "panelId": "stats-2",
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );

    let theme_editor = parse_control_args(&args(&[
      "ui",
      "show",
      "theme-editor",
      "--mode",
      "customize",
      "--theme-id",
      "plvs-light",
      "--page",
      "advanced",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&theme_editor), "ui.show.themeEditor");
    assert_eq!(
      request_for_command(&theme_editor, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "mode": "customize",
        "themeId": "plvs-light",
        "page": "advanced",
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );

    let profile_editor = parse_control_args(&args(&[
      "ui",
      "show",
      "loudness-profile-editor",
      "--mode",
      "edit",
      "--profile-id",
      "broadcast",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      command_name(&profile_editor),
      "ui.show.loudnessProfileEditor"
    );
    assert_eq!(
      request_for_command(&profile_editor, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "mode": "edit",
        "profileId": "broadcast",
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );

    let feedback = parse_control_args(&args(&[
      "ui",
      "show",
      "feedback",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&feedback), "ui.show.feedback");
    assert_eq!(
      request_for_command(&feedback, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );

    let toolbar_menu = parse_control_args(&args(&[
      "ui",
      "show",
      "toolbar-menu",
      "--menu",
      "presets",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&toolbar_menu), "ui.show.toolbarMenu");
    assert_eq!(
      request_for_command(&toolbar_menu, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "menu": "presets",
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );
    assert!(parse_control_args(&args(&[
      "ui",
      "show",
      "toolbar-menu",
      "--menu",
      "settings",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .is_err());

    let dock_toolbar = parse_control_args(&args(&[
      "ui",
      "show",
      "dock-toolbar",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&dock_toolbar), "ui.show.dockToolbar");
    assert_eq!(
      request_for_command(&dock_toolbar, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );

    let resize = parse_control_args(&args(&[
      "window",
      "resize",
      "--width",
      "1600",
      "--height",
      "900",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&resize), "window.resize");
    assert_eq!(
      request_for_command(&resize, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({ "width": 1600, "height": 900, "expectedRevision": 4 })
    );
    assert!(parse_control_args(&args(&[
      "window",
      "resize",
      "--width",
      "100",
      "--height",
      "900",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .is_err());
    let hide = parse_control_args(&args(&[
      "window",
      "hide",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&hide), "window.hide");
    for action in ["maximize", "unmaximize", "minimize"] {
      let state = parse_control_args(&args(&[
        "window",
        action,
        "--expected-revision",
        "4",
        "--json",
      ]))
      .unwrap();
      assert_eq!(command_name(&state), format!("window.{action}"));
    }
    let moved = parse_control_args(&args(&[
      "window",
      "move",
      "--monitor",
      "Built-in Retina Display",
      "--x",
      "0",
      "--y",
      "120",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&moved), "window.move");
    let install = parse_control_args(&args(&[
      "update",
      "install",
      "--version",
      "0.27.0",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&install), "update.install");
    assert_eq!(
      request_for_command(&install, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({ "version": "0.27.0", "expectedRevision": 4 })
    );
    assert_eq!(
      parse_control_args(&args(&[
        "update",
        "install",
        "--expected-revision",
        "4",
        "--json"
      ])),
      Err("The update install action requires --version.".to_string())
    );
    assert!(parse_control_args(&args(&[
      "update",
      "check",
      "--version",
      "0.27.0",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .is_err());
    for (action, method) in [
      ("open", "workbench.open"),
      ("quit", "workbench.quit"),
      ("quit-all", "workbench.quitAll"),
    ] {
      let lifecycle = parse_control_args(&args(&[
        "workbench",
        action,
        "--expected-revision",
        "4",
        "--json",
      ]))
      .unwrap();
      assert_eq!(command_name(&lifecycle), method);
      assert_eq!(
        request_for_command(&lifecycle, &mut Cursor::new([]))
          .unwrap()
          .params,
        serde_json::json!({ "expectedRevision": 4 })
      );
    }
    assert_eq!(
      parse_control_args(&args(&["workbench", "quit", "--json"])),
      Err("Workbench actions require --expected-revision.".to_string())
    );
    assert_eq!(
      request_for_command(&moved, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "monitor": "Built-in Retina Display",
        "x": 0,
        "y": 120,
        "expectedRevision": 4
      })
    );
    assert_eq!(
      parse_control_args(&args(&[
        "window",
        "move",
        "--x",
        "0",
        "--y",
        "0",
        "--expected-revision",
        "4",
        "--json",
      ])),
      Err("The window move action requires --monitor.".to_string())
    );
    assert!(parse_control_args(&args(&[
      "window",
      "move",
      "--monitor",
      "A",
      "--x",
      "-5",
      "--y",
      "0",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .is_err());
    assert!(parse_control_args(&args(&[
      "window",
      "resize",
      "--monitor",
      "A",
      "--width",
      "800",
      "--height",
      "600",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .is_err());
    assert_eq!(
      parse_control_args(&args(&["window", "inspect", "--json"])),
      Ok(ControlCommand::WindowInspect)
    );

    let check = parse_control_args(&args(&[
      "update",
      "check",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&check), "update.check");
    assert_eq!(
      request_for_command(&check, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({ "expectedRevision": 4 })
    );
    assert_eq!(
      parse_control_args(&args(&["update", "inspect", "--json"])),
      Ok(ControlCommand::UpdateInspect)
    );
    assert!(parse_control_args(&args(&["update", "install", "--json"])).is_err());

    let workspace_reset = parse_control_args(&args(&[
      "workspace",
      "reset",
      "--json",
      "--expected-revision",
      "4",
      "--dry-run",
    ]))
    .unwrap();
    assert_eq!(command_name(&workspace_reset), "workspace.reset");
    assert_eq!(
      request_for_command(&workspace_reset, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({ "expectedRevision": 4, "dryRun": true })
    );
    let dock_reset = parse_control_args(&args(&[
      "dock",
      "layout",
      "reset",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    assert_eq!(command_name(&dock_reset), "dock.layout.reset");

    let pointer = parse_control_args(&args(&[
      "pointer",
      "move",
      "--target",
      "toolbar:presets",
      "--duration-ms",
      "400",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&pointer), "pointer.move");
    assert_eq!(
      request_for_command(&pointer, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({ "target": "toolbar:presets", "durationMs": 400, "expectedRevision": 4 })
    );
    assert!(parse_control_args(&args(&[
      "pointer",
      "click",
      "--target",
      "toolbar:presets",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .is_err());
    let tour = parse_control_args(&args(&[
      "ui",
      "quick-tour",
      "next",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&tour), "ui.quickTour.next");
    assert_eq!(
      parse_control_args(&args(&[
        "ui",
        "locate",
        "--target",
        "toolbar:views",
        "--json"
      ])),
      Ok(ControlCommand::UiLocate {
        target: "toolbar:views".to_string()
      })
    );

    let hold = parse_control_args(&args(&[
      "panel",
      "hold-slow",
      "--panel-id",
      "spectrum",
      "--duration-ms",
      "1500",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&hold), "panel.holdSlow");
    assert_eq!(
      request_for_command(&hold, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({ "panelId": "spectrum", "durationMs": 1500, "expectedRevision": 4 })
    );
    let reset = parse_control_args(&args(&[
      "measurement",
      "reset-hold",
      "--panel-id",
      "spectrum",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&reset), "measurement.resetHold");
    for (action, method) in [("pin", "panel.pin"), ("unpin", "panel.unpin")] {
      let pin = parse_control_args(&args(&[
        "panel",
        action,
        "--panel-id",
        "spectrum",
        "--expected-revision",
        "4",
        "--json",
      ]))
      .unwrap();
      assert_eq!(command_name(&pin), method);
      assert_eq!(
        request_for_command(&pin, &mut Cursor::new([]))
          .unwrap()
          .params,
        serde_json::json!({ "panelId": "spectrum", "expectedRevision": 4 })
      );
      assert_eq!(
        parse_control_args(&args(&[
          "panel",
          action,
          "--panel-id",
          "spectrum",
          "--json"
        ])),
        Err("Panel pin commands require --expected-revision.".to_string())
      );
    }
    let fullscreen = parse_control_args(&args(&[
      "ui",
      "show",
      "panel-fullscreen",
      "--panel-id",
      "spectrum",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "2",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&fullscreen), "ui.show.panelFullscreen");
    assert_eq!(
      request_for_command(&fullscreen, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "panelId": "spectrum",
        "expectedRevision": 4,
        "expectedUiGeneration": 2
      })
    );
    assert!(parse_control_args(&args(&[
      "panel",
      "pin",
      "--panel-id",
      "spectrum",
      "--duration-ms",
      "500",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .is_err());
    assert!(parse_control_args(&args(&[
      "measurement",
      "reset-hold",
      "--panel-id",
      "spectrum",
      "--duration-ms",
      "500",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .is_err());

    let dropdown = parse_control_args(&args(&[
      "ui",
      "show",
      "dropdown",
      "--control",
      "setting:appearance.interfaceSize",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&dropdown), "ui.show.dropdown");
    assert_eq!(
      request_for_command(&dropdown, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "control": "setting:appearance.interfaceSize",
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );
    assert!(parse_control_args(&args(&[
      "ui",
      "show",
      "source-group",
      "--group",
      "drivers",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .is_err());

    let paced = parse_control_args(&args(&[
      "transport",
      "snapshot",
      "select",
      "--offset-sec",
      "12",
      "--steps",
      "6",
      "--duration-ms",
      "900",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    assert_eq!(command_name(&paced), "transport.snapshot.select");
    let params = request_for_command(&paced, &mut Cursor::new([]))
      .unwrap()
      .params;
    assert_eq!(params["steps"], 6);
    assert_eq!(params["durationMs"], 900);
    assert!(parse_control_args(&args(&[
      "transport",
      "snapshot",
      "select",
      "--offset-sec",
      "12",
      "--steps",
      "6",
      "--json",
      "--expected-revision",
      "4",
      "--dry-run",
    ]))
    .is_err());

    let close = parse_control_args(&args(&[
      "ui",
      "close",
      "ui-aaaaaaaaaaaaaaaa",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&close), "ui.close");
    assert_eq!(
      request_for_command(&close, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "surfaceId": "ui-aaaaaaaaaaaaaaaa",
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );

    let cancel = parse_control_args(&args(&[
      "ui",
      "cancel",
      "ui-bbbbbbbbbbbbbbbb",
      "--expected-revision",
      "4",
      "--expected-ui-generation",
      "7",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&cancel), "ui.cancel");
    assert_eq!(
      request_for_command(&cancel, &mut Cursor::new([]))
        .unwrap()
        .params,
      serde_json::json!({
        "surfaceId": "ui-bbbbbbbbbbbbbbbb",
        "expectedRevision": 4,
        "expectedUiGeneration": 7,
      })
    );
  }

  #[test]
  fn parses_hidden_development_fixture_commands_without_publishing_a_help_family() {
    assert!(!is_private_command_for_build("dev", false, false));
    assert!(is_private_command_for_build("dev", true, false));
    assert!(is_private_command_for_build("dev", false, true));
    let establish = parse_control_args(&args(&[
      "dev",
      "fixture",
      "establish",
      "close-confirmation.requested",
      "--expected-revision",
      "7",
      "--expected-ui-generation",
      "3",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      establish,
      ControlCommand::DevFixtureEstablish {
        name: "close-confirmation.requested".to_string(),
        expected_revision: 7,
        expected_ui_generation: 3,
      }
    );
    let request = request_for_command(&establish, &mut "".as_bytes()).unwrap();
    assert_eq!(request.method, "dev.fixture.establish");
    assert_eq!(
      request.params,
      serde_json::json!({
        "name": "close-confirmation.requested",
        "expectedRevision": 7,
        "expectedUiGeneration": 3,
      })
    );

    let reset = parse_control_args(&args(&[
      "dev",
      "fixture",
      "reset",
      "fixture-aaaaaaaaaaaaaaaa",
      "--expected-revision",
      "7",
      "--expected-ui-generation",
      "4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      request_for_command(&reset, &mut "".as_bytes())
        .unwrap()
        .method,
      "dev.fixture.reset"
    );
    assert!(!help_text().contains("dev fixture"));
  }

  #[test]
  fn parses_hidden_bounded_development_performance_commands() {
    let inspect = parse_control_args(&args(&["dev", "performance", "inspect", "--json"])).unwrap();
    assert_eq!(inspect, ControlCommand::DevPerformanceInspect);
    assert_eq!(command_name(&inspect), "dev.performance.inspect");
    assert_eq!(
      request_for_command(&inspect, &mut "".as_bytes())
        .unwrap()
        .params,
      serde_json::json!({})
    );

    let stall =
      parse_control_args(&args(&["dev", "performance", "stall", "30000", "--json"])).unwrap();
    assert_eq!(
      stall,
      ControlCommand::DevPerformanceStall {
        milliseconds: 30_000
      }
    );
    assert_eq!(command_name(&stall), "dev.performance.stall");
    assert_eq!(
      request_for_command(&stall, &mut "".as_bytes())
        .unwrap()
        .params,
      serde_json::json!({ "milliseconds": 30_000 })
    );

    for invalid in [
      args(&["dev", "performance", "inspect"]),
      args(&["dev", "performance", "stall", "99", "--json"]),
      args(&["dev", "performance", "stall", "30001", "--json"]),
      args(&[
        "dev",
        "performance",
        "stall",
        "4000",
        "--script",
        "arbitrary",
        "--json",
      ]),
    ] {
      assert!(parse_control_args(&invalid).is_err());
    }
    assert!(!help_text().contains("dev performance"));
  }

  #[test]
  fn parses_hidden_packaged_update_acceptance_commands() {
    let preferences = parse_control_args(&args(&[
      "dev",
      "update",
      "preferences",
      "--surface-id",
      "ui-aaaaaaaaaaaaaaaa",
      "--auto-check",
      "true",
      "--auto-download",
      "true",
      "--expected-revision",
      "7",
      "--expected-ui-generation",
      "3",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&preferences), "dev.update.preferences");
    assert_eq!(
      request_for_command(&preferences, &mut "".as_bytes())
        .unwrap()
        .params,
      serde_json::json!({
        "surfaceId": "ui-aaaaaaaaaaaaaaaa",
        "autoCheck": true,
        "autoDownload": true,
        "expectedRevision": 7,
        "expectedUiGeneration": 3,
      })
    );

    for (operation, method) in [("open", "dev.update.open"), ("quit", "dev.update.quit")] {
      let command = parse_control_args(&args(&[
        "dev",
        "update",
        operation,
        "--expected-revision",
        "7",
        "--expected-ui-generation",
        "3",
        "--json",
      ]))
      .unwrap();
      assert_eq!(command_name(&command), method);
    }

    let confirm = parse_control_args(&args(&[
      "dev",
      "update",
      "confirm",
      "--surface-id",
      "ui-bbbbbbbbbbbbbbbb",
      "--expected-revision",
      "7",
      "--expected-ui-generation",
      "3",
      "--json",
    ]))
    .unwrap();
    assert_eq!(command_name(&confirm), "dev.update.confirm");
    assert!(!help_text().contains("dev update"));
  }

  #[test]
  fn rejects_unsafe_or_incomplete_ui_navigation_commands() {
    for invalid in [
      args(&["ui", "inspect"]),
      args(&[
        "ui",
        "show",
        "settings",
        "--expected-revision",
        "4",
        "--json",
      ]),
      args(&[
        "ui",
        "show",
        "settings",
        "--section",
        "unknown",
        "--expected-revision",
        "4",
        "--expected-ui-generation",
        "7",
        "--json",
      ]),
      args(&[
        "ui",
        "show",
        "panel-settings",
        "--panel-id",
        "stats",
        "--expected-revision",
        "4",
        "--expected-ui-generation",
        "-1",
        "--json",
      ]),
      args(&[
        "ui",
        "show",
        "theme-editor",
        "--mode",
        "edit",
        "--expected-revision",
        "4",
        "--expected-ui-generation",
        "7",
        "--json",
      ]),
      args(&[
        "ui",
        "show",
        "loudness-profile-editor",
        "--mode",
        "create",
        "--profile-id",
        "broadcast",
        "--expected-revision",
        "4",
        "--expected-ui-generation",
        "7",
        "--json",
      ]),
      args(&[
        "ui",
        "close",
        "not-a-surface",
        "--expected-revision",
        "4",
        "--expected-ui-generation",
        "7",
        "--json",
      ]),
      args(&[
        "ui",
        "close",
        "ui-aaaaaaaaaaaaaaaa",
        "--expected-revision",
        "4",
        "--expected-ui-generation",
        "7",
        "--dry-run",
        "--json",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn multiple_candidates_return_a_structured_instance_selection_error() {
    let instances = vec![crate::coordinator::InstanceSummary {
      instance_id: "instance-a".to_string(),
      workspace_id: "default".to_string(),
      display_name: "Spotify".to_string(),
      capture_status: crate::coordinator::CaptureStatus::Stopped,
      visible: true,
      focus_sequence: 0,
    }];
    let failure = ControlFailure::instance_selection_required(instances);
    assert_eq!(failure.error.code, "instanceSelectionRequired");
    assert_eq!(
      failure.error.details.as_ref().unwrap()["instances"][0]["displayName"],
      "Spotify"
    );
  }

  fn canonical_argument(token: &str) -> String {
    match token.trim_matches(|character| character == '<' || character == '>') {
      "file|-" => "-".to_string(),
      "file" => "output.bin".to_string(),
      "module-id" => "spectrum".to_string(),
      "panel-id" => "spectrum".to_string(),
      "monitor-id" => "Display 1".to_string(),
      "version" => "0.27.0".to_string(),
      "frequency|time" => "frequency".to_string(),
      "preset-id" => "preset-1".to_string(),
      "theme-id" => "custom-1".to_string(),
      "profile-id" => "profile-1".to_string(),
      "profile-id|off" => "off".to_string(),
      "mix-id" => "mix-00000000-0000-0000-0000-000000000001".to_string(),
      "device-id|default" => "default".to_string(),
      "name" => "Name".to_string(),
      "session-id" => "file-1".to_string(),
      "run-id" => "1".to_string(),
      "item-id" => "1".to_string(),
      "index" => "0".to_string(),
      "recording-id" => format!("rec-{}", "a".repeat(32)),
      "section" => "appearance".to_string(),
      "sources|loudness-profile|panels|views|presets|status" => "presets".to_string(),
      "surface-id" => format!("ui-{}", "a".repeat(16)),
      "theme|loudness-profile|feedback|welcome" => "theme".to_string(),
      "theme|loudness-profile|feedback|welcome|mix" => "mix".to_string(),
      "theme|loudness-profile" => "theme".to_string(),
      "theme|loudness-profile|mix" => "mix".to_string(),
      "create|edit|customize|duplicate" | "create|edit" => "create".to_string(),
      "id" => "stats".to_string(),
      "quit|tray" => "tray".to_owned(),
      "no|yes" => "no".to_owned(),
      "on|off" => "on".to_owned(),
      "device" => "pairing-generation".to_string(),
      "title" | "request" | "session" => "sample".to_string(),
      "main|workspace"
      | "main|workspace|dock"
      | "main|workspace|panel|dock-header|dock-editor|dock-update|dock-import|dock-settings|tray" => {
        "main".to_string()
      }
      "n" => "0".to_string(),
      "css-px" => "800".to_string(),
      "target-id" => "toolbar:presets".to_string(),
      "100..10000" => "1500".to_string(),
      "2..60" => "4".to_string(),
      "0..10000" => "0".to_string(),
      "start|next|back" => "next".to_string(),
      "channels|mixes|output|input|applications" => "output".to_string(),
      "auto|usbOnly" => "usbOnly".to_string(),
      other => panic!("missing canonical argument for <{other}>"),
    }
  }

  fn canonical_argv(entry: &crate::cli_manifest::CommandEntry) -> Vec<String> {
    if entry.id == "ui.scroll" {
      return args(&[
        "ui",
        "scroll",
        "--target",
        "scroll:settings",
        "--to",
        "bottom",
        "--expected-revision",
        "4",
        "--expected-ui-generation",
        "7",
        "--json",
      ]);
    }
    if entry.id == "visual.screenshot" {
      return args(&[
        "visual",
        "screenshot",
        "--target-id",
        "toolbar:presets",
        "--out",
        "output.png",
        "--json",
      ]);
    }
    if entry.id.ends_with(".export") && entry.id != "config.export" {
      let mut argv = entry.path.clone();
      argv.extend(["--all".to_string(), "--json".to_string()]);
      return argv;
    }
    let mut argv = Vec::new();
    let mut skipping_optional = false;
    let mut skipping_text_alternative = false;
    for raw in entry.usage.split_whitespace().skip(1) {
      if skipping_text_alternative {
        skipping_text_alternative = false;
        continue;
      }
      if skipping_optional {
        if raw.ends_with(']') {
          skipping_optional = false;
        }
        continue;
      }
      if raw.starts_with('[') {
        if !raw.ends_with(']') {
          skipping_optional = true;
        }
        continue;
      }
      if raw == "<--json|--format" {
        argv.push("--json".to_string());
        skipping_text_alternative = true;
        continue;
      }
      argv.push(if raw == "<path>" {
        Path::new(env!("CARGO_MANIFEST_DIR"))
          .join("Cargo.toml")
          .to_string_lossy()
          .into_owned()
      } else if raw.starts_with('<') {
        canonical_argument(raw)
      } else {
        raw.to_string()
      });
    }
    argv
  }

  fn canonical_stdin(method: &str) -> &'static [u8] {
    match method {
      "preset.reorder" => br#"{"presetIds":[]}"#,
      "transport.file.exportStatistics" => br#"{"sessionIds":["file-1"]}"#,
      "transport.file.batch.enqueue" => br#"["sample.wav"]"#,
      "theme.reorder" | "loudnessProfile.reorder" => br#"[]"#,
      _ => br#"{}"#,
    }
  }

  #[test]
  fn parses_read_commands_and_requires_json() {
    assert_eq!(
      parse_control_args(&args(&["capabilities", "--json"])),
      Ok(ControlCommand::Capabilities)
    );
    assert_eq!(
      parse_control_args(&args(&["inspect", "--json"])),
      Ok(ControlCommand::Inspect)
    );
    assert!(parse_control_args(&args(&["inspect"])).is_err());
  }

  #[test]
  fn read_commands_accept_explicit_text_output_without_weakening_mutations() {
    assert_eq!(
      parse_control_args(&args(&["device", "list", "--format", "text"])),
      Ok(ControlCommand::Text(Box::new(ControlCommand::DeviceRead {
        method: "device.list".to_string(),
      })))
    );
    for invalid in [
      args(&["device", "list", "--format", "yaml"]),
      args(&["device", "list", "--json", "--format", "text"]),
      args(&["transport", "live", "start", "--format", "text"]),
    ] {
      assert!(parse_control_args(&invalid).is_err());
    }
  }

  #[test]
  fn text_output_formats_nested_semantic_results_without_json_syntax() {
    let text = render_control_text(&serde_json::json!({
      "revision": 4,
      "captureRunning": true,
      "metrics": { "integratedLufs": null },
      "devices": [{ "id": "default", "name": "Automatic" }]
    }));
    assert!(text.contains("Revision: 4"));
    assert!(text.contains("Capture Running: Yes"));
    assert!(text.contains("Integrated LUFS: —"));
    assert!(text.contains("ID       Name"));
    assert!(text.contains("default  Automatic"));
    assert!(!text.contains('{'));
  }

  #[test]
  fn text_output_rounds_fractions_and_spells_units() {
    let text = render_control_text(&serde_json::json!({
      "integratedLufs": -13.547383527573157,
      "truePeakMaxDbtp": -0.0001,
      "weights": [0.157, 0.6779999999999999, 0.165],
      "sampleRateHz": 48000,
      "plrDb": 13.1,
      "topology": {}
    }));
    assert!(text.contains("Integrated LUFS: -13.547"), "{text}");
    assert!(text.contains("True Peak Max dBTP: 0"), "{text}");
    assert!(text.contains("- 0.678"), "{text}");
    assert!(text.contains("Sample Rate Hz: 48000"), "{text}");
    assert!(text.contains("PLR dB: 13.1"), "{text}");
    assert!(text.contains("Topology:\n  (none)"), "{text}");
  }

  #[test]
  fn parses_measurement_queries_and_rejects_every_extra_option() {
    assert_eq!(
      parse_control_args(&args(&["measurement", "describe", "--json"])),
      Ok(ControlCommand::MeasurementRead {
        method: "measurement.describe".to_string(),
      })
    );
    assert_eq!(
      parse_control_args(&args(&["measurement", "inspect", "--json"])),
      Ok(ControlCommand::MeasurementRead {
        method: "measurement.inspect".to_string(),
      })
    );
    for invalid in [
      args(&["measurement", "inspect"]),
      args(&["measurement", "inspect", "--json", "--source", "file"]),
      args(&["measurement", "inspect", "--json", "--dry-run"]),
      args(&[
        "measurement",
        "inspect",
        "--json",
        "--expected-revision",
        "1",
      ]),
      args(&["measurement", "wait", "--json"]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn parses_measurement_spectrum_and_sends_only_the_given_resolution() {
    let default = parse_control_args(&args(&[
      "measurement",
      "spectrum",
      "--panel-id",
      "p1",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      default,
      ControlCommand::MeasurementSpectrum {
        panel_id: "p1".to_string(),
        resolution: None,
      }
    );
    let request = request_for_command(&default, &mut Cursor::new(Vec::<u8>::new())).unwrap();
    assert_eq!(request.method, "measurement.spectrum");
    assert_eq!(request.params, serde_json::json!({ "panelId": "p1" }));

    let full = parse_control_args(&args(&[
      "measurement",
      "spectrum",
      "--resolution",
      "full",
      "--panel-id",
      "p1",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&full, &mut Cursor::new(Vec::<u8>::new())).unwrap();
    assert_eq!(
      request.params,
      serde_json::json!({ "panelId": "p1", "resolution": "full" })
    );

    assert_eq!(
      parse_control_args(&args(&[
        "measurement",
        "spectrum",
        "--panel-id",
        "p1",
        "--format",
        "text",
      ])),
      Ok(ControlCommand::Text(Box::new(
        ControlCommand::MeasurementSpectrum {
          panel_id: "p1".to_string(),
          resolution: None,
        }
      )))
    );

    for invalid in [
      args(&["measurement", "spectrum", "--json"]),
      args(&["measurement", "spectrum", "--panel-id", "p1"]),
      args(&["measurement", "spectrum", "--panel-id", "", "--json"]),
      args(&[
        "measurement",
        "spectrum",
        "--panel-id",
        "p1",
        "--resolution",
        "half",
        "--json",
      ]),
      args(&[
        "measurement",
        "spectrum",
        "--panel-id",
        "p1",
        "--expected-revision",
        "1",
        "--json",
      ]),
      args(&[
        "measurement",
        "spectrum",
        "--panel-id",
        "p1",
        "--panel-id",
        "p2",
        "--json",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn measurement_help_and_requests_use_the_public_wire_methods() {
    let help = family_help_text("measurement");
    assert!(help.contains("plvs-cli measurement describe <--json|--format text>"));
    assert!(help.contains("plvs-cli measurement inspect <--json|--format text>"));
    assert!(help.contains("plvs-cli measurement spectrum --panel-id <id>"));
    assert!(help.contains("plvs-cli measurement wait --after-generation <n>"));
    assert!(help.contains("plvs-cli measurement wait-until <file|->"));

    for (action, method) in [
      ("describe", "measurement.describe"),
      ("inspect", "measurement.inspect"),
    ] {
      let command = parse_control_args(&args(&["measurement", action, "--json"])).unwrap();
      let request = request_for_command(&command, &mut Cursor::new(Vec::<u8>::new())).unwrap();
      assert_eq!(request.method, method);
      assert_eq!(request.params, serde_json::json!({}));
    }

    let wait = parse_control_args(&args(&[
      "measurement",
      "wait",
      "--after-generation",
      "3",
      "--after-sequence",
      "127",
      "--timeout-ms",
      "5000",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&wait, &mut Cursor::new(Vec::<u8>::new())).unwrap();
    assert_eq!(request.method, "measurement.wait");
    assert_eq!(
      request.params,
      serde_json::json!({
        "afterGeneration": 3,
        "afterSequence": 127,
        "timeoutMs": 5000
      })
    );

    let wait_until = parse_control_args(&args(&[
      "measurement",
      "wait-until",
      "-",
      "--timeout-ms",
      "9000",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(
      &wait_until,
      &mut Cursor::new(br#"{"kind":"metricAvailable","metric":"loudness.integratedLufs"}"#),
    )
    .unwrap();
    assert_eq!(request.method, "measurement.waitUntil");
    assert_eq!(request.params["timeoutMs"], 9000);
    assert_eq!(request.params["predicate"]["kind"], "metricAvailable");
  }

  #[test]
  fn parses_view_queries_mutations_and_scoped_help() {
    let help = family_help_text("view");
    assert!(help.contains("plvs-cli view describe <--json|--format text>"));
    assert!(help.contains("plvs-cli view update <file|-> --expected-revision <n>"));

    for (action, method) in [("describe", "view.describe"), ("inspect", "view.inspect")] {
      let command = parse_control_args(&args(&["view", action, "--json"])).unwrap();
      let request = request_for_command(&command, &mut Cursor::new(Vec::<u8>::new())).unwrap();
      assert_eq!(request.method, method);
      assert_eq!(request.params, serde_json::json!({}));
    }

    let update = parse_control_args(&args(&[
      "view",
      "update",
      "-",
      "--expected-revision",
      "12",
      "--dry-run",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(
      &update,
      &mut Cursor::new(br#"{"focusView":{"compactPanels":true}}"#),
    )
    .unwrap();
    assert_eq!(request.method, "view.update");
    assert_eq!(request.params["expectedRevision"], 12);
    assert_eq!(request.params["dryRun"], true);
    assert_eq!(request.params["patch"]["focusView"]["compactPanels"], true);

    let reset = parse_control_args(&args(&[
      "view",
      "reset",
      "--expected-revision",
      "13",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&reset, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "view.reset");
    assert_eq!(request.params["expectedRevision"], 13);
    assert!(request.params.get("patch").is_none());

    for invalid in [
      args(&["view", "describe"]),
      args(&["view", "update", "view.json", "--json"]),
      args(&["view", "reset", "--json"]),
      args(&["view", "inspect", "--json", "--dry-run"]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn parses_workspace_apply_and_rejects_unsafe_or_ambiguous_input() {
    assert_eq!(
      parse_control_args(&args(&[
        "workspace",
        "apply",
        "layout.json",
        "--json",
        "--expected-revision",
        "42",
        "--dry-run"
      ])),
      Ok(ControlCommand::WorkspaceApply {
        input: "layout.json".to_string(),
        expected_revision: Some(42),
        dry_run: true,
      })
    );
    for invalid in [
      args(&["workspace", "apply", "--json"]),
      args(&["workspace", "apply", "a.json", "b.json", "--json"]),
      args(&[
        "workspace",
        "apply",
        "-",
        "--expected-revision",
        "-1",
        "--json",
      ]),
      args(&[
        "workspace",
        "apply",
        "-",
        "--expected-revision",
        "9007199254740992",
        "--json",
      ]),
      args(&["workspace", "apply", "-", "--bogus", "--json"]),
      args(&["workspace", "apply", "-"]),
    ] {
      assert!(parse_control_args(&invalid).is_err());
    }
  }

  #[test]
  fn parses_module_queries_and_builds_public_requests() {
    let list = parse_control_args(&args(&["module", "list", "--json"])).unwrap();
    assert_eq!(list, ControlCommand::ModuleList);
    let request = request_for_command(&list, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "module.list");
    assert_eq!(request.params, serde_json::json!({}));

    let describe =
      parse_control_args(&args(&["module", "describe", "spectrum", "--json"])).unwrap();
    assert_eq!(
      describe,
      ControlCommand::ModuleDescribe {
        module_id: "spectrum".to_string(),
      }
    );
    let request = request_for_command(&describe, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "module.describe");
    assert_eq!(
      request.params,
      serde_json::json!({ "moduleId": "spectrum" })
    );

    let help = family_help_text("module");
    assert!(help.contains("plvs-cli module list <--json|--format text>"));
    assert!(help.contains("plvs-cli module describe <module-id> <--json|--format text>"));

    for invalid in [
      args(&["module", "list"]),
      args(&["module", "list", "extra", "--json"]),
      args(&["module", "describe", "--json"]),
      args(&["module", "describe", "spectrum"]),
      args(&["module", "describe", "spectrum", "--dry-run", "--json"]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn parses_panel_update_and_its_concurrency_options() {
    assert_eq!(
      parse_control_args(&args(&[
        "panel",
        "update",
        "levelMeter",
        "controls.json",
        "--json",
        "--expected-revision",
        "7",
        "--dry-run"
      ])),
      Ok(ControlCommand::PanelUpdate {
        panel_id: "levelMeter".to_string(),
        input: "controls.json".to_string(),
        expected_revision: Some(7),
        dry_run: true,
      })
    );
    for invalid in [
      args(&["panel", "update", "levelMeter", "--json"]),
      args(&[
        "panel",
        "update",
        "levelMeter",
        "a.json",
        "b.json",
        "--json",
      ]),
      args(&["panel", "update", "levelMeter", "-", "--bogus", "--json"]),
      args(&["panel", "update", "levelMeter", "-"]),
    ] {
      assert!(parse_control_args(&invalid).is_err());
    }
  }

  #[test]
  fn builds_panel_update_request_from_stdin() {
    let command = ControlCommand::PanelUpdate {
      panel_id: "levelMeter".to_string(),
      input: "-".to_string(),
      expected_revision: Some(7),
      dry_run: true,
    };
    let request = request_for_command(
      &command,
      &mut Cursor::new(br#"{"mode":"rms","playbackMax":true}"#),
    )
    .unwrap();

    assert_eq!(request.method, "panel.update");
    assert_eq!(request.params["panelId"], "levelMeter");
    assert_eq!(request.params["patch"]["mode"], "rms");
    assert_eq!(request.params["expectedRevision"], 7);
    assert_eq!(request.params["dryRun"], true);
  }

  #[test]
  fn parses_panel_reset_and_its_concurrency_options() {
    assert_eq!(
      parse_control_args(&args(&[
        "panel",
        "reset",
        "spectrum",
        "--json",
        "--expected-revision",
        "8",
        "--dry-run"
      ])),
      Ok(ControlCommand::PanelReset {
        panel_id: "spectrum".to_string(),
        expected_revision: Some(8),
        dry_run: true,
      })
    );
    for invalid in [
      args(&["panel", "reset", "--json"]),
      args(&["panel", "reset", "spectrum", "extra", "--json"]),
      args(&["panel", "reset", "spectrum", "--bogus", "--json"]),
      args(&["panel", "reset", "spectrum"]),
    ] {
      assert!(parse_control_args(&invalid).is_err());
    }
  }

  #[test]
  fn builds_panel_reset_request_without_an_input_document() {
    let command = ControlCommand::PanelReset {
      panel_id: "spectrum".to_string(),
      expected_revision: Some(8),
      dry_run: true,
    };
    let request = request_for_command(&command, &mut Cursor::new([])).unwrap();

    assert_eq!(request.method, "panel.reset");
    assert_eq!(request.params["panelId"], "spectrum");
    assert_eq!(request.params["expectedRevision"], 8);
    assert_eq!(request.params["dryRun"], true);
    assert!(request.params.get("patch").is_none());
  }

  #[test]
  fn parses_and_builds_panel_describe() {
    let command = parse_control_args(&args(&["panel", "describe", "spectrum", "--json"])).unwrap();
    assert_eq!(
      command,
      ControlCommand::PanelDescribe {
        panel_id: "spectrum".to_string(),
      }
    );
    let request = request_for_command(&command, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "panel.describe");
    assert_eq!(request.params, serde_json::json!({ "panelId": "spectrum" }));

    for invalid in [
      args(&["panel", "describe", "--json"]),
      args(&["panel", "describe", "spectrum"]),
      args(&["panel", "describe", "spectrum", "--dry-run", "--json"]),
      args(&[
        "panel",
        "describe",
        "spectrum",
        "--expected-revision",
        "1",
        "--json",
      ]),
    ] {
      assert!(parse_control_args(&invalid).is_err());
    }
  }

  #[test]
  fn parses_axis_read_and_mutation_commands() {
    assert_eq!(
      parse_control_args(&args(&["axis", "describe", "--json"])),
      Ok(ControlCommand::AxisDescribe)
    );
    assert_eq!(
      parse_control_args(&args(&["axis", "inspect", "--json"])),
      Ok(ControlCommand::AxisInspect)
    );
    assert_eq!(
      parse_control_args(&args(&[
        "axis",
        "shared",
        "update",
        "frequency",
        "range.json",
        "--json",
        "--expected-revision",
        "3",
        "--dry-run",
      ])),
      Ok(ControlCommand::AxisSharedUpdate {
        kind: "frequency".to_string(),
        input: "range.json".to_string(),
        expected_revision: Some(3),
        dry_run: true,
      })
    );
    assert_eq!(
      parse_control_args(&args(&[
        "axis",
        "shared",
        "reset",
        "time",
        "--json",
        "--expected-revision",
        "3",
      ])),
      Ok(ControlCommand::AxisSharedReset {
        kind: "time".to_string(),
        expected_revision: Some(3),
        dry_run: false,
      })
    );
    assert_eq!(
      parse_control_args(&args(&[
        "axis",
        "panel",
        "update",
        "spectrum",
        "frequency",
        "axis.json",
        "--json",
        "--expected-revision",
        "3",
      ])),
      Ok(ControlCommand::AxisPanelUpdate {
        panel_id: "spectrum".to_string(),
        kind: "frequency".to_string(),
        input: "axis.json".to_string(),
        expected_revision: Some(3),
        dry_run: false,
      })
    );
    assert_eq!(
      parse_control_args(&args(&[
        "axis",
        "panel",
        "reset",
        "waveform",
        "time",
        "--json",
        "--expected-revision",
        "3",
      ])),
      Ok(ControlCommand::AxisPanelReset {
        panel_id: "waveform".to_string(),
        kind: "time".to_string(),
        expected_revision: Some(3),
        dry_run: false,
      })
    );
  }

  #[test]
  fn builds_axis_requests_and_reads_update_documents() {
    let shared = request_for_command(
      &ControlCommand::AxisSharedUpdate {
        kind: "frequency".to_string(),
        input: "-".to_string(),
        expected_revision: Some(3),
        dry_run: true,
      },
      &mut Cursor::new(br#"{"minHz":200,"maxHz":5000}"#),
    )
    .unwrap();
    assert_eq!(shared.method, "axis.shared.update");
    assert_eq!(shared.params["range"]["minHz"], 200);
    assert_eq!(shared.params["expectedRevision"], 3);

    let panel = request_for_command(
      &ControlCommand::AxisPanelUpdate {
        panel_id: "spectrum".to_string(),
        kind: "frequency".to_string(),
        input: "-".to_string(),
        expected_revision: None,
        dry_run: false,
      },
      &mut Cursor::new(br#"{"linked":false}"#),
    )
    .unwrap();
    assert_eq!(panel.method, "axis.panel.update");
    assert_eq!(panel.params["panelId"], "spectrum");
    assert_eq!(panel.params["patch"]["linked"], false);

    let reset = request_for_command(
      &ControlCommand::AxisPanelReset {
        panel_id: "waveform".to_string(),
        kind: "time".to_string(),
        expected_revision: None,
        dry_run: false,
      },
      &mut Cursor::new([]),
    )
    .unwrap();
    assert_eq!(reset.method, "axis.panel.reset");
    assert_eq!(
      reset.params,
      serde_json::json!({
        "panelId": "waveform",
        "kind": "time",
        "dryRun": false,
      })
    );
  }

  #[test]
  fn rejects_incomplete_or_unsupported_axis_cli_input() {
    for invalid in [
      args(&["axis", "describe"]),
      args(&["axis", "shared", "update", "frequency", "--json"]),
      args(&["axis", "shared", "reset", "frequency", "extra", "--json"]),
      args(&["axis", "panel", "update", "spectrum", "frequency", "--json"]),
      args(&["axis", "panel", "reset", "spectrum", "--json"]),
      args(&["axis", "inspect", "--expected-revision", "1", "--json"]),
    ] {
      assert!(parse_control_args(&invalid).is_err());
    }
  }

  #[test]
  fn parses_and_builds_preset_read_commands() {
    assert_eq!(
      parse_control_args(&args(&["preset", "list", "--json"])),
      Ok(ControlCommand::PresetList)
    );
    let describe =
      parse_control_args(&args(&["preset", "describe", "preset-1", "--json"])).unwrap();
    assert_eq!(
      describe,
      ControlCommand::PresetDescribe {
        preset_id: "preset-1".to_string(),
      }
    );
    let request = request_for_command(&describe, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "preset.describe");
    assert_eq!(request.params["presetId"], "preset-1");
    assert!(request.params.get("expectedRevision").is_none());

    for invalid in [
      args(&["preset", "list"]),
      args(&["preset", "list", "extra", "--json"]),
      args(&["preset", "describe", "--json"]),
      args(&[
        "preset",
        "describe",
        "preset-1",
        "--expected-revision",
        "-1",
        "--json",
      ]),
    ] {
      assert!(parse_control_args(&invalid).is_err());
    }
  }

  #[test]
  fn parses_and_builds_preset_mutation_commands() {
    let save = parse_control_args(&args(&[
      "preset",
      "save",
      "New Mix",
      "--json",
      "--expected-revision",
      "4",
      "--dry-run",
    ]))
    .unwrap();
    assert_eq!(
      save,
      ControlCommand::PresetSave {
        name: "New Mix".to_string(),
        expected_revision: Some(4),
        dry_run: true,
      }
    );
    let request = request_for_command(&save, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "preset.save");
    assert_eq!(request.params["name"], "New Mix");
    assert_eq!(request.params["expectedRevision"], 4);
    assert_eq!(request.params["dryRun"], true);

    let update = parse_control_args(&args(&[
      "preset",
      "update",
      "preset-1",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    assert!(matches!(update, ControlCommand::PresetUpdate { .. }));
    assert_eq!(
      request_for_command(&update, &mut Cursor::new([]))
        .unwrap()
        .method,
      "preset.update"
    );

    let apply = parse_control_args(&args(&[
      "preset",
      "apply",
      "preset-1",
      "--json",
      "--expected-revision",
      "4",
      "--dry-run",
    ]))
    .unwrap();
    let request = request_for_command(&apply, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "preset.apply");
    assert_eq!(request.params["presetId"], "preset-1");
    assert_eq!(request.params["dryRun"], true);

    let rename = parse_control_args(&args(&[
      "preset",
      "rename",
      "preset-1",
      "Renamed Mix",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    assert!(matches!(rename, ControlCommand::PresetRename { .. }));
    let delete = parse_control_args(&args(&[
      "preset",
      "delete",
      "preset-1",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    assert!(matches!(delete, ControlCommand::PresetDelete { .. }));

    let reorder = parse_control_args(&args(&[
      "preset",
      "reorder",
      "-",
      "--json",
      "--expected-revision",
      "7",
    ]))
    .unwrap();
    let mut stdin = Cursor::new(br#"{"presetIds":["preset-2","preset-1"]}"#);
    let request = request_for_command(&reorder, &mut stdin).unwrap();
    assert_eq!(request.method, "preset.reorder");
    assert_eq!(
      request.params["presetIds"],
      serde_json::json!(["preset-2", "preset-1"])
    );
    assert_eq!(request.params["expectedRevision"], 7);
    assert_eq!(request.params["dryRun"], false);
  }

  #[test]
  fn rejects_invalid_preset_mutation_arguments() {
    for invalid in [
      args(&["preset", "save", "Mix"]),
      args(&["preset", "save", "Mix", "--json", "--expected-revision"]),
      args(&["preset", "update", "--json"]),
      args(&["preset", "rename", "preset-1", "--json"]),
      args(&["preset", "delete", "preset-1", "extra", "--json"]),
      args(&["preset", "reorder", "--json"]),
      args(&["preset", "reorder", "file.json", "--json", "--unknown"]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn parses_and_builds_settings_commands() {
    assert_eq!(
      parse_control_args(&args(&["settings", "describe", "--json"])),
      Ok(ControlCommand::SettingsDescribe)
    );
    assert_eq!(
      parse_control_args(&args(&["settings", "inspect", "--json"])),
      Ok(ControlCommand::SettingsInspect)
    );
    let update = parse_control_args(&args(&[
      "settings",
      "update",
      "-",
      "--json",
      "--expected-revision",
      "3",
      "--allow-measurement-restart",
      "--dry-run",
    ]))
    .unwrap();
    let mut stdin = Cursor::new(br#"{"interfaceSize":"large"}"#);
    let request = request_for_command(&update, &mut stdin).unwrap();
    assert_eq!(request.method, "settings.update");
    assert_eq!(request.params["patch"]["interfaceSize"], "large");
    assert_eq!(request.params["expectedRevision"], 3);
    assert_eq!(request.params["allowMeasurementRestart"], true);
    assert_eq!(request.params["dryRun"], true);

    for invalid in [
      args(&["settings", "describe"]),
      args(&["settings", "inspect", "extra", "--json"]),
      args(&["settings", "update", "--json"]),
      args(&[
        "settings",
        "update",
        "-",
        "--json",
        "--expected-revision",
        "-1",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn parses_and_builds_revision_wait() {
    let command = parse_control_args(&args(&[
      "wait",
      "--after-revision",
      "4",
      "--timeout-ms",
      "5000",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&command, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "app.wait");
    assert_eq!(request.params["afterRevision"], 4);
    assert_eq!(request.params["timeoutMs"], 5000);

    for invalid in [
      args(&["wait", "--json"]),
      args(&["wait", "--after-revision", "0"]),
      args(&[
        "wait",
        "--after-revision",
        "0",
        "--timeout-ms",
        "99",
        "--json",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn parses_and_builds_transport_commands() {
    assert_eq!(
      parse_control_args(&args(&["transport", "inspect", "--json"])),
      Ok(ControlCommand::TransportInspect)
    );
    let start = parse_control_args(&args(&[
      "transport",
      "live",
      "start",
      "--expected-revision",
      "4",
      "--allow-stop-file-analysis",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&start, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "transport.live.start");
    assert_eq!(request.params["expectedRevision"], 4);
    assert_eq!(request.params["allowStopFileAnalysis"], true);
    assert!(request.params.get("dryRun").is_none());

    let select = parse_control_args(&args(&[
      "transport",
      "file",
      "select",
      "session-1",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    let request = request_for_command(&select, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "transport.file.select");
    assert_eq!(request.params["sessionId"], "session-1");

    let restore = parse_control_args(&args(&[
      "transport",
      "file",
      "restore",
      "session-1",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    let request = request_for_command(&restore, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "transport.file.restore");
    assert_eq!(request.params["sessionId"], "session-1");
    assert!(request.params.get("dryRun").is_none());

    let snapshot = parse_control_args(&args(&[
      "transport",
      "snapshot",
      "select",
      "--offset-sec",
      "12.5",
      "--dry-run",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    let request = request_for_command(&snapshot, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "transport.snapshot.select");
    assert_eq!(request.params["offsetSec"], 12.5);
    assert_eq!(request.params["dryRun"], true);

    let clear = parse_control_args(&args(&[
      "transport",
      "snapshot",
      "clear",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    let request = request_for_command(&clear, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "transport.snapshot.clear");

    for invalid in [
      args(&["transport", "inspect"]),
      args(&["transport", "live", "start", "--json", "extra"]),
      args(&[
        "transport",
        "live",
        "start",
        "--expected-revision",
        "0",
        "--dry-run",
        "--json",
      ]),
      args(&["transport", "file", "analyze", "--json"]),
      args(&[
        "transport",
        "file",
        "analyze",
        "mix.wav",
        "--track",
        "-1",
        "--json",
        "--expected-revision",
        "0",
      ]),
      args(&[
        "transport",
        "file",
        "select",
        "session-1",
        "--track",
        "1",
        "--json",
        "--expected-revision",
        "0",
      ]),
      args(&[
        "transport",
        "snapshot",
        "select",
        "--json",
        "--expected-revision",
        "0",
      ]),
      args(&[
        "transport",
        "snapshot",
        "select",
        "--offset-sec",
        "-0.1",
        "--json",
        "--expected-revision",
        "0",
      ]),
      args(&[
        "transport",
        "source",
        "file",
        "--allow-stop-file-analysis",
        "--json",
      ]),
      args(&[
        "transport",
        "live",
        "stop",
        "--expected-revision",
        "-1",
        "--json",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn canonicalizes_transport_analysis_paths_before_transport() {
    let path = std::env::temp_dir().join(format!("plvs-transport-{}.wav", std::process::id()));
    fs::write(&path, []).unwrap();
    let command = ControlCommand::TransportMutation {
      method: "transport.file.analyze".to_string(),
      target_key: Some("path".to_string()),
      target: Some(path.to_string_lossy().into_owned()),
      expected_revision: None,
      allow_stop_file_analysis: false,
      track_index: None,
      dry_run: false,
    };
    let request = request_for_command(&command, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "transport.file.analyze");
    assert_eq!(
      Path::new(request.params["path"].as_str().unwrap()),
      fs::canonicalize(&path).unwrap()
    );
    assert!(request.params.get("trackIndex").is_none());
    let with_track = parse_control_args(&args(&[
      "transport",
      "file",
      "analyze",
      &path.to_string_lossy(),
      "--track",
      "2",
      "--json",
      "--expected-revision",
      "4",
    ]))
    .unwrap();
    let request = request_for_command(&with_track, &mut Cursor::new([])).unwrap();
    assert_eq!(request.params["trackIndex"], 2);
    fs::remove_file(path).unwrap();
  }

  #[test]
  fn parses_and_builds_device_commands() {
    assert_eq!(
      parse_control_args(&args(&["device", "list", "--json"])),
      Ok(ControlCommand::DeviceRead {
        method: "device.list".to_string(),
      })
    );
    assert_eq!(
      parse_control_args(&args(&["device", "inspect", "--json"])),
      Ok(ControlCommand::DeviceRead {
        method: "device.inspect".to_string(),
      })
    );

    let select = parse_control_args(&args(&[
      "device",
      "select",
      "lb-0123456789abcdef0123456789abcdef",
      "--expected-revision",
      "4",
      "--expected-generation",
      "7",
      "--allow-measurement-restart",
      "--dry-run",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&select, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "device.select");
    assert_eq!(
      request.params["deviceId"],
      "lb-0123456789abcdef0123456789abcdef"
    );
    assert_eq!(request.params["expectedRevision"], 4);
    assert_eq!(request.params["expectedGeneration"], 7);
    assert_eq!(request.params["allowMeasurementRestart"], true);
    assert_eq!(request.params["dryRun"], true);

    let automatic = parse_control_args(&args(&[
      "device",
      "select",
      "default",
      "--expected-revision",
      "0",
      "--expected-generation",
      "0",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&automatic, &mut Cursor::new([])).unwrap();
    assert_eq!(request.params["deviceId"], "default");
    assert_eq!(request.params["allowMeasurementRestart"], false);
    assert_eq!(request.params["dryRun"], false);

    let application = parse_control_args(&args(&[
      "device",
      "select",
      "app-0123456789abcdef0123456789abcdef",
      "--expected-revision",
      "2",
      "--expected-generation",
      "3",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&application, &mut Cursor::new([])).unwrap();
    assert_eq!(
      request.params["deviceId"],
      "app-0123456789abcdef0123456789abcdef"
    );
  }

  #[test]
  fn device_commands_reject_ambiguous_ids_missing_guards_and_unrelated_flags() {
    for invalid in [
      args(&["devices", "list", "--json"]),
      args(&["device", "list"]),
      args(&["device", "inspect", "--json", "extra"]),
      args(&["device", "describe", "default", "--json"]),
      args(&[
        "device",
        "select",
        "Speakers",
        "--expected-revision",
        "1",
        "--expected-generation",
        "1",
        "--json",
      ]),
      args(&[
        "device",
        "select",
        "out:0",
        "--expected-revision",
        "1",
        "--expected-generation",
        "1",
        "--json",
      ]),
      args(&[
        "device",
        "select",
        "app-4242",
        "--expected-revision",
        "1",
        "--expected-generation",
        "1",
        "--json",
      ]),
      args(&[
        "device",
        "select",
        "LB-0123456789ABCDEF0123456789ABCDEF",
        "--expected-revision",
        "1",
        "--expected-generation",
        "1",
        "--json",
      ]),
      args(&[
        "device",
        "select",
        "default",
        "--expected-generation",
        "1",
        "--json",
      ]),
      args(&[
        "device",
        "select",
        "default",
        "--expected-revision",
        "1",
        "--json",
      ]),
      args(&[
        "device",
        "select",
        "default",
        "--expected-revision",
        "9007199254740992",
        "--expected-generation",
        "1",
        "--json",
      ]),
      args(&[
        "device",
        "select",
        "default",
        "--expected-revision",
        "1",
        "--expected-generation",
        "-1",
        "--json",
      ]),
      args(&[
        "device",
        "select",
        "default",
        "--expected-revision",
        "1",
        "--expected-generation",
        "1",
        "--out",
        "devices.json",
        "--json",
      ]),
      args(&[
        "device",
        "select",
        "default",
        "--expected-revision",
        "1",
        "--expected-generation",
        "1",
        "--allow-stop-file-analysis",
        "--json",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn device_help_is_scoped_and_lists_both_concurrency_guards() {
    let help = family_help_text("device");
    assert!(help.contains("plvs-cli device list <--json|--format text>"));
    assert!(help.contains("plvs-cli device inspect <--json|--format text>"));
    assert!(help.contains("--expected-revision <n> --expected-generation <n>"));
    assert!(help.contains("--allow-measurement-restart"));
    assert!(!help.contains("plvs-cli transport"));
  }

  #[test]
  fn local_input_failures_use_invalid_arguments_json_and_exit_three() {
    let unused_client = FakeClient {
      response: Err(ControlFailure::transport(
        "shouldNotReachTransport",
        "request construction should fail first",
        None,
      )),
    };

    let malformed = ControlCommand::WorkspaceApply {
      input: "-".to_string(),
      expected_revision: Some(1),
      dry_run: false,
    };
    let (report, exit) = execute(&malformed, &mut Cursor::new(b"not json"), &unused_client);
    let json = serde_json::to_value(report).unwrap();
    assert_eq!(exit, 3);
    assert_eq!(json["ok"], false);
    assert_eq!(json["error"]["code"], "invalidArguments");

    let missing_path = std::env::temp_dir()
      .join(format!("plvs-missing-transport-{}.wav", std::process::id()))
      .to_string_lossy()
      .into_owned();
    let missing_audio = ControlCommand::TransportMutation {
      method: "transport.file.analyze".to_string(),
      target_key: Some("path".to_string()),
      target: Some(missing_path),
      expected_revision: Some(1),
      allow_stop_file_analysis: false,
      track_index: None,
      dry_run: false,
    };
    let (report, exit) = execute(&missing_audio, &mut Cursor::new([]), &unused_client);
    let json = serde_json::to_value(report).unwrap();
    assert_eq!(exit, 3);
    assert_eq!(json["ok"], false);
    assert_eq!(json["error"]["code"], "invalidArguments");
  }

  #[test]
  fn help_matches_manifest_revision_policies_and_lists_v1_exit_classes() {
    let help = help_text();
    for entry in crate::cli_manifest::command_manifest()
      .unwrap()
      .commands
      .iter()
      .filter(|entry| entry.execution == "runningApp")
    {
      match entry.expected_revision.as_str() {
        "required" => assert!(entry.usage.contains(" --expected-revision <n>")),
        "optional" => assert!(entry.usage.contains("[--expected-revision <n>]")),
        "none" => assert!(!entry.usage.contains("--expected-revision")),
        policy => panic!("unexpected revision policy {policy}"),
      }
    }
    for code in 0..=5 {
      assert!(
        help.contains(&format!("  {code}  ")),
        "missing exit code {code}"
      );
    }
  }

  #[test]
  fn manifest_entries_appear_once_in_scoped_help_and_harness_commands_never_appear() {
    let manifest = crate::cli_manifest::command_manifest().unwrap();
    for entry in manifest
      .commands
      .iter()
      .filter(|entry| entry.execution == "runningApp")
    {
      let help = family_help_text(&entry.family);
      let expected = format!("  {}", entry.usage);
      assert_eq!(
        help.lines().filter(|line| *line == expected).count(),
        1,
        "wrong help count for {}",
        entry.id
      );
    }
    let help = help_text();
    for internal in ["--harness", "plvs-cli analyze", "plvs-cli capture"] {
      assert!(
        !help.contains(internal),
        "advertised internal command: {internal}"
      );
    }
  }

  #[test]
  fn every_running_manifest_leaf_parses_and_builds_its_declared_wire_method() {
    let manifest = crate::cli_manifest::command_manifest().unwrap();
    let mut parsed_methods = BTreeSet::new();
    for entry in manifest
      .commands
      .iter()
      .filter(|entry| entry.execution == "runningApp")
    {
      let argv = canonical_argv(entry);
      let parsed = parse_control_args(&argv)
        .unwrap_or_else(|error| panic!("{} did not parse from {argv:?}: {error}", entry.id));
      let method = command_name(&parsed);
      assert_eq!(
        Some(method.as_str()),
        entry.wire_method.as_deref(),
        "wrong mapping for {}",
        entry.id
      );
      let mut stdin = Cursor::new(canonical_stdin(&method));
      let request = request_for_command(&parsed, &mut stdin).unwrap_or_else(|error| {
        panic!(
          "{} did not build a request: {}",
          entry.id, error.error.message
        )
      });
      assert_eq!(request.method, method);
      let declared = entry
        .wire_params
        .properties
        .as_ref()
        .expect("wireParams object has properties");
      let actual = request
        .params
        .as_object()
        .expect("request params are an object");
      for key in actual.keys() {
        assert!(
          declared.contains_key(key),
          "{} emitted undeclared wire param {key}",
          entry.id
        );
      }
      assert!(
        parsed_methods.insert(method),
        "duplicate parsed method for {}",
        entry.id
      );
    }
    let manifest_methods = manifest
      .commands
      .iter()
      .filter_map(|entry| entry.wire_method.clone())
      .collect::<BTreeSet<_>>();
    assert_eq!(parsed_methods, manifest_methods);

    let mut orphaned = manifest_methods.clone();
    orphaned.insert("orphan.command".to_string());
    assert_ne!(
      parsed_methods, orphaned,
      "the coverage guard must reject an orphaned entry"
    );
  }

  #[test]
  fn reads_stdin_and_utf8_bom_layouts() {
    let mut stdin = Cursor::new(br#"{"type":"panel","panelId":"spectrum"}"#);
    assert_eq!(read_layout("-", &mut stdin).unwrap()["type"], "panel");

    let path = std::env::temp_dir().join(format!("plvs-layout-{}.json", std::process::id()));
    fs::write(
      &path,
      b"\xef\xbb\xbf{\"type\":\"panel\",\"panelId\":\"stats\"}",
    )
    .unwrap();
    assert_eq!(
      read_layout(path.to_str().unwrap(), &mut Cursor::new([])).unwrap()["panelId"],
      "stats"
    );
    fs::remove_file(path).unwrap();
  }

  struct FakeClient {
    response: Result<AppCall, ControlFailure>,
  }

  impl ControlClient for FakeClient {
    fn call(&self, request: JsonRpcRequest) -> Result<AppCall, ControlFailure> {
      self.response.clone().map(|mut call| {
        call.response["id"] = Value::String(request.id);
        call
      })
    }
  }

  fn descriptor_app() -> DescriptorApp {
    DescriptorApp {
      name: "PLVS Dev".to_string(),
      version: "0.14.5".to_string(),
      identifier: "com.soundoer.plvs.dev".to_string(),
    }
  }

  /// Answers with a fixed id instead of echoing the request's, so the id check can be exercised.
  struct FixedIdClient {
    response: Value,
  }

  impl ControlClient for FixedIdClient {
    fn call(&self, _request: JsonRpcRequest) -> Result<AppCall, ControlFailure> {
      Ok(AppCall {
        app: descriptor_app(),
        response: self.response.clone(),
      })
    }
  }

  fn transport_error(id: &str, reason: &str) -> Value {
    serde_json::json!({
      "jsonrpc": "2.0",
      "id": id,
      "error": {
        "code": -32003,
        "message": "The PLVS frontend is not ready for agent control.",
        "data": { "reason": reason, "layer": "transport" }
      }
    })
  }

  #[test]
  fn reported_details_are_flat_and_do_not_repeat_the_reason() {
    let client = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "error": {
            "code": -32050,
            "message": "The panel controls are invalid.",
            "data": {
              "reason": "invalidControls",
              "path": "$.params.patch",
              "details": {
                "issues": [{ "code": "outOfRange", "path": "$.speedPercent", "message": "nope" }]
              }
            }
          }
        }),
      }),
    };
    let (report, exit) = execute(&ControlCommand::Inspect, &mut Cursor::new([]), &client);
    let json = serde_json::to_value(report).unwrap();
    assert_eq!(exit, 1);
    assert_eq!(json["error"]["code"], "invalidControls");
    // The documented path, not `details.details.issues`.
    assert_eq!(json["error"]["details"]["issues"][0]["code"], "outOfRange");
    assert_eq!(json["error"]["details"]["path"], "$.params.patch");
    assert!(json["error"]["details"].get("reason").is_none());
    assert!(json["error"]["details"].get("details").is_none());

    // A payload with nothing but a reason reports no details at all rather than an echo.
    let bare = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "error": {
            "code": -32050,
            "message": "gone",
            "data": { "reason": "panelNotFound", "path": "$.params.panelId" }
          }
        }),
      }),
    };
    let (report, _) = execute(&ControlCommand::Inspect, &mut Cursor::new([]), &bare);
    let json = serde_json::to_value(report).unwrap();
    assert_eq!(
      json["error"]["details"],
      serde_json::json!({ "path": "$.params.panelId" })
    );
  }

  #[test]
  fn json_rpc_invalid_params_exit_three_and_only_rename_the_generic_reason() {
    for (reason, public_code) in [
      ("invalidParams", "invalidArguments"),
      ("invalidControls", "invalidControls"),
      ("invalidDockLayout", "invalidDockLayout"),
    ] {
      let client = FakeClient {
        response: Ok(AppCall {
          app: descriptor_app(),
          response: serde_json::json!({
            "jsonrpc": "2.0",
            "id": "replaced",
            "error": {
              "code": -32602,
              "message": "Invalid method parameters.",
              "data": { "reason": reason }
            }
          }),
        }),
      };

      let (report, exit) = execute(&ControlCommand::Inspect, &mut Cursor::new([]), &client);
      assert_eq!(exit, 3, "wrong exit for {reason}");
      assert_eq!(
        serde_json::to_value(report).unwrap()["error"]["code"],
        public_code,
        "wrong public code for {reason}"
      );
    }
  }

  #[test]
  fn stable_app_error_classes_map_to_the_v1_exit_contract() {
    let cases = [
      ("revisionRequired", None, 3),
      ("uiGenerationRequired", None, 3),
      ("uiSurfaceNotFound", None, 3),
      ("uiTargetNotFound", None, 3),
      ("surfaceUnavailable", None, 3),
      ("uiActionUnavailable", None, 3),
      ("resourceNotFound", None, 3),
      ("panelNotFound", None, 3),
      ("axisNotFound", None, 3),
      ("presetNotFound", None, 3),
      ("deviceNotFound", None, 3),
      ("fileSessionNotFound", None, 3),
      ("dockPanelNotFound", None, 3),
      ("monitorNotFound", None, 3),
      ("fixtureNotFound", None, 3),
      ("revisionConflict", None, 4),
      ("uiGenerationConflict", None, 4),
      ("uiTargetNotVisible", None, 4),
      ("uiConflict", None, 4),
      ("uiBusy", None, 4),
      ("editorActive", None, 4),
      ("operationNotAllowed", None, 4),
      ("waitLimitReached", None, 4),
      ("busy", None, 4),
      ("controlUnavailable", None, 4),
      ("controlsUnavailable", None, 4),
      ("axisUnavailable", None, 4),
      ("transitionInProgress", None, 4),
      ("analysisInProgress", None, 4),
      ("dockActive", None, 4),
      ("fileModeActive", None, 4),
      ("fileAnalysisNotActive", None, 4),
      ("fileAnalysisNotComplete", None, 4),
      ("historyUnavailable", None, 4),
      ("confirmationRequired", None, 4),
      ("fileTrackSelectionRequired", None, 4),
      ("channelConfigurationChanged", None, 4),
      ("deviceInventoryChanged", None, 4),
      ("deviceUnavailable", None, 4),
      ("fixtureUnavailable", None, 4),
      ("fixtureConflict", None, 4),
      ("fixtureResetUnsafe", None, 4),
      ("timeout", None, 5),
      ("cancelled", None, 5),
      ("uiNotSettled", None, 5),
      ("unexpectedRuntimeFailure", None, 1),
      ("deviceStartFailed", None, 1),
      ("invalidControls", Some(-32602), 3),
    ];

    for (public_code, rpc_code, expected_exit) in cases {
      let failure = ControlFailure::application(
        descriptor_app(),
        ControlError {
          code: public_code.to_string(),
          message: "test failure".to_string(),
          details: None,
        },
        rpc_code,
      );
      assert_eq!(
        failure.exit_code, expected_exit,
        "wrong exit for {public_code} with RPC code {rpc_code:?}"
      );
    }
  }

  #[test]
  fn an_unattributed_server_error_keeps_its_reason_but_a_mismatched_reply_does_not() {
    // No request id could be recovered, so PLVS answered with the empty sentinel. The failure is
    // still real and its reason has to survive.
    let (report, exit) = execute(
      &ControlCommand::Inspect,
      &mut Cursor::new([]),
      &FixedIdClient {
        response: transport_error("", "invalidEnvelope"),
      },
    );
    assert_eq!(exit, 2);
    let json = serde_json::to_value(report).unwrap();
    assert_eq!(json["error"]["code"], "invalidEnvelope");

    // A non-empty id that belongs to someone else is a genuinely mismatched reply.
    let (report, exit) = execute(
      &ControlCommand::Inspect,
      &mut Cursor::new([]),
      &FixedIdClient {
        response: transport_error("someone-elses-request", "frontendNotReady"),
      },
    );
    assert_eq!(exit, 2);
    assert_eq!(
      serde_json::to_value(report).unwrap()["error"]["code"],
      "transportFailed"
    );
  }

  #[test]
  fn broker_busy_exits_two_while_app_wait_limits_and_busy_exit_four() {
    let broker_busy = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "error": {
            "code": -32006,
            "message": "PLVS has reached the agent-control request limit.",
            "data": { "reason": "busy", "layer": "transport" }
          }
        }),
      }),
    };
    let (report, exit) = execute(&ControlCommand::Inspect, &mut Cursor::new([]), &broker_busy);
    assert_eq!(exit, 2);
    assert_eq!(
      serde_json::to_value(report).unwrap()["error"]["code"],
      "busy"
    );

    let wait_limit_reached = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "error": {
            "code": -32070,
            "message": "Too many revision waits are active.",
            "data": { "reason": "waitLimitReached" }
          }
        }),
      }),
    };
    let (report, exit) = execute(
      &ControlCommand::Inspect,
      &mut Cursor::new([]),
      &wait_limit_reached,
    );
    assert_eq!(exit, 4);
    assert_eq!(
      serde_json::to_value(report).unwrap()["error"]["code"],
      "waitLimitReached"
    );

    let busy = ControlFailure::application(
      descriptor_app(),
      ControlError {
        code: "busy".to_string(),
        message: "Another app operation is busy.".to_string(),
        details: None,
      },
      None,
    );
    assert_eq!(busy.exit_code, 4);
  }

  #[test]
  fn capabilities_report_the_invoking_cli_version_independently_from_the_descriptor_app() {
    let mut golden = crate::cli_contract::golden_fixture("query.capabilities");
    golden["envelope"]["result"]["cliVersion"] = serde_json::json!(env!("CARGO_PKG_VERSION"));
    let mut app_result = golden["envelope"]["result"].clone();
    app_result.as_object_mut().unwrap().remove("cliVersion");
    let client = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "result": app_result
        }),
      }),
    };

    let (report, exit) = execute(&ControlCommand::Capabilities, &mut Cursor::new([]), &client);
    let report = serde_json::to_value(report).unwrap();
    let result = report["result"].clone();

    assert_eq!(exit, 0);
    assert_eq!(report, golden["envelope"]);
    assert_eq!(result["appVersion"], "99.99.99-app");
    assert_eq!(result["cliVersion"], env!("CARGO_PKG_VERSION"));
    assert_ne!(result["cliVersion"], result["appVersion"]);
  }

  #[test]
  fn wait_timeout_matches_the_v1_golden_error() {
    let golden = crate::cli_contract::golden_fixture("wait.timeout");
    let client = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "error": {
            "code": -32071,
            "message": "The app revision did not change before the timeout.",
            "data": {
              "reason": "timeout",
              "path": "$.params.timeoutMs",
              "details": { "afterRevision": 44, "currentRevision": 44 }
            }
          }
        }),
      }),
    };

    let (report, exit) = execute(&ControlCommand::Inspect, &mut Cursor::new([]), &client);

    assert_eq!(exit, golden["exitCode"].as_u64().unwrap() as u8);
    assert_eq!(serde_json::to_value(report).unwrap(), golden["envelope"]);
  }

  #[test]
  fn measurement_wait_timeout_matches_the_v1_golden_error() {
    let golden = crate::cli_contract::golden_fixture("measurementWait.timeout");
    let client = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "error": {
            "code": -32071,
            "message": "No different LIVE measurement sample was published before the timeout.",
            "data": {
              "reason": "timeout",
              "path": "$.params.timeoutMs",
              "details": {
                "afterGeneration": 3,
                "afterSequence": 127,
                "currentGeneration": 3,
                "currentSequence": 127,
                "liveState": "stopped"
              }
            }
          }
        }),
      }),
    };

    let (report, exit) = execute(&ControlCommand::Inspect, &mut Cursor::new([]), &client);

    assert_eq!(exit, golden["exitCode"].as_u64().unwrap() as u8);
    assert_eq!(serde_json::to_value(report).unwrap(), golden["envelope"]);
  }

  #[test]
  fn reports_success_app_errors_and_transport_exit_codes_without_tokens() {
    let command = ControlCommand::Inspect;
    let ok_client = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "result": { "revision": 4 }
        }),
      }),
    };
    let (report, exit) = execute(&command, &mut Cursor::new([]), &ok_client);
    let json = serde_json::to_value(report).unwrap();
    assert_eq!(exit, 0);
    assert_eq!(json["ok"], true);
    assert_eq!(json["result"]["revision"], 4);
    assert_eq!(json["schemaVersion"], 1);
    assert!(json.get("command").is_none());

    let app_error = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "error": {
            "code": -32004,
            "message": "conflict",
            "data": { "reason": "revisionConflict" }
          }
        }),
      }),
    };
    let (report, exit) = execute(&command, &mut Cursor::new([]), &app_error);
    assert_eq!(exit, 4);
    assert_eq!(
      serde_json::to_value(report).unwrap()["error"]["code"],
      "revisionConflict"
    );

    let authentication_error = FakeClient {
      response: Ok(AppCall {
        app: descriptor_app(),
        response: serde_json::json!({
          "jsonrpc": "2.0",
          "id": "replaced",
          "error": {
            "code": -32020,
            "message": "unauthorized",
            "data": { "reason": "unauthorized", "layer": "transport" }
          }
        }),
      }),
    };
    let (report, exit) = execute(&command, &mut Cursor::new([]), &authentication_error);
    assert_eq!(exit, 2);
    assert_eq!(
      serde_json::to_value(report).unwrap()["error"]["code"],
      "authenticationFailed"
    );

    let transport = FakeClient {
      response: Err(ControlFailure::transport(
        "appNotRunning",
        "not running",
        None,
      )),
    };
    let (report, exit) = execute(&command, &mut Cursor::new([]), &transport);
    let encoded = serde_json::to_string(&report).unwrap();
    assert_eq!(exit, 2);
    assert!(encoded.contains("appNotRunning"));
    assert!(!encoded.contains("token"));
    assert!(!encoded.contains("securityDescriptor"));
  }

  #[test]
  fn a_missing_descriptor_reads_differently_when_the_toggle_is_off() {
    let missing = DiscoveryError::new(DiscoveryErrorKind::Missing, "no descriptor");

    let disabled = discovery_failure(&missing, false);
    assert_eq!(disabled.error.code, "agentControlDisabled");
    assert_eq!(
      disabled.error.message,
      "Agent Control is disabled. Enable it in PLVS Settings."
    );

    let not_running = discovery_failure(&missing, true);
    assert_eq!(not_running.error.code, "appNotRunning");
    assert_eq!(not_running.error.message, "PLVS is not running.");
  }

  #[test]
  fn malformed_discovery_keeps_its_diagnostic_but_a_stale_process_reads_as_not_running() {
    let malformed = discovery_failure(
      &DiscoveryError::new(DiscoveryErrorKind::Malformed, "bad token"),
      true,
    );
    assert_eq!(malformed.error.code, "discoveryFailed");
    assert_eq!(malformed.error.message, "bad token");

    let stale = discovery_failure(
      &DiscoveryError::new(DiscoveryErrorKind::Stale, "pid 4321 is gone"),
      true,
    );
    assert_eq!(stale.error.code, "appNotRunning");
    assert_eq!(stale.error.message, "PLVS is not running.");
  }

  #[test]
  fn parses_and_builds_library_commands() {
    assert!(help_text().contains("plvs-cli theme export"));
    assert_eq!(
      parse_control_args(&args(&["theme", "list", "--json"])),
      Ok(ControlCommand::LibraryList {
        family: "theme".to_string(),
      })
    );

    let export = parse_control_args(&args(&[
      "loudness-profile",
      "export",
      "--ids",
      "p-1,p-2",
      "--out",
      "pack.json",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      export,
      ControlCommand::LibraryExport {
        family: "loudnessProfile".to_string(),
        ids: Some(vec!["p-1".to_string(), "p-2".to_string()]),
        out: Some("pack.json".to_string()),
      }
    );
    let request = request_for_command(&export, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "loudnessProfile.export");
    assert_eq!(request.params, serde_json::json!({ "ids": ["p-1", "p-2"] }));

    // A whole-library export omits `ids` rather than sending null: `protocol.js` reads an absent
    // `ids` as the whole library and rejects any non-array value it is given.
    let all = parse_control_args(&args(&["theme", "export", "--all", "--json"])).unwrap();
    let request = request_for_command(&all, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "theme.export");
    assert_eq!(request.params, serde_json::json!({}));

    let list = request_for_command(
      &ControlCommand::LibraryList {
        family: "preset".to_string(),
      },
      &mut Cursor::new([]),
    )
    .unwrap();
    assert_eq!(list.method, "preset.list");

    // `preset export` reaches this parser through `parse_preset_args`, which has its own flag loop.
    let preset_export =
      parse_control_args(&args(&["preset", "export", "--all", "--json"])).unwrap();
    let request = request_for_command(&preset_export, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "preset.export");
  }

  #[test]
  fn parses_theme_control_commands_and_help() {
    assert!(help_text().contains("plvs-cli theme inspect <--json|--format text>"));
    assert!(family_help_text("theme")
      .contains("theme duplicate <theme-id> <name> --expected-revision <n> --json [--dry-run]"));

    assert_eq!(
      parse_control_args(&args(&["theme", "inspect", "--json"])),
      Ok(ControlCommand::ThemeRead {
        method: "theme.inspect".to_string(),
        theme_id: None,
      })
    );
    assert_eq!(
      parse_control_args(&args(&["theme", "describe", "plvs-dark", "--json"])),
      Ok(ControlCommand::ThemeRead {
        method: "theme.describe".to_string(),
        theme_id: Some("plvs-dark".to_string()),
      })
    );
    for (action, positionals, method) in [
      ("select", vec!["plvs-light"], "theme.select"),
      ("follow-system", vec![], "theme.followSystem"),
      ("create", vec!["theme.json"], "theme.create"),
      ("update", vec!["custom-a", "theme.json"], "theme.update"),
      ("rename", vec!["custom-a", "Studio"], "theme.rename"),
      (
        "duplicate",
        vec!["plvs-dark", "Dark Copy"],
        "theme.duplicate",
      ),
      ("delete", vec!["custom-a"], "theme.delete"),
      ("reorder", vec!["order.json"], "theme.reorder"),
    ] {
      let mut command = vec!["theme", action];
      command.extend(positionals);
      command.extend(["--expected-revision", "7", "--json", "--dry-run"]);
      let parsed = parse_control_args(&args(&command)).unwrap();
      assert_eq!(command_name(&parsed), method);
    }
  }

  #[test]
  fn builds_theme_document_and_reorder_requests_from_stdin() {
    let create = parse_control_args(&args(&[
      "theme",
      "create",
      "-",
      "--expected-revision",
      "3",
      "--json",
      "--dry-run",
    ]))
    .unwrap();
    let mut create_stdin = Cursor::new(b"\xef\xbb\xbf{\"version\":2,\"name\":\"Studio\"}".to_vec());
    let request = request_for_command(&create, &mut create_stdin).unwrap();
    assert_eq!(request.method, "theme.create");
    assert_eq!(request.params["document"]["name"], "Studio");
    assert_eq!(request.params["expectedRevision"], 3);
    assert_eq!(request.params["dryRun"], true);

    let update = parse_control_args(&args(&[
      "theme",
      "update",
      "custom-a",
      "-",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(
      &update,
      &mut Cursor::new(br#"{"version":2,"name":"Updated"}"#),
    )
    .unwrap();
    assert_eq!(request.method, "theme.update");
    assert_eq!(request.params["themeId"], "custom-a");
    assert_eq!(request.params["document"]["name"], "Updated");

    let reorder = parse_control_args(&args(&[
      "theme",
      "reorder",
      "-",
      "--expected-revision",
      "5",
      "--json",
    ]))
    .unwrap();
    let request =
      request_for_command(&reorder, &mut Cursor::new(br#"["custom-b","custom-a"]"#)).unwrap();
    assert_eq!(request.method, "theme.reorder");
    assert_eq!(
      request.params["themeIds"],
      serde_json::json!(["custom-b", "custom-a"])
    );
  }

  #[test]
  fn rejects_invalid_theme_control_forms_before_transport() {
    for invalid in [
      args(&["theme", "inspect"]),
      args(&[
        "theme",
        "describe",
        "plvs-dark",
        "--expected-revision",
        "0",
        "--json",
      ]),
      args(&["theme", "follow-system", "--json"]),
      args(&[
        "theme",
        "create",
        "theme.json",
        "--expected-revision",
        "0",
        "--all",
        "--json",
      ]),
      args(&[
        "theme",
        "update",
        "custom-a",
        "--expected-revision",
        "0",
        "--json",
      ]),
      args(&[
        "theme",
        "rename",
        "custom-a",
        "--expected-revision",
        "0",
        "--json",
      ]),
      args(&[
        "theme",
        "duplicate",
        "plvs-dark",
        "Copy",
        "--out",
        "copy.json",
        "--expected-revision",
        "0",
        "--json",
      ]),
      args(&[
        "theme",
        "delete",
        "custom-a",
        "extra",
        "--expected-revision",
        "0",
        "--json",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }

    let command = parse_control_args(&args(&[
      "theme",
      "reorder",
      "-",
      "--expected-revision",
      "0",
      "--json",
    ]))
    .unwrap();
    let failure =
      request_for_command(&command, &mut Cursor::new(br#"{"themeIds":[]}"#)).unwrap_err();
    assert_eq!(failure.error.code, "invalidArguments");

    let command = parse_control_args(&args(&[
      "theme",
      "create",
      "-",
      "--expected-revision",
      "0",
      "--json",
    ]))
    .unwrap();
    let failure = request_for_command(&command, &mut Cursor::new(b"not-json")).unwrap_err();
    assert_eq!(failure.error.code, "invalidArguments");
  }

  #[test]
  fn parses_loudness_profile_control_commands_and_help() {
    assert!(help_text()
      .contains("plvs-cli loudness-profile describe <profile-id> <--json|--format text>"));
    assert!(family_help_text("loudness-profile")
      .contains("loudness-profile create <file|-> --expected-revision <n> --json [--dry-run]"));

    assert_eq!(
      parse_control_args(&args(&["loudness-profile", "describe", "prof-a", "--json"])),
      Ok(ControlCommand::LoudnessProfileDescribe {
        profile_id: "prof-a".to_string(),
      })
    );
    for (action, positionals) in [
      ("select", vec!["off"]),
      ("create", vec!["profile.json"]),
      ("update", vec!["prof-a", "profile.json"]),
      ("rename", vec!["prof-a", "Broadcast"]),
      ("delete", vec!["prof-a"]),
      ("reorder", vec!["order.json"]),
    ] {
      let mut command = vec!["loudness-profile", action];
      command.extend(positionals);
      command.extend(["--expected-revision", "7", "--json", "--dry-run"]);
      let parsed = parse_control_args(&args(&command)).unwrap();
      assert_eq!(command_name(&parsed), format!("loudnessProfile.{action}"));
    }
  }

  #[test]
  fn builds_loudness_profile_document_and_reorder_requests_from_stdin() {
    let create = parse_control_args(&args(&[
      "loudness-profile",
      "create",
      "-",
      "--expected-revision",
      "3",
      "--json",
      "--dry-run",
    ]))
    .unwrap();
    let mut create_stdin = Cursor::new(
      b"\xef\xbb\xbf{\"name\":\"Broadcast\",\"referenceLufs\":-23,\"rules\":[]}".to_vec(),
    );
    let request = request_for_command(&create, &mut create_stdin).unwrap();
    assert_eq!(request.method, "loudnessProfile.create");
    assert_eq!(request.params["document"]["name"], "Broadcast");
    assert_eq!(request.params["expectedRevision"], 3);
    assert_eq!(request.params["dryRun"], true);

    let update = parse_control_args(&args(&[
      "loudness-profile",
      "update",
      "prof-a",
      "-",
      "--expected-revision",
      "4",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(
      &update,
      &mut Cursor::new(br#"{"name":"Updated","referenceLufs":null,"rules":[]}"#),
    )
    .unwrap();
    assert_eq!(request.method, "loudnessProfile.update");
    assert_eq!(request.params["profileId"], "prof-a");
    assert_eq!(request.params["document"]["name"], "Updated");

    let reorder = parse_control_args(&args(&[
      "loudness-profile",
      "reorder",
      "-",
      "--expected-revision",
      "5",
      "--json",
    ]))
    .unwrap();
    let request =
      request_for_command(&reorder, &mut Cursor::new(br#"["prof-b","prof-a"]"#)).unwrap();
    assert_eq!(request.method, "loudnessProfile.reorder");
    assert_eq!(
      request.params["profileIds"],
      serde_json::json!(["prof-b", "prof-a"])
    );
  }

  #[test]
  fn rejects_invalid_loudness_profile_control_forms() {
    for invalid in [
      args(&["loudness-profile", "describe", "prof-a"]),
      args(&[
        "loudness-profile",
        "describe",
        "prof-a",
        "--expected-revision",
        "0",
        "--json",
      ]),
      args(&["loudness-profile", "select", "off", "--json"]),
      args(&[
        "loudness-profile",
        "create",
        "profile.json",
        "--expected-revision",
        "0",
        "--all",
        "--json",
      ]),
      args(&[
        "loudness-profile",
        "update",
        "prof-a",
        "--expected-revision",
        "0",
        "--json",
      ]),
      args(&[
        "loudness-profile",
        "rename",
        "prof-a",
        "--expected-revision",
        "0",
        "--json",
      ]),
      args(&[
        "loudness-profile",
        "delete",
        "prof-a",
        "extra",
        "--expected-revision",
        "0",
        "--json",
      ]),
      args(&[
        "loudness-profile",
        "reorder",
        "order.json",
        "--out",
        "copy.json",
        "--expected-revision",
        "0",
        "--json",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }

    let command = parse_control_args(&args(&[
      "loudness-profile",
      "reorder",
      "-",
      "--expected-revision",
      "0",
      "--json",
    ]))
    .unwrap();
    let failure =
      request_for_command(&command, &mut Cursor::new(br#"{"profileIds":[]}"#)).unwrap_err();
    assert_eq!(failure.error.code, "invalidArguments");
  }

  #[test]
  fn rejects_invalid_library_commands() {
    for invalid in [
      args(&["theme", "list"]),
      args(&["theme", "list", "--expected-revision", "3", "--json"]),
      // A list that quietly accepted the export and import options would answer a user who asked
      // to export with a listing instead.
      args(&["theme", "list", "--all", "--json"]),
      args(&["theme", "list", "--out", "pack.json", "--json"]),
      args(&["theme", "list", "--dry-run", "--json"]),
      args(&["theme", "list", "extra", "--json"]),
      args(&["theme", "export", "--json"]),
      args(&["theme", "export", "--all", "--ids", "t-1", "--json"]),
      args(&["theme", "export", "--all", "--dry-run", "--json"]),
      args(&[
        "theme",
        "export",
        "--all",
        "--expected-revision",
        "3",
        "--json",
      ]),
      args(&["theme", "export", "--all", "extra", "--json"]),
      args(&["theme", "export", "--ids", " , ", "--json"]),
      args(&["theme", "import", "pack.json", "--json"]),
      args(&["theme", "import", "--expected-revision", "3", "--json"]),
      args(&[
        "theme",
        "import",
        "pack.json",
        "--out",
        "copy.json",
        "--expected-revision",
        "3",
        "--json",
      ]),
      args(&[
        "theme",
        "import",
        "pack.json",
        "--all",
        "--expected-revision",
        "3",
        "--json",
      ]),
      args(&["theme", "reorder", "order.json", "--json"]),
      args(&["loudness-profile", "list"]),
      args(&["preset", "export", "--all"]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }

    // Every message names the family word the user typed. `loudnessProfile` is the wire name and
    // is not a command anyone can run.
    let rejected = parse_control_args(&args(&[
      "loudness-profile",
      "export",
      "--all",
      "--dry-run",
      "--json",
    ]))
    .unwrap_err();
    assert_eq!(
      rejected,
      "The loudness-profile export command does not accept --expected-revision or --dry-run."
    );
  }

  #[test]
  fn parses_and_builds_config_export() {
    assert!(help_text().contains("plvs-cli config export --json [--out <file>]"));
    assert!(help_text()
      .contains("plvs-cli config import <file|-> --expected-revision <n> --json [--dry-run]"));
    assert_eq!(
      parse_control_args(&args(&[
        "config",
        "export",
        "--json",
        "--out",
        "all.plvsconfig"
      ])),
      Ok(ControlCommand::ConfigExport {
        out: Some("all.plvsconfig".to_string()),
      })
    );
    let request = request_for_command(
      &ControlCommand::ConfigExport { out: None },
      &mut Cursor::new([]),
    )
    .unwrap();
    assert_eq!(request.method, "config.export");
    assert_eq!(request.params, serde_json::json!({}));

    for invalid in [
      args(&["config", "export"]),
      args(&["config", "export", "--json", "--dry-run"]),
      args(&["config", "export", "--json", "extra"]),
      args(&["config", "import", "all.plvsconfig", "--json"]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn parses_and_builds_config_import() {
    let command = parse_control_args(&args(&[
      "config",
      "import",
      "-",
      "--expected-revision",
      "7",
      "--json",
      "--dry-run",
    ]))
    .unwrap();
    assert_eq!(
      command,
      ControlCommand::ConfigImport {
        input: "-".to_string(),
        expected_revision: Some(7),
        dry_run: true,
      }
    );
    let mut stdin =
      Cursor::new(br#"{"app":"PLVS","kind":"configuration-profile","version":1}"#.to_vec());
    let request = request_for_command(&command, &mut stdin).unwrap();
    assert_eq!(request.method, "config.import");
    assert_eq!(request.params["expectedRevision"], 7);
    assert_eq!(request.params["dryRun"], true);
    assert_eq!(
      request.params["configuration"]["kind"],
      "configuration-profile"
    );

    for invalid in [
      args(&["config", "import", "file.plvsconfig", "--json"]),
      args(&[
        "config",
        "import",
        "file.plvsconfig",
        "--expected-revision",
        "0",
      ]),
      args(&[
        "config",
        "import",
        "file.plvsconfig",
        "--expected-revision",
        "0",
        "--json",
        "extra",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  #[test]
  fn builds_a_library_import_request_from_a_document() {
    let import = parse_control_args(&args(&[
      "preset",
      "import",
      "-",
      "--expected-revision",
      "3",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      import,
      ControlCommand::LibraryImport {
        family: "preset".to_string(),
        input: "-".to_string(),
        expected_revision: Some(3),
        dry_run: false,
      }
    );
    let request = request_for_command(
      &import,
      &mut Cursor::new(br#"{"app":"PLVS","kind":"presets-pack","version":1,"items":[]}"#),
    )
    .unwrap();
    assert_eq!(request.method, "preset.import");
    assert_eq!(request.params["pack"]["kind"], "presets-pack");
    assert_eq!(request.params["expectedRevision"], 3);
    assert_eq!(request.params["dryRun"], false);
  }

  #[test]
  fn library_not_found_reasons_map_to_exit_three() {
    for reason in [
      "moduleNotFound",
      "themeNotFound",
      "loudnessProfileNotFound",
      "invalidProfile",
      "invalidPermutation",
    ] {
      let failure = ControlFailure::application(
        descriptor_app(),
        ControlError {
          code: reason.to_string(),
          message: "missing".to_string(),
          details: None,
        },
        None,
      );
      assert_eq!(failure.exit_code, 3, "wrong exit for {reason}");
    }
  }

  #[test]
  fn writing_the_pack_replaces_it_with_the_path_it_was_written_to() {
    let path = std::env::temp_dir().join(format!("plvs-pack-{}.json", std::process::id()));
    let mut report = ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(serde_json::json!({
        "revision": 4,
        "pack": { "app": "PLVS", "kind": "theme-pack", "items": [] }
      })),
      error: None,
    };

    write_pack_file(&mut report, path.to_str().unwrap()).unwrap();

    let written: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(written["kind"], "theme-pack");
    let result = report.result.unwrap();
    assert_eq!(result["out"], path.to_str().unwrap());
    assert!(result.get("pack").is_none());
    assert_eq!(result["revision"], 4);
    fs::remove_file(path).unwrap();

    // A failure report carries no pack, and asking for one is not an error.
    let mut failed = failure_report(ControlFailure::invalid_arguments("nope"));
    write_pack_file(&mut failed, "unreachable.json").unwrap();
    assert!(failed.result.is_none());
  }

  #[test]
  fn oversized_pack_preserves_the_existing_file_and_the_report() {
    let path = std::env::temp_dir().join(format!("plvs-large-pack-{}.json", std::process::id()));
    fs::write(&path, "previous file").unwrap();
    let mut report = ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(serde_json::json!({
        "pack": { "name": "é".repeat(MAX_LIBRARY_PACK_BYTES / 2 - 7) },
      })),
      error: None,
    };
    let pack = &report.result.as_ref().unwrap()["pack"];
    assert!(serde_json::to_vec(pack).unwrap().len() <= MAX_LIBRARY_PACK_BYTES);

    let error = write_pack_file(&mut report, path.to_str().unwrap()).unwrap_err();

    assert!(error.contains("Select fewer items"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "previous file");
    assert!(report.result.as_ref().unwrap().get("pack").is_some());
    assert!(report.result.as_ref().unwrap().get("out").is_none());
    fs::remove_file(path).unwrap();
  }

  #[test]
  fn writing_a_configuration_replaces_it_with_the_path_it_was_written_to() {
    let path = std::env::temp_dir().join(format!("plvs-config-{}.json", std::process::id()));
    let command = ControlCommand::ConfigExport {
      out: Some(path.to_string_lossy().into_owned()),
    };
    let mut report = ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(serde_json::json!({
        "revision": 4,
        "configuration": {
          "app": "PLVS",
          "kind": "configuration-profile",
          "version": 1
        }
      })),
      error: None,
    };

    assert_eq!(finish_export(&command, &mut report, 0), 0);
    let written: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(written["kind"], "configuration-profile");
    let result = report.result.unwrap();
    assert_eq!(result["out"], path.to_string_lossy().as_ref());
    assert!(result.get("configuration").is_none());
    assert_eq!(result["revision"], 4);
    fs::remove_file(path).unwrap();
  }

  #[test]
  fn parses_transport_file_report_as_a_query_with_optional_out() {
    assert_eq!(
      parse_control_args(&args(&["transport", "file", "report", "file-1", "--json"])),
      Ok(ControlCommand::TransportReport {
        session_id: "file-1".to_string(),
        out: None,
        report_format: None,
      })
    );
    assert_eq!(
      parse_control_args(&args(&[
        "transport",
        "file",
        "report",
        "file-1",
        "--json",
        "--out",
        "mix-report.json"
      ])),
      Ok(ControlCommand::TransportReport {
        session_id: "file-1".to_string(),
        out: Some("mix-report.json".to_string()),
        report_format: None,
      })
    );
    let request = request_for_command(
      &ControlCommand::TransportReport {
        session_id: "file-1".to_string(),
        out: Some("mix-report.json".to_string()),
        report_format: None,
      },
      &mut Cursor::new([]),
    )
    .unwrap();
    assert_eq!(request.method, "transport.file.report");
    assert_eq!(request.params, serde_json::json!({ "sessionId": "file-1" }));

    for invalid in [
      args(&["transport", "file", "report", "--json"]),
      args(&["transport", "file", "report", "file-1"]),
      args(&[
        "transport",
        "file",
        "report",
        "file-1",
        "--json",
        "--expected-revision",
        "3",
      ]),
      args(&[
        "transport",
        "file",
        "report",
        "file-1",
        "--json",
        "--dry-run",
      ]),
      args(&["transport", "file", "report", "file-1", "--json", "--out"]),
      args(&["transport", "file", "report", "file-1", "extra", "--json"]),
    ] {
      assert!(parse_control_args(&invalid).is_err(), "parsed {invalid:?}");
    }
  }

  #[test]
  fn transport_file_report_rejects_text_output_because_it_can_write_a_file() {
    let error = parse_control_args(&args(&[
      "transport",
      "file",
      "report",
      "file-1",
      "--format",
      "text",
    ]))
    .unwrap_err();
    assert_eq!(
      error,
      "--format text is available only for read-oriented commands."
    );
  }

  #[test]
  fn writing_a_file_report_replaces_it_with_the_path_it_was_written_to() {
    let report_result = || {
      serde_json::json!({
        "revision": 4,
        "sessionId": "file-1",
        "report": { "schemaVersion": 1, "reportType": "fileAnalysis" }
      })
    };
    let command = |out: String| ControlCommand::TransportReport {
      session_id: "file-1".to_string(),
      out: Some(out),
      report_format: None,
    };

    let path = std::env::temp_dir().join(format!("plvs-file-report-{}.json", std::process::id()));
    let mut written = ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(report_result()),
      error: None,
    };
    assert_eq!(
      finish_export(
        &command(path.to_string_lossy().into_owned()),
        &mut written,
        0
      ),
      0
    );
    let file: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(file["reportType"], "fileAnalysis");
    let result = written.result.unwrap();
    assert_eq!(result["out"], path.to_string_lossy().as_ref());
    assert!(result.get("report").is_none());
    assert_eq!(result["sessionId"], "file-1");
    fs::remove_file(path).unwrap();

    // A write failure exits 1 and leaves the report recoverable from stdout.
    let mut failed = ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(report_result()),
      error: None,
    };
    assert_eq!(
      finish_export(&command(unwritable_path()), &mut failed, 0),
      1
    );
    assert_eq!(
      failed.result.unwrap()["report"]["reportType"],
      "fileAnalysis"
    );
  }

  #[test]
  fn parses_transport_file_report_format() {
    assert_eq!(
      parse_control_args(&args(&[
        "transport",
        "file",
        "report",
        "file-1",
        "--json",
        "--report-format",
        "markdown"
      ])),
      Ok(ControlCommand::TransportReport {
        session_id: "file-1".to_string(),
        out: None,
        report_format: Some("markdown".to_string()),
      })
    );
    let request = request_for_command(
      &ControlCommand::TransportReport {
        session_id: "file-1".to_string(),
        out: None,
        report_format: Some("markdown".to_string()),
      },
      &mut Cursor::new([]),
    )
    .unwrap();
    assert_eq!(
      request.params,
      serde_json::json!({ "sessionId": "file-1", "reportFormat": "markdown" })
    );

    for invalid in [
      args(&[
        "transport",
        "file",
        "report",
        "file-1",
        "--json",
        "--report-format",
      ]),
      args(&[
        "transport",
        "file",
        "report",
        "file-1",
        "--json",
        "--report-format",
        "pdf",
      ]),
      args(&[
        "transport",
        "file",
        "report",
        "file-1",
        "--json",
        "--report-format",
        "--out",
        "x.md",
      ]),
    ] {
      assert!(parse_control_args(&invalid).is_err(), "parsed {invalid:?}");
    }
  }

  #[test]
  fn writing_a_markdown_file_report_writes_the_text_verbatim() {
    let markdown_result = || {
      serde_json::json!({
        "revision": 4,
        "sessionId": "file-1",
        "markdown": "# PLVS Loudness Report\n"
      })
    };
    let command = |out: String| ControlCommand::TransportReport {
      session_id: "file-1".to_string(),
      out: Some(out),
      report_format: Some("markdown".to_string()),
    };

    let path = std::env::temp_dir().join(format!("plvs-file-report-{}.md", std::process::id()));
    let mut written = ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(markdown_result()),
      error: None,
    };
    assert_eq!(
      finish_export(
        &command(path.to_string_lossy().into_owned()),
        &mut written,
        0
      ),
      0
    );
    assert_eq!(
      fs::read_to_string(&path).unwrap(),
      "# PLVS Loudness Report\n"
    );
    let result = written.result.unwrap();
    assert_eq!(result["out"], path.to_string_lossy().as_ref());
    assert!(result.get("markdown").is_none());
    fs::remove_file(path).unwrap();

    // A write failure exits 1 and leaves the Markdown recoverable from stdout.
    let mut failed = ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(markdown_result()),
      error: None,
    };
    assert_eq!(
      finish_export(&command(unwritable_path()), &mut failed, 0),
      1
    );
    assert_eq!(
      failed.result.unwrap()["markdown"],
      "# PLVS Loudness Report\n"
    );
  }

  fn pack_report() -> ControlReport {
    ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(serde_json::json!({
        "revision": 4,
        "pack": { "app": "PLVS", "kind": "theme-pack", "items": [] }
      })),
      error: None,
    }
  }

  /// A directory is never writable as a file, on Windows or elsewhere.
  fn unwritable_path() -> String {
    std::env::temp_dir().to_str().unwrap().to_string()
  }

  #[test]
  fn a_failed_pack_write_leaves_the_pack_in_the_envelope() {
    let mut report = pack_report();

    let error = write_pack_file(&mut report, &unwritable_path()).unwrap_err();

    assert!(error.starts_with("Unable to write the pack to"), "{error}");
    let result = report.result.unwrap();
    // The point of the ordering: an exit-1 envelope still carries the export, so a script can
    // recover it from stdout instead of re-running the command.
    assert_eq!(result["pack"]["kind"], "theme-pack");
    assert!(result.get("out").is_none());
  }

  #[test]
  fn finishing_an_export_writes_out_and_reports_a_write_failure_as_exit_one() {
    let export = |out: Option<&str>| ControlCommand::LibraryExport {
      family: "theme".to_string(),
      ids: None,
      out: out.map(str::to_string),
    };

    let path = std::env::temp_dir().join(format!("plvs-finish-{}.json", std::process::id()));
    let mut written = pack_report();
    assert_eq!(
      finish_export(&export(Some(path.to_str().unwrap())), &mut written, 0),
      0
    );
    assert_eq!(written.result.unwrap()["out"], path.to_str().unwrap());
    fs::remove_file(path).unwrap();

    // 1, not 2: the app answered, so a script must not be told to retry the connection.
    let mut failed = pack_report();
    assert_eq!(
      finish_export(&export(Some(&unwritable_path())), &mut failed, 0),
      1
    );

    // Without --out, and for any other command, the report and the app's exit code pass through.
    let mut without_out = pack_report();
    assert_eq!(finish_export(&export(None), &mut without_out, 4), 4);
    assert_eq!(without_out.result.unwrap()["pack"]["kind"], "theme-pack");
    let mut other = pack_report();
    assert_eq!(
      finish_export(
        &ControlCommand::LibraryList {
          family: "theme".to_string(),
        },
        &mut other,
        0
      ),
      0
    );
    assert_eq!(other.result.unwrap()["pack"]["kind"], "theme-pack");
  }

  #[test]
  fn parses_visual_commands_builds_every_target_shape_and_keeps_out_local() {
    let describe = parse_control_args(&args(&["visual", "describe", "--json"])).unwrap();
    assert_eq!(describe, ControlCommand::VisualDescribe);
    let request = request_for_command(&describe, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "visual.describe");
    assert_eq!(request.params, serde_json::json!({}));

    for (cli_target, wire_target) in [
      ("main", "main"),
      ("workspace", "workspace"),
      ("dock-header", "dockHeader"),
      ("dock-editor", "dockEditor"),
      ("dock-import", "dockImport"),
      ("dock-update", "dockUpdate"),
      ("dock-settings", "dockSettings"),
      ("tray", "tray"),
      ("hardware-display", "hardwareDisplay"),
    ] {
      let command = parse_control_args(&args(&[
        "visual",
        "screenshot",
        "--target",
        cli_target,
        "--out",
        "capture.png",
        "--json",
      ]))
      .unwrap();
      let request = request_for_command(&command, &mut Cursor::new([])).unwrap();
      assert_eq!(request.method, "visual.screenshot");
      assert_eq!(
        request.params,
        serde_json::json!({ "target": { "kind": wire_target } })
      );
      assert!(request.params.get("out").is_none());
    }

    let panel = parse_control_args(&args(&[
      "visual",
      "screenshot",
      "--target",
      "panel",
      "--panel-id",
      "spectrum-2",
      "--expected-revision",
      "42",
      "--expected-ui-generation",
      "8",
      "--out",
      "panel.png",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&panel, &mut Cursor::new([])).unwrap();
    assert_eq!(
      request.params,
      serde_json::json!({
        "target": { "kind": "panel", "panelId": "spectrum-2" },
        "expectedRevision": 42,
        "expectedUiGeneration": 8
      })
    );
    assert!(request.params.get("out").is_none());
  }

  #[test]
  fn visual_parser_enforces_panel_output_json_and_closed_options() {
    let help = family_help_text("visual");
    assert!(help.contains("plvs-cli visual describe <--json|--format text>"));
    assert!(help.contains("plvs-cli visual screenshot <--target"));
    assert!(help_text().contains("dock-header|dock-editor"));

    for invalid in [
      args(&["visual", "describe"]),
      args(&["visual", "describe", "--json", "extra"]),
      args(&[
        "visual",
        "screenshot",
        "--target",
        "panel",
        "--out",
        "x.png",
        "--json",
      ]),
      args(&[
        "visual",
        "screenshot",
        "--target",
        "main",
        "--panel-id",
        "spectrum-2",
        "--out",
        "x.png",
        "--json",
      ]),
      args(&["visual", "screenshot", "--target", "main", "--json"]),
      args(&["visual", "screenshot", "--target", "main", "--out", "x.png"]),
      args(&[
        "visual",
        "screenshot",
        "--target",
        "desktop",
        "--out",
        "x.png",
        "--json",
      ]),
      args(&[
        "visual",
        "screenshot",
        "--target",
        "main",
        "--out",
        "x.png",
        "--bogus",
        "--json",
      ]),
      args(&[
        "visual",
        "screenshot",
        "--target",
        "main",
        "--expected-revision",
        "9007199254740992",
        "--out",
        "x.png",
        "--json",
      ]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
    assert_eq!(
      parse_control_args(&args(&["visual", "--help"])),
      Ok(ControlCommand::FamilyHelp("visual".to_string()))
    );
  }

  #[test]
  fn parses_visual_recording_lifecycle_and_builds_bounded_requests() {
    let recording_id = format!("rec-{}", "a".repeat(32));
    for target in ["main", "workspace"] {
      let command = parse_control_args(&args(&[
        "visual",
        "recording",
        "start",
        "--target",
        target,
        "--audio",
        "measured-source",
        "--cursor",
        "visible",
        "--fps",
        "60",
        "--max-duration-seconds",
        "90",
        "--expected-revision",
        "42",
        "--json",
      ]))
      .unwrap();
      let request = request_for_command(&command, &mut Cursor::new([])).unwrap();
      assert_eq!(request.method, "visual.recording.start");
      assert_eq!(
        request.params,
        serde_json::json!({
          "target": { "kind": target },
          "audio": "measuredSource",
          "cursor": "visible",
          "indicator": "visible",
          "fps": 60,
          "maxDurationSeconds": 90,
          "expectedRevision": 42
        })
      );
      assert!(request.params.get("out").is_none());
    }

    let silent = parse_control_args(&args(&[
      "visual",
      "recording",
      "start",
      "--target",
      "main",
      "--audio",
      "none",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      request_for_command(&silent, &mut Cursor::new([]))
        .unwrap()
        .params["audio"],
      "none"
    );
    assert_eq!(
      request_for_command(&silent, &mut Cursor::new([]))
        .unwrap()
        .params["cursor"],
      "none"
    );

    let inspect = parse_control_args(&args(&[
      "visual",
      "recording",
      "inspect",
      &recording_id,
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      request_for_command(&inspect, &mut Cursor::new([]))
        .unwrap()
        .method,
      "visual.recording.inspect"
    );
    let wait = parse_control_args(&args(&[
      "visual",
      "recording",
      "wait",
      &recording_id,
      "--timeout-ms",
      "45000",
      "--out",
      "capture.mp4",
      "--json",
    ]))
    .unwrap();
    let request = request_for_command(&wait, &mut Cursor::new([])).unwrap();
    assert_eq!(request.method, "visual.recording.wait");
    assert_eq!(
      request.params,
      serde_json::json!({ "recordingId": recording_id, "timeoutMs": 45000 })
    );
    let stop = parse_control_args(&args(&[
      "visual",
      "recording",
      "stop",
      &recording_id,
      "--out",
      "capture.mp4",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      request_for_command(&stop, &mut Cursor::new([]))
        .unwrap()
        .method,
      "visual.recording.stop"
    );
  }

  #[test]
  fn recording_indicator_is_per_start_and_validated() {
    for indicator in ["visible", "hidden"] {
      let command = parse_control_args(&args(&[
        "visual",
        "recording",
        "start",
        "--target",
        "main",
        "--indicator",
        indicator,
        "--json",
      ]))
      .unwrap();
      assert_eq!(
        request_for_command(&command, &mut Cursor::new([]))
          .unwrap()
          .params["indicator"],
        indicator
      );
    }
    let command = parse_control_args(&args(&[
      "visual",
      "recording",
      "start",
      "--target",
      "main",
      "--json",
    ]))
    .unwrap();
    assert_eq!(
      request_for_command(&command, &mut Cursor::new([]))
        .unwrap()
        .params["indicator"],
      "visible"
    );
    for invalid in [
      args(&[
        "visual",
        "recording",
        "start",
        "--target",
        "main",
        "--indicator",
        "auto",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "start",
        "--target",
        "main",
        "--indicator",
        "hidden",
        "--indicator",
        "visible",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "start",
        "--target",
        "main",
        "--indicator",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "inspect",
        "rec-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "--indicator",
        "hidden",
        "--json",
      ]),
    ] {
      assert!(parse_control_args(&invalid).is_err());
    }
  }

  #[test]
  fn visual_recording_parser_rejects_malformed_ids_and_misplaced_options() {
    let recording_id = format!("rec-{}", "b".repeat(32));
    let help = family_help_text("visual");
    for line in [
      "visual recording start",
      "visual recording inspect",
      "visual recording wait",
      "visual recording stop",
    ] {
      assert!(help.contains(line));
    }
    for invalid in [
      args(&["visual", "recording", "inspect", "rec-short", "--json"]),
      args(&[
        "visual",
        "recording",
        "start",
        "--target",
        "panel",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "start",
        "--target",
        "main",
        "--audio",
        "microphone",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "start",
        "--target",
        "main",
        "--cursor",
        "crosshair",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "start",
        "--target",
        "main",
        "--fps",
        "24",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "start",
        "--target",
        "main",
        "--out",
        "x.mp4",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "inspect",
        &recording_id,
        "--out",
        "x.mp4",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "stop",
        &recording_id,
        "--timeout-ms",
        "100",
        "--json",
      ]),
      args(&[
        "visual",
        "recording",
        "wait",
        &recording_id,
        "--timeout-ms",
        "99",
        "--json",
      ]),
      args(&["visual", "recording", "wait", &recording_id]),
    ] {
      assert!(
        parse_control_args(&invalid).is_err(),
        "accepted {invalid:?}"
      );
    }
  }

  fn screenshot_report(staged_path: &Path, contents: &[u8]) -> ControlReport {
    let sha256 = Sha256::digest(contents)
      .iter()
      .map(|byte| format!("{byte:02x}"))
      .collect::<String>();
    ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(serde_json::json!({
        "revision": 9,
        "artifact": {
          "artifactId": "art-test",
          "kind": "screenshot",
          "mediaType": "image/png",
          "stagedPath": staged_path,
          "width": 2,
          "height": 1,
          "bytes": contents.len(),
          "sha256": sha256,
          "createdAt": "2026-09-07T12:00:00Z"
        }
      })),
      error: None,
    }
  }

  fn visual_screenshot_command(out: &Path) -> ControlCommand {
    ControlCommand::VisualScreenshot {
      target: "main".to_string(),
      panel_id: None,
      target_id: None,
      expected_revision: None,
      expected_ui_generation: None,
      out: out.to_string_lossy().into_owned(),
    }
  }

  fn recording_report(staged_path: &Path, contents: &[u8]) -> ControlReport {
    let sha256 = Sha256::digest(contents)
      .iter()
      .map(|byte| format!("{byte:02x}"))
      .collect::<String>();
    ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(serde_json::json!({
        "outcome": "terminal",
        "recording": {
          "recordingId": format!("rec-{}", "c".repeat(32)),
          "state": "completed",
          "artifact": {
            "artifactId": "art-recording",
            "kind": "recording",
            "mediaType": "video/mp4",
            "stagedPath": staged_path,
            "bytes": contents.len(),
            "sha256": sha256
          }
        }
      })),
      error: None,
    }
  }

  #[cfg(unix)]
  #[test]
  fn document_and_visual_exports_preserve_destination_symlinks() {
    let directory = tempfile::tempdir().unwrap();
    let target = directory.path().join("target");
    let output = directory.path().join("output");
    let staged = directory.path().join("staged.mp4");
    fs::write(&target, b"old").unwrap();
    std::os::unix::fs::symlink(&target, &output).unwrap();

    let mut report = ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(serde_json::json!({"csv": "new csv"})),
      error: None,
    };
    write_export_file(&mut report, output.to_str().unwrap(), "csv", "CSV", true).unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"new csv");
    assert!(fs::symlink_metadata(&output).unwrap().is_symlink());

    fs::write(&staged, b"new video").unwrap();
    let mut report = recording_report(&staged, b"new video");
    copy_visual_artifact(&mut report, output.to_str().unwrap(), true).unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"new video");
    assert!(fs::symlink_metadata(&output).unwrap().is_symlink());
  }

  #[cfg(any(target_os = "linux", target_os = "macos"))]
  #[test]
  fn partial_output_write_preserves_existing_files() {
    use std::os::unix::process::CommandExt;
    use std::process::Command;

    const PROBE_DIR: &str = "PLVS_TEST_PARTIAL_CLI_WRITE_DIR";
    let contents = [b'n'; 8192];
    let original = [b'o'; 4096];
    if let Some(directory) = std::env::var_os(PROBE_DIR) {
      let directory = Path::new(&directory);
      let export = directory.join("export.csv");
      let staged = directory.join("staged.mp4");
      let recording = directory.join("output.mp4");
      let mut report = ControlReport {
        schema_version: CLI_SCHEMA_VERSION,
        ok: true,
        result: Some(serde_json::json!({"csv": "n".repeat(contents.len())})),
        error: None,
      };
      assert!(
        write_export_file(&mut report, export.to_str().unwrap(), "csv", "CSV", true).is_err()
      );
      assert!(report.result.unwrap().get("csv").is_some());
      assert_eq!(fs::read(export).unwrap(), original);
      let mut report = recording_report(&staged, &contents);
      assert!(copy_visual_artifact(&mut report, recording.to_str().unwrap(), true).is_err());
      assert_eq!(fs::read(recording).unwrap(), original);
      assert!(report
        .result
        .unwrap()
        .pointer("/recording/artifact/stagedPath")
        .is_some());
      return;
    }

    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("export.csv"), original).unwrap();
    fs::write(directory.path().join("output.mp4"), original).unwrap();
    fs::write(directory.path().join("staged.mp4"), contents).unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap());
    child
      .args([
        "--exact",
        "cli_control::tests::partial_output_write_preserves_existing_files",
      ])
      .env(PROBE_DIR, directory.path());
    // Confine the kernel's short-write fault to the test child.
    unsafe {
      child.pre_exec(|| {
        libc::signal(libc::SIGXFSZ, libc::SIG_IGN);
        let limit = libc::rlimit {
          rlim_cur: 1024,
          rlim_max: 1024,
        };
        if libc::setrlimit(libc::RLIMIT_FSIZE, &limit) == -1 {
          return Err(io::Error::last_os_error());
        }
        Ok(())
      });
    }
    let output = child.output().unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
      output.status.success() && stdout.contains("1 passed"),
      "{stdout}\n{}",
      String::from_utf8_lossy(&output.stderr)
    );
  }

  #[test]
  fn visual_output_verifies_and_overwrites_before_replacing_staged_path() {
    let nonce = REQUEST_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let staged = std::env::temp_dir().join(format!("plvs-staged-{nonce}.png"));
    let out = std::env::temp_dir().join(format!("plvs-out-{nonce}.png"));
    let contents = b"not-a-real-png-but-verified-test-bytes";
    fs::write(&staged, contents).unwrap();
    fs::write(&out, b"old contents").unwrap();
    let mut report = screenshot_report(&staged, contents);

    assert_eq!(
      finish_visual_output(&visual_screenshot_command(&out), &mut report, 0),
      0
    );
    assert_eq!(fs::read(&out).unwrap(), contents);
    let artifact = &report.result.unwrap()["artifact"];
    assert_eq!(artifact["out"], out.to_string_lossy().as_ref());
    assert!(artifact.get("stagedPath").is_none());
    assert_eq!(artifact["bytes"], contents.len());
    assert_eq!(artifact["kind"], "screenshot");
    fs::remove_file(staged).unwrap();
    fs::remove_file(out).unwrap();
  }

  #[test]
  fn visual_output_failures_exit_one_and_preserve_recoverable_metadata() {
    let nonce = REQUEST_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let staged = std::env::temp_dir().join(format!("plvs-staged-failure-{nonce}.png"));
    let missing = std::env::temp_dir().join(format!("plvs-missing-{nonce}.png"));
    let out = std::env::temp_dir().join(format!("plvs-unused-{nonce}.png"));
    let contents = b"screenshot";

    let mut missing_report = screenshot_report(&missing, contents);
    assert_eq!(
      finish_visual_output(&visual_screenshot_command(&out), &mut missing_report, 0),
      1
    );
    assert_eq!(
      missing_report.result.as_ref().unwrap()["artifact"]["stagedPath"],
      missing.to_string_lossy().as_ref()
    );

    fs::write(&staged, contents).unwrap();
    let mut hash_mismatch = screenshot_report(&staged, contents);
    hash_mismatch.result.as_mut().unwrap()["artifact"]["sha256"] = Value::String("0".repeat(64));
    assert_eq!(
      finish_visual_output(&visual_screenshot_command(&out), &mut hash_mismatch, 0),
      1
    );
    assert!(hash_mismatch.result.as_ref().unwrap()["artifact"]
      .get("stagedPath")
      .is_some());
    assert!(!out.exists());

    let mut write_failure = screenshot_report(&staged, contents);
    assert_eq!(
      finish_visual_output(
        &visual_screenshot_command(Path::new(&unwritable_path())),
        &mut write_failure,
        0
      ),
      1
    );
    assert!(write_failure.result.as_ref().unwrap()["artifact"]
      .get("stagedPath")
      .is_some());
    assert!(write_failure.result.as_ref().unwrap()["artifact"]
      .get("out")
      .is_none());

    for (field, value) in [("kind", "recording"), ("mediaType", "video/mp4")] {
      let mut wrong_type = screenshot_report(&staged, contents);
      wrong_type.result.as_mut().unwrap()["artifact"][field] = Value::String(value.to_string());
      assert_eq!(
        finish_visual_output(&visual_screenshot_command(&out), &mut wrong_type, 0),
        1
      );
      assert!(wrong_type.result.as_ref().unwrap()["artifact"]
        .get("stagedPath")
        .is_some());
    }
    fs::remove_file(staged).unwrap();
  }

  #[test]
  fn terminal_recording_output_is_verified_and_timeout_writes_nothing() {
    let nonce = REQUEST_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let staged = std::env::temp_dir().join(format!("plvs-staged-recording-{nonce}.mp4"));
    let out = std::env::temp_dir().join(format!("plvs-out-recording-{nonce}.mp4"));
    let contents = b"verified-mp4-test-bytes";
    fs::write(&staged, contents).unwrap();
    let recording_id = format!("rec-{}", "c".repeat(32));
    let command = ControlCommand::VisualRecordingWait {
      recording_id: recording_id.clone(),
      timeout_ms: 30_000,
      out: Some(out.to_string_lossy().into_owned()),
    };
    let mut report = recording_report(&staged, contents);
    fs::write(&out, b"previous recording").unwrap();
    let mut damaged = recording_report(&staged, contents);
    damaged.result.as_mut().unwrap()["recording"]["artifact"]["sha256"] =
      Value::String("0".repeat(64));
    assert_eq!(finish_visual_output(&command, &mut damaged, 0), 1);
    assert_eq!(fs::read(&out).unwrap(), b"previous recording");
    assert_eq!(finish_visual_output(&command, &mut report, 0), 0);
    assert_eq!(fs::read(&out).unwrap(), contents);
    let artifact = &report.result.unwrap()["recording"]["artifact"];
    assert_eq!(artifact["out"], out.to_string_lossy().as_ref());
    assert!(artifact.get("stagedPath").is_none());

    let mut timeout = ControlReport {
      schema_version: CLI_SCHEMA_VERSION,
      ok: true,
      result: Some(serde_json::json!({
        "outcome": "timeout",
        "recording": { "recordingId": recording_id, "state": "recording" }
      })),
      error: None,
    };
    let absent = std::env::temp_dir().join(format!("plvs-timeout-recording-{nonce}.mp4"));
    let timeout_command = ControlCommand::VisualRecordingWait {
      recording_id: format!("rec-{}", "c".repeat(32)),
      timeout_ms: 100,
      out: Some(absent.to_string_lossy().into_owned()),
    };
    assert_eq!(finish_visual_output(&timeout_command, &mut timeout, 0), 0);
    assert!(!absent.exists());
    fs::remove_file(staged).unwrap();
    fs::remove_file(out).unwrap();
  }

  #[test]
  fn protocol_mismatch_is_publicly_distinct_from_malformed_discovery() {
    let mismatch = discovery_failure(
      &DiscoveryError::new(DiscoveryErrorKind::ProtocolMismatch, "wrong protocol"),
      true,
    );
    assert_eq!(mismatch.error.code, "protocolMismatch");
    assert_eq!(mismatch.exit_code, 2);

    let malformed = discovery_failure(
      &DiscoveryError::new(DiscoveryErrorKind::Malformed, "wrong descriptor schema"),
      true,
    );
    assert_eq!(malformed.error.code, "discoveryFailed");
    assert_eq!(malformed.exit_code, 2);
  }
}
