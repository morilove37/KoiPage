import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './components/Toast';
import { seedCoverPreferences } from './features/covers/store';
import { seedInstallationState } from './features/installation/store';
import { ensureLibraryData, seedLibraryFolders } from './features/library/data-store';
import { initGlassAppearance } from './features/settings/GlassAppearanceSettings';
import { initBackdrop } from './lib/backdrop';
import { migrateCovers, scanRootsList, seedLaunchSettings, settingsGetAll, syncAssetScope } from './lib/db';
import { initLogging } from './lib/logging';
import { toSettingsSnapshot } from './lib/settings-snapshot';
import { runStartup, warmPages } from './lib/startup';
import { markAppearanceApplied } from './lib/startup-appearance';
import { initTheme } from './lib/theme';
import { backgroundPages, home, pageForPath } from './routes/pages';
import './index.css';

const disposeLogging = initLogging();
if (import.meta.hot) import.meta.hot.dispose(disposeLogging);

const root = document.getElementById('root') as HTMLElement;
const splash = document.getElementById('startup-splash');
const initialPage = pageForPath(location.pathname) ?? home;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const fadeMs = reducedMotion ? 0 : 290;
const opening = Promise.allSettled(splash?.getAnimations({ subtree: true }).map(animation => animation.finished) ?? []);

function idleTurn(): Promise<void> {
  return new Promise(resolve => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => resolve(), { timeout: 600 });
    } else {
      window.setTimeout(resolve, 45);
    }
  });
}

async function prepareAppearance() {
  try {
    const settings = await settingsGetAll();
    const snapshot = toSettingsSnapshot(settings);
    seedLaunchSettings(snapshot);
    seedCoverPreferences(snapshot);
    seedLibraryFolders(snapshot);
    seedInstallationState(settings);
    await Promise.all([initTheme(snapshot), initBackdrop(snapshot), initGlassAppearance(snapshot)]);
    markAppearanceApplied();
  } catch (error) {
    console.warn('[theme] could not apply the stored theme:', error);
  }
}

async function prepare() {
  await Promise.allSettled([
    prepareAppearance(),
    ensureLibraryData(),
    syncAssetScope().catch(cause => console.warn('[asset-scope] sync failed:', cause)),
    initialPage.preload(),
  ]);
}

async function waitForHomeCover() {
  const cover = root.querySelector<HTMLImageElement>('.home-game-artwork img');
  if (!cover || cover.complete) return;
  let timer: number | undefined;
  const limit = new Promise<void>(resolve => { timer = window.setTimeout(resolve, 240); });
  try {
    await Promise.race([cover.decode().catch(() => {}), limit]);
  } finally {
    window.clearTimeout(timer);
  }
}

function mount(): Promise<void> {
  return new Promise(resolve => {
    let firstPage = true;
    const onPageReady = () => {
      if (!firstPage) return;
      firstPage = false;
      void waitForHomeCover().finally(resolve);
    };
    ReactDOM.createRoot(root).render(
      <React.StrictMode>
        <ToastProvider>
          <BrowserRouter>
            <App onPageReady={onPageReady} />
          </BrowserRouter>
        </ToastProvider>
      </React.StrictMode>,
    );
  });
}

function reveal() {
  root.inert = false;
  if (splash) {
    splash.setAttribute('aria-hidden', 'true');
    splash.dataset.leaving = '';
    const remove = () => splash.remove();
    if (fadeMs) {
      splash.addEventListener('transitionend', event => {
        if (event.target === splash && event.propertyName === 'opacity') remove();
      });
      window.setTimeout(remove, fadeMs + 80);
    } else {
      remove();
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
  maximumMs: Math.max(250, 2800 - elapsed),
}).catch(error => console.error('[startup] could not mount the application:', error));
