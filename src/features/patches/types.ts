export type PatchCategory = 'translation' | 'r18' | 'official' | 'fix' | 'other';
export type PatchInstallMode = 'overlay' | 'installer' | 'delta';
export type PatchStatus = 'enabled' | 'disabled';
export type InspectStatus = 'ok' | 'passwordRequired' | 'wrongPassword' | 'failed';
export type UninstallStrategy = 'abortOnConflict' | 'skipConflicts' | 'force';

export interface InstalledPatch {
  id: string;
  gameId: number;
  name: string;
  category: PatchCategory;
  version: string | null;
  source: string;
  sourceUrl: string | null;
  installMode: PatchInstallMode;
  status: PatchStatus;
  keepToggleCopy: boolean;
  backupBytes: number;
  snapshotBytes: number;
  addedCount: number;
  overwrittenCount: number;
  notes: string | null;
  installedAt: string;
  updatedAt: string;
}

export interface PatchFileRecord {
  id: number;
  patchId: string;
  relPath: string;
  action: string;
  origSha256: string | null;
  origSize: number | null;
  patchSha256: string;
  patchSize: number;
}

export interface PatchInspectRequest {
  gameId: number;
  paths: string[];
  password?: string | null;
  stagingId?: string | null;
  subroot?: string | null;
  stripRoot?: boolean | null;
}

export interface ReadmePreview {
  relPath: string;
  encoding: string;
  content: string;
  truncated: boolean;
}

export interface PlannedPatchFile {
  relPath: string;
  action: 'added' | 'overwritten';
  size: number;
  conflictPatchId: string | null;
  conflictPatchName: string | null;
  isLauncher: boolean;
}

export interface DeltaCandidate {
  patchRelPath: string;
  format: string;
  size: number;
  suggestedTargetRelPath: string | null;
  targetExists: boolean;
}

export interface PatchInspectResult {
  status: InspectStatus;
  stagingId: string;
  message: string | null;
  detectedMode: PatchInstallMode;
  suggestedName: string;
  suggestedCategory: PatchCategory;
  subroots: string[];
  selectedSubroot: string | null;
  stripRootSuggested: boolean;
  stripRootApplied: boolean;
  readmes: ReadmePreview[];
  plannedFiles: PlannedPatchFile[];
  conflicts: string[];
  detectedLaunchers: string[];
  deltaCandidates: DeltaCandidate[];
  installerExe: string | null;
  totalBytes: number;
}

export interface DeltaMappingInput {
  patchRelPath: string;
  targetRelPath: string;
}

export interface PatchApplyRequest {
  gameId: number;
  stagingId: string;
  name: string;
  category: PatchCategory;
  version?: string | null;
  source?: string | null;
  sourceUrl?: string | null;
  notes?: string | null;
  mode: PatchInstallMode;
  subroot?: string | null;
  stripRoot: boolean;
  selectedRelPaths: string[];
  deltaMappings: DeltaMappingInput[];
  keepToggleCopy: boolean;
}

export interface PatchApplyResult {
  patch: InstalledPatch;
  newLaunchers: string[];
}

export interface PatchInstallerRunRequest {
  gameId: number;
  stagingId?: string | null;
  installerPath: string;
  name: string;
  category: PatchCategory;
  version?: string | null;
  source?: string | null;
  sourceUrl?: string | null;
  notes?: string | null;
  useLocaleEmulator: boolean;
}

export interface PatchInstallerRunResult {
  exitCode: number | null;
  patch: InstalledPatch | null;
  addedCount: number;
  modifiedCount: number;
  newLaunchers: string[];
  message: string | null;
}

export interface PatchConflictDetail {
  relPath: string;
  reason: string;
  ownerPatchId: string | null;
  ownerPatchName: string | null;
}

export interface PatchUninstallRequest {
  patchId: string;
  strategy?: UninstallStrategy;
}

export interface PatchUninstallResult {
  removed: boolean;
  conflicts: PatchConflictDetail[];
  restoredFiles: number;
  deletedFiles: number;
  skippedFiles: number;
  message: string | null;
}

export interface PatchToggleResult {
  patch: InstalledPatch;
  conflicts: PatchConflictDetail[];
  changedFiles: number;
  message: string | null;
}

export interface PatchCandidate {
  id: string;
  provider: string;
  providerLabel: string;
  title: string;
  category: PatchCategory;
  languages: string[];
  version: string | null;
  released: string | null;
  producer: string | null;
  official: boolean;
  machineTranslation: boolean;
  notes: string | null;
  url: string | null;
  directDownloadUrl: string | null;
  expectedSha256: string | null;
}

export interface QuickSearchLink {
  id: string;
  label: string;
  url: string;
}

export interface ProviderSearchStatus {
  provider: string;
  label: string;
  ok: boolean;
  count: number;
  error: string | null;
  needsVerification: boolean;
}

export interface PatchSearchResult {
  candidates: PatchCandidate[];
  providers: ProviderSearchStatus[];
  quickLinks: QuickSearchLink[];
  fromCache: boolean;
  fetchedAt: string;
}

export interface CustomPatchSource {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
}

export interface PatchSettings {
  xdelta3Path: string | null;
}

export interface PatchDownloadProgress {
  downloadId: string;
  downloaded: number;
  total: number;
}

export interface PatchDownloadResult {
  downloadId: string;
  filePath: string;
  fileName: string;
  bytes: number;
  sha256: string;
}
