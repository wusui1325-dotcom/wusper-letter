import { DICT_FC } from './dict-data.js';

let cachedSet = null;

export function getDictionary() {
  if (cachedSet) return cachedSet;
  const set = new Set();
  const lines = DICT_FC.split('\n');
  let prev = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const prefixLen = parseInt(line[0], 36);
    const word = prev.slice(0, prefixLen) + line.slice(1);
    set.add(word);
    prev = word;
  }
  cachedSet = set;
  return cachedSet;
}
