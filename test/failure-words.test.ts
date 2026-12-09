// A run that stops because the network failed says so in plain words, with
// the system's code kept (App.tsx failText).
import { describe, expect, it } from 'vitest';
import { networkCode } from '../src/shared/format';
import { NO_BOARD } from '../src/maskrom/sequence';
import { MESSAGES } from '../src/renderer/messages';

describe('failure words', () => {
  it('finds the code of a network failure', () => {
    expect(networkCode('fetch failed')).toBe('fetch failed');
    expect(networkCode('net::ERR_NAME_NOT_RESOLVED')).toBe('net::ERR_NAME_NOT_RESOLVED');
    expect(networkCode('The download failed: net::ERR_INTERNET_DISCONNECTED')).toBe('net::ERR_INTERNET_DISCONNECTED');
    expect(networkCode('getaddrinfo ENOTFOUND github.com')).toBe('ENOTFOUND');
    expect(networkCode('read ECONNRESET')).toBe('ECONNRESET');
    expect(networkCode('socket hang up')).toBe('socket hang up');
  });

  it('leaves every other reason alone', () => {
    expect(networkCode(NO_BOARD)).toBeNull();
    expect(networkCode('The download does not match the release (sha256 00, expected 11).')).toBeNull();
    expect(networkCode("Could not download Rockchip's loader from raw.githubusercontent.com. Check the internet connection and try again.")).toBeNull();
  });

  it('the reason the page lists what to check for is the one the sequence gives, in both languages', () => {
    expect(NO_BOARD).toBe('No board in Maskrom mode was found.');
    expect(MESSAGES[NO_BOARD]?.['zh-CN']).toBeTruthy();
  });
});
