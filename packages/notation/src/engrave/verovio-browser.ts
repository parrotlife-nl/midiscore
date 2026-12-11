/**
 * Loads Verovio (LGPL-3.0) at runtime from its own unmodified files in /vendor/verovio, so it is never merged into
 * the app bundle (proposal §8.1). Resolved from the site base, not the page, so every tool's path finds it.
 */
import { createEngraver, type Engraver, type VerovioLike } from './engraver';

let pending: Promise<Engraver> | null = null;

export function loadEngraver(): Promise<Engraver> {
  if (!pending) {
    pending = (async () => {
      const base = new URL(`${import.meta.env.BASE_URL}vendor/verovio/`, document.baseURI).href;
      const modUrl = base + 'verovio-module.mjs';
      const tkUrl = base + 'verovio.mjs';
      const { default: createVerovioModule } = await import(/* @vite-ignore */ modUrl);
      const { VerovioToolkit } = await import(/* @vite-ignore */ tkUrl);
      const M = await createVerovioModule();
      const tk = new VerovioToolkit(M) as VerovioLike;
      return createEngraver(tk);
    })();
    pending.catch(() => (pending = null));
  }
  return pending;
}
