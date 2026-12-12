// @vitest-environment jsdom
/** The Tempo card's "tempo set on the device" field: it sets EngineOptions.nominalBpm, the only reference for tempo accuracy. */
import { describe, expect, test } from 'vitest';
import { emptySnapshot, type Snapshot } from '../src/engine';
import type { CardEnv } from '../src/ui/cards/card';
import { ACCURACY_NEEDS_TEMPO, parseDeviceBpm, tempoCard } from '../src/ui/cards/tempo';

function clockSnap(ppm: number | null): Snapshot {
  const s = emptySnapshot();
  s.tempo.bpm = 120;
  s.tempo.source = 'clock';
  s.tempo.confidence = 1;
  s.clock.jitterMs = 0.1;
  s.clock.tempoPpm = ppm;
  s.clock.tempoAccuracy = ppm === null ? null : { verdict: 'tight', reason: `${ppm} ppm` };
  return s;
}

function setup(nominalBpm: number | null = null) {
  const calls: (number | null)[] = [];
  const env: CardEnv = {
    portName: (p) => p,
    voiceName: (v) => v,
    highlight: new Set(),
    setHighlight: () => {},
    live: true,
    idle: '',
    setLink: () => {},
    markers: [],
    viewing: null,
    openMarker: () => {},
    nominalBpm,
    setNominalBpm: (bpm) => calls.push(bpm),
  };
  const body = tempoCard.create();
  document.body.replaceChildren(body.el);
  body.update(clockSnap(null), { spark: 'tempo' }, env);
  const input = body.el.querySelector<HTMLInputElement>('input.device-bpm')!;
  const type = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('change'));
  };
  return { body, env, calls, input, type };
}

describe('tempo set on the device', () => {
  test('parses 20–300 BPM with one decimal; empty is unknown', () => {
    expect(parseDeviceBpm('120')).toBe(120);
    expect(parseDeviceBpm(' 98.5 ')).toBe(98.5);
    expect(parseDeviceBpm('')).toBeNull();
    for (const bad of ['19.9', '300.1', '120.25', 'abc', '-5']) expect(parseDeviceBpm(bad)).toBeUndefined();
  });

  test('the field is labelled and explained', () => {
    const { input, body } = setup();
    expect(input.labels?.[0]?.textContent).toBe('Tempo set on the device (BPM)');
    expect(input.step).toBe('0.1');
    expect(body.el.textContent).toContain('Leave it empty if you don’t know it.');
  });

  test('a valid tempo sets the option; empty sets it back to unknown', () => {
    const { calls, type } = setup();
    type('120');
    type('');
    expect(calls).toEqual([120, null]);
  });

  test('a tempo out of range shows a message and leaves the option alone', () => {
    const { calls, type, input, body } = setup();
    type('400');
    expect(calls).toEqual([]);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(body.el.querySelector('.device-tempo [role=status]')!.textContent).toMatch(/from 20 to 300 BPM/);
    type('100');
    expect(calls).toEqual([100]);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
  });

  test('without the device tempo the accuracy row says what to do; with it, a ppm figure', () => {
    const { body, env } = setup();
    expect(body.el.querySelector('.accuracy')!.textContent).toBe(ACCURACY_NEEDS_TEMPO);
    body.update(clockSnap(12.4), { spark: 'tempo' }, { ...env, nominalBpm: 120 });
    expect(body.el.querySelector('.accuracy')!.textContent).toMatch(/\+12 ppm/);
  });

  test('the field shows the option (a restored session), but not over what the user is typing', () => {
    const { body, env, input } = setup();
    body.update(clockSnap(null), { spark: 'tempo' }, { ...env, nominalBpm: 98.5 });
    expect(input.value).toBe('98.5');
    input.focus();
    input.value = '13';
    body.update(clockSnap(null), { spark: 'tempo' }, { ...env, nominalBpm: 110 });
    expect(input.value).toBe('13');
    expect(document.activeElement).toBe(input);
  });
});
