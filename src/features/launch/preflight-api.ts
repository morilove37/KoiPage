import { ready } from '@/lib/db';
import { invoke } from '@/lib/logging';

export type PreflightLevel = 'error' | 'warn' | 'info';

export interface PreflightItem {
  id: string;
  level: PreflightLevel;
  title: string;
  detail: string;
  fix: string;
}

export interface PreflightReport {
  gameId: number;
  title: string;
  exePath: string | null;
  workdir: string | null;
  presetName: string | null;
  errors: number;
  warnings: number;
  ready: boolean;
  items: PreflightItem[];
}

export const launchPreflight = (gameId: number) =>
  ready.then(() => invoke<PreflightReport>('launch_preflight', { gameId }));
