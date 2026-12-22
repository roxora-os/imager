// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, test/pnp-rockchip.test.ts; compared by scripts/check-shared.mjs.
// Windows Plug and Play answer for Rockchip USB devices (main/pnp-rockchip.ts).
import { describe, expect, it } from 'vitest';
import { parsePnp } from '../src/main/pnp-rockchip';

describe('parsing the Plug and Play list', () => {
  it('reads one device (ConvertTo-Json gives an object) and several (an array)', () => {
    expect(parsePnp('{"id":"USB\\\\VID_2207&PID_350E\\\\5&1A2B","service":"rockusb"}')).toEqual([{ productId: 0x350e, service: 'rockusb' }]);
    expect(parsePnp('[{"id":"USB\\\\VID_2207&PID_350E\\\\1","service":"WinUSB"},{"id":"USB\\\\VID_2207&PID_350A\\\\2","service":""}]'))
      .toEqual([{ productId: 0x350e, service: 'WinUSB' }, { productId: 0x350a, service: '' }]);
  });
  it('skips interfaces of composite devices, other text and nothing at all', () => {
    expect(parsePnp('{"id":"USB\\\\VID_2207&PID_0006&MI_00\\\\1","service":"WinUSB"}')).toEqual([]);
    expect(parsePnp('')).toEqual([]);
    expect(parsePnp('not json')).toEqual([]);
    expect(parsePnp('{"id":null,"service":null}')).toEqual([]);
  });
});
