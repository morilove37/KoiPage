import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './components/Toast';
import { loadCoverPreferences, seedCoverPreferences } from './features/covers/store';
import { seedInstallationState } from './features/installation/store';
import { ensureLibraryData, seedLibraryFolders } from './features/library/data-store';
import { initGlassAppearance } from './features/settings/GlassAppearanceSettings';
import { initBackdrop } from './lib/backdrop';
import { migrateCovers, scanRootsList, seedLaunchSettings, settingsGetAll } from './lib/db';
import { listenForLibraryHistoryTransitions } from './lib/game-detail-transition';
import { initLogging } from './lib/logging';
import { toSettingsSnapshot } from './lib/settings-snapshot';
import type { SettingsSnapshot } from './lib/settings-snapshot';
import { runStartup, warmPages } from './lib/startup';
import { startStartupTheater } from './lib/startup-theater';
import { markAppearanceApplied } from './lib/startup-appearance';
import { initTheme } from './lib/theme';
import { backgroundPages, home, pageForPath } from './routes/pages';
import type { Setting } from './types/game';
import './index.css';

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
const theater = startStartupTheater(splash, { reducedMotion });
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
    return { rows, snapshot };
  });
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

  window.setTimeout(() => {
    void warmPages(backgroundPages.filter(page => page !== initialPage).map(page => page.preload), idleTurn);
    void idleTurn().then(scanRootsList).catch(() => {});
    void idleTurn().then(migrateCovers).catch(error => console.warn('[covers] could not preserve existing covers:', error));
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
