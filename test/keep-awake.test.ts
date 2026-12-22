// Writes keep the computer awake (main/keep-awake.ts).
import { describe, expect, it } from 'vitest';
import { keepAwake } from '../src/main/keep-awake';

describe('the computer stays awake', () => {
  it('while a write runs, once, until it has ended', () => {
    const calls: string[] = [];
    let id = 0;
    const on = keepAwake({ start: (t) => { calls.push(`start ${t}`); return id++; }, stop: (n) => { calls.push(`stop ${n}`); } });
    on(false); on(true); on(true); on(false); on(false); on(true); on(false);
    expect(calls).toEqual(['start prevent-app-suspension', 'stop 0', 'start prevent-app-suspension', 'stop 1']);
  });
});
