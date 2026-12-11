import { listen } from '@tauri-apps/api/event';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { ready } from '@/lib/db';
import { invoke } from '@/lib/logging';
import type {
  CustomPatchSource,
  InstalledPatch,
  PatchApplyRequest,
  PatchApplyResult,
  PatchDownloadProgress,
  PatchDownloadResult,
  PatchFileRecord,
  PatchInspectRequest,
  PatchInspectResult,
  PatchInstallerRunRequest,
  PatchInstallerRunResult,
  PatchSearchResult,
  PatchSettings,
  PatchToggleResult,
  PatchUninstallRequest,
  PatchUninstallResult,
} from './types';

export const patchList = (gameId: number) =>
  ready.then(() => invoke<InstalledPatch[]>('patch_list', { gameId }));

export const patchFilesList = (patchId: string) =>
  ready.then(() => invoke<PatchFileRecord[]>('patch_files_list', { patchId }));

export const patchInspect = (request: PatchInspectRequest) =>
  ready.then(() => invoke<PatchInspectResult>('patch_inspect', { request }));

export const patchStagingDiscard = (stagingId: string) =>
  ready.then(() => invoke<void>('patch_staging_discard', { stagingId }));

export const patchApply = (request: PatchApplyRequest) =>
  ready.then(() => invoke<PatchApplyResult>('patch_apply', { request }));

export const patchRunInstaller = (request: PatchInstallerRunRequest) =>
  ready.then(() => invoke<PatchInstallerRunResult>('patch_run_installer', { request }));

export const patchToggle = (patchId: string, enable: boolean) =>
  ready.then(() => invoke<PatchToggleResult>('patch_toggle', { patchId, enable }));

export const patchUninstall = (request: PatchUninstallRequest) =>
  ready.then(() => invoke<PatchUninstallResult>('patch_uninstall', { request }));

export const patchSearch = (
  gameId: number,
  forceRefresh: boolean,
  keyword?: string | null,
) =>
  ready.then(() =>
    invoke<PatchSearchResult>('patch_search', {
      gameId,
      forceRefresh,
      keyword: keyword ?? null,
    }),
  );

export const patchDownload = (
  downloadId: string,
  url: string,
  expectedSha256: string | null,
  filename: string | null,
) =>
  ready.then(() =>
    invoke<PatchDownloadResult>('patch_download', {
      downloadId,
      url,
      expectedSha256,
      filename,
    }),
  );

export const patchDownloadCancel = (downloadId: string) =>
  ready.then(() => invoke<boolean>('patch_download_cancel', { downloadId }));

export const patchCustomSourcesGet = () =>
  ready.then(() => invoke<CustomPatchSource[]>('patch_custom_sources_get'));

export const patchCustomSourcesSave = (sources: CustomPatchSource[]) =>
  ready.then(() => invoke<void>('patch_custom_sources_save', { sources }));

export const patchSettingsGet = () =>
  ready.then(() => invoke<PatchSettings>('patch_settings_get'));

export const patchSettingsSave = (xdelta3Path: string | null) =>
  ready.then(() => invoke<PatchSettings>('patch_settings_save', { xdelta3Path }));

export function onPatchDownloadProgress(
  handler: (payload: PatchDownloadProgress) => void,
): Promise<UnlistenFn> {
  return listen<PatchDownloadProgress>('patch-download-progress', (event) => {
    handler(event.payload);
  });
}
