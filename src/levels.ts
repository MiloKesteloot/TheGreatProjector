// Rooms and levels are stored as data in levels.json (edit them with editor.html).
// With ?draft in the URL the game plays the editor's unsaved draft from localStorage instead.
import defaultData from './levels.json';
import { roomsFromData, DRAFT_KEY, type GameData } from './data';

export type { Room, Level } from './data';

function loadData(): GameData {
  if (new URLSearchParams(location.search).has('draft')) {
    const s = localStorage.getItem(DRAFT_KEY);
    if (s) {
      try {
        return JSON.parse(s) as GameData;
      } catch {
        /* fall through to the built-in levels */
      }
    }
  }
  return defaultData as unknown as GameData;
}

export const ROOMS = roomsFromData(loadData());
