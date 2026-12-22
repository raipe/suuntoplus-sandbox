// Watch displays, as the SuuntoPlus reference lists them ("Watch displays").

/** The SuuntoPlus build's displayID. */
export type DisplayId = 's' | 'm' | 'l' | 'n' | 'o' | 'q';

export interface Display {
  id: DisplayId;
  /** Size in pixels. */
  width: number;
  height: number;
  /** Watch user interface version. */
  ui: 1 | 2;
}

export const DISPLAYS: Readonly<Record<DisplayId, Display>> = {
  // UI1 (no longer maintained for SuuntoPlus)
  s: { id: 's', width: 218, height: 218, ui: 1 }, // 3, 5, 5 Peak
  m: { id: 'm', width: 240, height: 240, ui: 1 }, // 9 Peak
  l: { id: 'l', width: 320, height: 300, ui: 1 }, // 9, 9 Baro
  // UI2
  n: { id: 'n', width: 240, height: 240, ui: 2 }, // 9 Peak Pro
  o: { id: 'o', width: 280, height: 280, ui: 2 }, // Vertical
  q: { id: 'q', width: 466, height: 466, ui: 2 }, // Race, Race S, Race 2, Vertical 2, Ocean, Nautic S
};

/** The display with this ID. Throws if there is none. */
export function findDisplay(id: string): Display {
  if (!Object.hasOwn(DISPLAYS, id)) throw new Error(`unknown display "${id}": use s, m, l, n, o or q`);
  return DISPLAYS[id as DisplayId];
}
