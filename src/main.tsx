import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './components/Toast';
import { loadCoverPreferences, seedCoverPreferences } from './features/covers/store';
import { seedInstallationState } from './features/installation/store';
import { ensureLibraryData, seedLibraryFolders } from './features/library/data-store';
import { initGlassAppearance } from './features/settings/GlassAppearanceSettings';
import { initBackdrop } from './lib/backdrop';
import { migrateCovers, scanRootsList, seedLaunchSettings, settingsGetAll, syncAssetScope } from './lib/db';
import { listenForLibraryHistoryTransitions } from './lib/game-detail-transition';
import { initLogging } from './lib/logging';
import { toSettingsSnapshot } from './lib/settings-snapshot';
import type { SettingsSnapshot } from './lib/settings-snapshot';
import { runStartup, warmPages } from './lib/startup';
import { startStartupTheater } from './lib/startup-theater';
import { startupPreferencesFromSnapshot } from './lib/startup-preferences';
import { markAppearanceApplied } from './lib/startup-appearance';
import { initTheme } from './lib/theme';
import { home, library, pageForPath } from './routes/pages';
import { loadLocale } from './lib/i18n';
import type { Setting } from './types/game';
import './index.css';

const OverlayPage = lazy(() => import('./features/detail/OverlayPage'));
const isOverlayRoute = location.pathname.startsWith('/overlay/');

const disposeLogging = initLogging();
const disposeLibraryHistory = listenForLibraryHistoryTransitions();
if (import.meta.hot) {
  import.meta.hot.dispose(disposeLogging);
  import.meta.hot.dispose(disposeLibraryHistory);
}

const root = document.getElementById('root') as HTMLElement;
const splash = document.getElementById('startup-splash');
const initialPage = pageForPath(location.pathname) ?? home;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const fadeMs = reducedMotion ? 0 : 320;
const theater = isOverlayRoute
  ? {
      finished: Promise.resolve(),
      finishNow: () => {},
      markAppReady: () => {},
      isComplete: () => true,
      destroy: () => {},
    }
  : startStartupTheater(splash, { reducedMotion });
const opening = theater.finished;

function idleTurn(): Promise<void> {
  return new Promise(resolve => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => resolve(), { timeout: 600 });
    } else {
      window.setTimeout(resolve, 45);
    }
  });
}

async function prepareAppearance(settings: Promise<{ rows: Setting[]; snapshot: SettingsSnapshot }>) {
  try {
    const { rows, snapshot } = await settings;
    seedLaunchSettings(snapshot);
    seedLibraryFolders(snapshot);
    seedInstallationState(rows);
    await Promise.all([initTheme(snapshot), initBackdrop(snapshot), initGlassAppearance(snapshot)]);
    markAppearanceApplied();
  } catch (error) {
    console.warn('[theme] could not apply the stored theme:', error);
  }
}

async function prepare() {
  const settings = settingsGetAll().then(rows => {
    const snapshot = toSettingsSnapshot(rows);
    seedCoverPreferences(snapshot);
    // F1：设置项「跳过开场动画 / 极速启动」——挂载前就让剧场直接完成，
    // reveal() 看到 isComplete() 后立即移除 splash，不再等待翻页动画。
    if (isOverlayRoute || startupPreferencesFromSnapshot(snapshot).skipTheater) theater.finishNow();
    return { rows, snapshot };
  });
  if (isOverlayRoute) {
    theater.finishNow();
    await Promise.allSettled([prepareAppearance(settings), loadLocale().catch(() => {})]);
    return;
  }
  // The cover store owns the asset grants and defers image requests until they finish.
  const covers = settings.then(loadCoverPreferences, loadCoverPreferences)
    .catch(cause => console.warn('[cover-preferences] startup preload failed:', cause));
  const library = ensureLibraryData();
  const initial = [prepareAppearance(settings), initialPage.preload()];
  // Home can show its header, actions, and cover placeholder while the local reads finish.
  await Promise.allSettled(initialPage === home ? initial : [...initial, library, covers]);
}

function mount(): Promise<void> {
  return new Promise(resolve => {
    if (isOverlayRoute) {
      ReactDOM.createRoot(root).render(
        <React.StrictMode>
          <ToastProvider>
            <BrowserRouter>
              <Suspense fallback={null}>
                <Routes>
                  <Route path="/overlay/:id" element={<OverlayPage />} />
                </Routes>
              </Suspense>
            </BrowserRouter>
          </ToastProvider>
        </React.StrictMode>,
      );
      resolve();
      return;
    }
    ReactDOM.createRoot(root).render(
      <React.StrictMode>
        <ToastProvider>
          <BrowserRouter>
            <App onPageReady={() => {
              theater.markAppReady();
              resolve();
            }} />
          </BrowserRouter>
        </ToastProvider>
      </React.StrictMode>,
    );
  });
}

function reveal() {
  root.inert = false;
  if (splash) {
    if (theater.isComplete() || !fadeMs) {
      theater.destroy();
      splash.remove();
    } else {
      theater.destroy();
      splash.setAttribute('aria-hidden', 'true');
      splash.dataset.leaving = '';
      const remove = () => splash.remove();
      splash.addEventListener('transitionend', event => {
        if (event.target === splash && event.propertyName === 'opacity') remove();
      });
      window.setTimeout(remove, fadeMs + 80);
    }
  }

  if (isOverlayRoute) return;
  window.setTimeout(() => {
    // F2：只预热最高频的游戏库路由，其余页面在首次访问时按需加载。
    void warmPages([library].filter(page => page !== initialPage).map(page => page.preload), idleTurn);
    void idleTurn().then(scanRootsList).catch(() => {});
    // G4：封面迁移报告 skipped（没有需要迁移的内容/已迁移）时不再触发资源范围同步。
    void idleTurn()
      .then(migrateCovers)
      .then(report => {
        if (report?.skipped === true) return;
        return syncAssetScope();
      })
      .catch(error => console.warn('[covers] could not preserve existing covers:', error));
  }, fadeMs);
}

const elapsed = performance.now();
void runStartup({
  prepare,
  mount,
  reveal,
  opening,
  maximumMs: Math.max(400, 4200 - elapsed),
}).catch(error => console.error('[startup] could not mount the application:', error));
