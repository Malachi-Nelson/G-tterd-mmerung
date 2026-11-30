// Saves every war to one JSON file. Written to a temp file first, then renamed, so a crash
// mid-write cannot corrupt the save.
import fs from 'node:fs';
import path from 'node:path';

export function makeStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'games.json');
  let games = {};
  if (fs.existsSync(file)) {
    try {
      games = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      const bad = `${file}.unreadable-${Date.now()}`;
      fs.copyFileSync(file, bad);
      console.error(`Could not read ${file} (${err.message}). Kept a copy at ${bad} and started empty.`);
    }
  }
  let timer = null;
  const flush = () => {
    timer = null;
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(games));
    fs.renameSync(tmp, file);
  };
  return {
    games,
    save() { if (!timer) timer = setTimeout(flush, 200); },
    flush() { if (timer) { clearTimeout(timer); flush(); } },
  };
}
