/** Option forms built from an operation's OptionSpecs; every change reports the full option values. */
import { h, select } from '@miditools/ui';
import { EVENT_KINDS } from '../ops';
import type { OptionSpec, Options } from '../types';
import { devices } from './device';

let uid = 0;

export function optionForm(specs: OptionSpec[], values: Options, onChange: (v: Options) => void): HTMLElement {
  const v: Options = { ...values };
  const set = (key: string, value: unknown) => {
    v[key] = value;
    onChange({ ...v });
  };
  const form = h('div', { class: 'opform' });
  for (const s of specs) {
    const id = `opt-${++uid}`;
    const cur = v[s.key];
    if (s.type === 'boolean') {
      form.append(h('label', { class: 'chk row' }, h('input', { type: 'checkbox', id, checked: !!cur, onchange: (e: Event) => set(s.key, (e.target as HTMLInputElement).checked) }), s.label));
      continue;
    }
    if (s.type === 'channels' || s.type === 'eventTypes') {
      // Channel options count 1–16 as musicians do (unlike Scope's 0–15).
      const choices: [string, string][] = s.type === 'channels' ? Array.from({ length: 16 }, (_, i) => [String(i + 1), String(i + 1)]) : EVENT_KINDS;
      const chosen = new Set((Array.isArray(cur) ? cur : []).map(String));
      const pick = () => set(s.key, [...chosen].map((x) => (s.type === 'channels' ? Number(x) : x)));
      form.append(
        h('fieldset', { class: `multi ${s.type}` }, h('legend', {}, s.label),
          ...choices.map(([val, label]) => h('label', { class: 'chk' }, h('input', {
            type: 'checkbox', checked: chosen.has(val), 'aria-label': s.type === 'channels' ? `Channel ${label}` : label,
            onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) chosen.add(val); else chosen.delete(val); pick(); },
          }), label))),
      );
      continue;
    }
    let input: HTMLElement;
    if (s.type === 'select') input = select(s.choices, String(cur ?? s.choices[0]?.[0] ?? ''), (x) => set(s.key, x), { id });
    else if (s.type === 'device') {
      // Device profiles from the published index; a value not in it (still loading, or from a shared recipe) stays shown.
      const choices: [string, string][] = [...(s.none !== undefined ? [['', s.none] as [string, string]] : []), ...devices.choices()];
      const val = String(cur ?? '');
      if (!choices.some(([c]) => c === val)) choices.push([val, val === '?' ? 'Asked when it runs' : val]);
      input = select(choices, val, (x) => set(s.key, x), { id });
    }
    else if (s.type === 'number')
      input = h('input', {
        type: 'number', id, value: String(cur ?? 0), min: s.min, max: s.max, step: s.step ?? 'any',
        oninput: (e: Event) => { const n = (e.target as HTMLInputElement).valueAsNumber; if (Number.isFinite(n)) set(s.key, n); },
      });
    else input = h('input', { type: 'text', id, value: String(cur ?? ''), oninput: (e: Event) => set(s.key, (e.target as HTMLInputElement).value) });
    form.append(h('div', { class: 'kv' }, h('label', { for: id }, s.label), h('span', { class: 'field' }, input, s.type === 'number' && s.unit ? h('span', { class: 'lbl' }, s.unit) : null)));
  }
  return form;
}
