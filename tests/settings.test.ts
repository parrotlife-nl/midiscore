import { describe, expect, it } from 'vitest';
import { abbreviate } from '../src/model/settings';

describe('abbreviate', () => {
  it('keeps short names and trailing numbers', () => {
    expect(abbreviate('Bass')).toBe('Bass');
    expect(abbreviate('Drums')).toBe('Dru.');
    expect(abbreviate('Voice 1')).toBe('Voi. 1');
    expect(abbreviate('Voice 2')).not.toBe(abbreviate('Voice 3'));
  });
});
