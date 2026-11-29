interface StartupOptions {
  prepare: () => Promise<unknown>;
  mount: () => Promise<unknown>;
  reveal: () => void;
  opening?: Promise<unknown>;
  maximumMs: number;
}

/** The same deadline covers preparation and the first page commit. */
export async function runStartup({ prepare, mount, reveal, opening, maximumMs }: StartupOptions): Promise<void> {
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>(resolve => { deadlineTimer = setTimeout(resolve, maximumMs); });
  const openingFinished = Promise.allSettled([opening]);
  try {
    await Promise.race([Promise.allSettled([Promise.resolve().then(prepare)]), deadline]);
    await Promise.race([Promise.all([mount(), openingFinished]), deadline]);
  } finally {
    clearTimeout(deadlineTimer);
    reveal();
  }
}

/** Give each page its own idle turn and isolate failures to that page. */
export async function warmPages(loaders: readonly (() => Promise<unknown>)[], idle: () => Promise<void>): Promise<void> {
  for (const load of loaders) {
    await idle();
    await Promise.allSettled([Promise.resolve().then(load)]);
  }
}
