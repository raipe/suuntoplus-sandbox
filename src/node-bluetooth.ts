// Real BLE in Node: a Web Bluetooth `Bluetooth` from the optional webbluetooth package. Not exported by
// index.ts, so that the library never needs the package; the command line loads it with --ble-device.
import type { BluetoothLike } from './runtime/ble-web.ts';

/** What "--ble-device any" means: the first device that matches the app's search params. */
export const ANY_DEVICE = 'any';

/**
 * A Bluetooth that scans 10 s at a time and picks the first matching device whose name or id is `device`,
 * or the first matching device if `device` is "any".
 */
export async function loadNodeBluetooth(device: string): Promise<BluetoothLike> {
  const name = 'webbluetooth'; // not a literal: the package is optional, and may have no types
  let mod: { Bluetooth: new (options: object) => BluetoothLike };
  try {
    mod = (await import(name)) as typeof mod;
  } catch {
    throw new Error('real BLE needs the webbluetooth package: npm install webbluetooth');
  }
  return new mod.Bluetooth({
    scanTime: 10,
    deviceFound: (d: { name?: string; id: string }) => device === ANY_DEVICE || d.name === device || d.id === device,
  });
}
