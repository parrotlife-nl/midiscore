// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import type { StorageViewOptions } from '@miditools/ui';
import { Dashboard } from '../src/ui/dashboard';
import { defaultLayout } from '../src/ui/layout';
import { Settings } from '../src/ui/settings';

function setup() {
  const dash = new Dashboard();
  let opts: StorageViewOptions | null = null;
  const refresh = vi.fn(async () => {});
  const mount = vi.fn((el: HTMLElement, o: StorageViewOptions) => {
    opts = o;
    el.append(document.createElement('ul'));
    return { refresh };
  });
  const reset = () => dash.restore({ layout: defaultLayout(), saved: [] });
  const settings = new Settings(reset, mount);
  document.body.replaceChildren(settings.wrap());
  return { dash, settings, mount, refresh, opts: () => opts! };
}

describe('Settings: stored data', () => {
  test('the button opens the panel and mounts the storage view for the analyzer namespace once', () => {
    const { settings, mount, refresh } = setup();
    expect(settings.el.hidden).toBe(true);
    expect(mount).not.toHaveBeenCalled();
    settings.button.click();
    expect(settings.el.hidden).toBe(false);
    expect(settings.button.getAttribute('aria-expanded')).toBe('true');
    expect(mount).toHaveBeenCalledTimes(1);
    expect(mount.mock.calls[0][1].ns).toBe('analyzer');
    expect(settings.el.querySelector('[aria-label="Stored data"] ul')).not.toBeNull();
    settings.button.click();
    expect(settings.el.hidden).toBe(true);
    settings.button.click();
    expect(mount).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test('Escape closes the panel, returns focus to the button and does not reach the page', () => {
    const { settings } = setup();
    const page = vi.fn();
    document.addEventListener('keydown', page);
    settings.button.click();
    expect(document.activeElement).toBe(settings.el);
    settings.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(settings.el.hidden).toBe(true);
    expect(document.activeElement).toBe(settings.button);
    expect(page).not.toHaveBeenCalled();
    document.removeEventListener('keydown', page);
  });

  test('a save refreshes the view only while the panel is open', () => {
    const { settings, refresh } = setup();
    settings.saved();
    settings.button.click();
    settings.saved();
    expect(refresh).toHaveBeenCalledTimes(1);
    settings.button.click();
    settings.saved();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test('a save while the user is inside the view leaves it alone (a Delete confirm is not rebuilt under them)', () => {
    const { settings, refresh } = setup();
    settings.button.click();
    const confirm = document.createElement('button');
    settings.el.querySelector('[aria-label="Stored data"]')!.append(confirm);
    confirm.focus();
    settings.saved();
    expect(refresh).not.toHaveBeenCalled();
  });

  test('after a delete, focus stays in the panel', () => {
    const { settings, opts } = setup();
    settings.button.click();
    document.body.focus();
    opts().onDeleted!('analyzer');
    expect(document.activeElement).toBe(settings.el);
  });

  test('deleting the stored data resets the dashboard to the default layout without saving', () => {
    const { dash, settings, opts } = setup();
    dash.remove('notes');
    dash.saveAs('Mine');
    expect(dash.layout.cards.some((c) => c.id === 'notes')).toBe(false);
    const saves = vi.fn();
    dash.onChange = saves;
    settings.button.click();
    opts().onDeleted!('analyzer');
    expect(dash.layout).toEqual(defaultLayout());
    expect(dash.saved).toEqual([]);
    expect(saves).not.toHaveBeenCalled();
  });
});
