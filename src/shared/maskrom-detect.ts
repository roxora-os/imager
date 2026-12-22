// What the Maskrom destination says about the USB devices it sees, from
// Maskrom Studio's src/shared/maskrom-detect.ts. A Rockchip device (vendor
// 0x2207) with the chip's Maskrom product ID is a board ready to be
// written; another Rockchip product ID is another chip. Every board with
// the same chip answers with the same IDs, so the page names the board the
// user chose and says the chip, not the board, was seen. On Windows, where
// only the test mode shows it (maskrom-host.ts), Plug and Play is asked for
// the board's driver instead: ready is a board on Rockchip's Rockusb driver.
// No browser APIs here, so the tests use it directly.

export const ROCKCHIP_VID = 0x2207;

/** The USB product ID a chip answers with in Maskrom mode (and with the loader). */
export const MASKROM_PIDS: Record<string, number> = {
  rk3576: 0x350e,
};

export interface SeenDevice {
  vendorId: number;
  productId: number;
}

export type MaskromStatus =
  | { kind: 'none' }
  | { kind: 'ready' }
  | { kind: 'no-driver' }
  | { kind: 'wrong-driver'; service: string }
  | { kind: 'other-soc'; pid: string }
  | { kind: 'several'; count: number };

/** Windows: a Rockchip USB device as Plug and Play lists it (main/pnp-rockchip.ts). */
export interface PnpDevice {
  productId: number;
  /** The bound driver's service name ("WinUSB", "rockusb", ...); "" when no driver is installed. */
  service: string;
}

/** Windows: what Plug and Play says about a board with chip `soc`. */
export function rockusbStatus(pnp: PnpDevice[], soc: string): MaskromStatus {
  if (pnp.length === 0) return { kind: 'none' };
  if (pnp.length > 1) return { kind: 'several', count: pnp.length };
  const d = pnp[0];
  if (d.productId !== MASKROM_PIDS[soc]) return { kind: 'other-soc', pid: `${hex(ROCKCHIP_VID)}:${hex(d.productId)}` };
  if (!d.service) return { kind: 'no-driver' };
  return d.service.toLowerCase() === 'rockusb' ? { kind: 'ready' } : { kind: 'wrong-driver', service: d.service };
}

const hex = (n: number) => n.toString(16).padStart(4, '0');

/** What the devices seen mean for a board with chip `soc` (e.g. "rk3576"). */
export function maskromStatus(devices: SeenDevice[], soc: string): MaskromStatus {
  const rk = devices.filter((d) => d.vendorId === ROCKCHIP_VID);
  if (rk.length === 0) return { kind: 'none' };
  if (rk.length > 1) return { kind: 'several', count: rk.length };
  const d = rk[0];
  if (d.productId !== MASKROM_PIDS[soc]) return { kind: 'other-soc', pid: `${hex(ROCKCHIP_VID)}:${hex(d.productId)}` };
  return { kind: 'ready' };
}
