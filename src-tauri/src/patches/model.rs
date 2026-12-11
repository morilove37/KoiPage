//! Domain models and IPC DTOs for the patch finder & installer.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PatchCategory {
    Translation,
    R18,
    Official,
    Fix,
    Other,
}

impl PatchCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Translation => "translation",
            Self::R18 => "r18",
            Self::Official => "official",
            Self::Fix => "fix",
            Self::Other => "other",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "translation" | "chs" | "cht" | "zh" | "han" | "汉化" => Self::Translation,
            "r18" | "18+" | "uncensor" | "反和谐" | "成人" => Self::R18,
            "official" | "update" | "官方" => Self::Official,
            "fix" | "compat" | "修复" | "兼容" => Self::Fix,
            _ => Self::Other,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PatchInstallMode {
    Overlay,
    Installer,
    Delta,
}

impl PatchInstallMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Overlay => "overlay",
            Self::Installer => "installer",
            Self::Delta => "delta",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "installer" => Self::Installer,
            "delta" => Self::Delta,
            _ => Self::Overlay,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PatchStatus {
    Enabled,
    Disabled,
}

impl PatchStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Enabled => "enabled",
            Self::Disabled => "disabled",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "disabled" => Self::Disabled,
            _ => Self::Enabled,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPatch {
    pub id: String,
    pub game_id: i64,
    pub name: String,
    pub category: PatchCategory,
    pub version: Option<String>,
    pub source: String,
    pub source_url: Option<String>,
    pub install_mode: PatchInstallMode,
    pub status: PatchStatus,
    pub keep_toggle_copy: bool,
    pub backup_bytes: i64,
    pub snapshot_bytes: i64,
    pub added_count: i64,
    pub overwritten_count: i64,
    pub notes: Option<String>,
    pub installed_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchFileRecord {
    pub id: i64,
    pub patch_id: String,
    pub rel_path: String,
    pub action: String,
    pub orig_sha256: Option<String>,
    pub orig_size: Option<i64>,
    pub patch_sha256: String,
    pub patch_size: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchInspectRequest {
    pub game_id: i64,
    pub paths: Vec<String>,
    pub password: Option<String>,
    /// Reuse an existing staging directory when toggling `subroot` or `stripRoot`.
    pub staging_id: Option<String>,
    pub subroot: Option<String>,
    pub strip_root: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InspectStatus {
    Ok,
    PasswordRequired,
    WrongPassword,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadmePreview {
    pub rel_path: String,
    pub encoding: String,
    pub content: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedPatchFile {
    pub rel_path: String,
    pub action: String,
    pub size: u64,
    pub conflict_patch_id: Option<String>,
    pub conflict_patch_name: Option<String>,
    pub is_launcher: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeltaCandidate {
    pub patch_rel_path: String,
    pub format: String,
    pub size: u64,
    pub suggested_target_rel_path: Option<String>,
    pub target_exists: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchInspectResult {
    pub status: InspectStatus,
    pub staging_id: String,
    pub message: Option<String>,
    pub detected_mode: PatchInstallMode,
    pub suggested_name: String,
    pub suggested_category: PatchCategory,
    pub subroots: Vec<String>,
    pub selected_subroot: Option<String>,
    pub strip_root_suggested: bool,
    pub strip_root_applied: bool,
    pub readmes: Vec<ReadmePreview>,
    pub planned_files: Vec<PlannedPatchFile>,
    pub conflicts: Vec<String>,
    pub detected_launchers: Vec<String>,
    pub delta_candidates: Vec<DeltaCandidate>,
    pub installer_exe: Option<String>,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeltaMappingInput {
    pub patch_rel_path: String,
    pub target_rel_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchApplyRequest {
    pub game_id: i64,
    pub staging_id: String,
    pub name: String,
    pub category: PatchCategory,
    pub version: Option<String>,
    pub source: Option<String>,
    pub source_url: Option<String>,
    pub notes: Option<String>,
    pub mode: PatchInstallMode,
    pub subroot: Option<String>,
    pub strip_root: bool,
    /// Relative paths (in target game dir) selected for overlay mode.
    pub selected_rel_paths: Vec<String>,
    /// Target mappings for delta mode.
    pub delta_mappings: Vec<DeltaMappingInput>,
    #[serde(default)]
    pub keep_toggle_copy: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchApplyResult {
    pub patch: InstalledPatch,
    pub new_launchers: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchInstallerRunRequest {
    pub game_id: i64,
    pub staging_id: Option<String>,
    pub installer_path: String,
    pub name: String,
    pub category: PatchCategory,
    pub version: Option<String>,
    pub source: Option<String>,
    pub source_url: Option<String>,
    pub notes: Option<String>,
    #[serde(default)]
    pub use_locale_emulator: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchInstallerRunResult {
    pub exit_code: Option<i32>,
    pub patch: Option<InstalledPatch>,
    pub added_count: usize,
    pub modified_count: usize,
    pub new_launchers: Vec<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UninstallStrategy {
    AbortOnConflict,
    SkipConflicts,
    Force,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchUninstallRequest {
    pub patch_id: String,
    pub strategy: Option<UninstallStrategy>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchConflictDetail {
    pub rel_path: String,
    pub reason: String,
    pub owner_patch_id: Option<String>,
    pub owner_patch_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchUninstallResult {
    pub removed: bool,
    pub conflicts: Vec<PatchConflictDetail>,
    pub restored_files: usize,
    pub deleted_files: usize,
    pub skipped_files: usize,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchToggleResult {
    pub patch: InstalledPatch,
    pub conflicts: Vec<PatchConflictDetail>,
    pub changed_files: usize,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchCandidate {
    pub id: String,
    pub provider: String,
    pub provider_label: String,
    pub title: String,
    pub category: PatchCategory,
    pub languages: Vec<String>,
    pub version: Option<String>,
    pub released: Option<String>,
    pub producer: Option<String>,
    pub official: bool,
    pub machine_translation: bool,
    pub notes: Option<String>,
    pub url: Option<String>,
    pub direct_download_url: Option<String>,
    pub expected_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickSearchLink {
    pub id: String,
    pub label: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSearchStatus {
    pub provider: String,
    pub label: String,
    pub ok: bool,
    pub count: usize,
    pub error: Option<String>,
    #[serde(default)]
    pub needs_verification: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchSearchResult {
    pub candidates: Vec<PatchCandidate>,
    pub providers: Vec<ProviderSearchStatus>,
    pub quick_links: Vec<QuickSearchLink>,
    pub from_cache: bool,
    pub fetched_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPatchSource {
    pub id: String,
    pub name: String,
    pub url: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchSettings {
    pub xdelta3_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchDownloadProgress {
    pub download_id: String,
    pub downloaded: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchDownloadResult {
    pub download_id: String,
    pub file_path: String,
    pub file_name: String,
    pub bytes: u64,
    pub sha256: String,
}
