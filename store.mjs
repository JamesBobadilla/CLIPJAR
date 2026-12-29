// Settings and history: two small JSON files next to the app.
import fs from 'node:fs';
import path from 'node:path';

const DATA = process.env.DATA_DIR || import.meta.dirname;
const HISTORY_LIMIT = 300;

function read(name, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8').replace(/^\uFEFF/, '')) ?? fallback; } catch { return fallback; }
}

/** Written to one side first, so a crash can't leave half a file. */
function write(name, data) {
  const file = path.join(DATA, name);
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(file + '.new', JSON.stringify(data, null, 2));
    fs.renameSync(file + '.new', file);
  } catch (err) { console.error(`Couldn't save ${name}: ${err.message}`); }
}

export const THEMES = ['light', 'dark', 'system'];
const saved = read('settings.json', {});
export const settings = {
  folder: typeof saved.folder === 'string' && path.isAbsolute(saved.folder) ? path.normalize(saved.folder) : null,
  theme: THEMES.includes(saved.theme) ? saved.theme : 'light',
  alert: saved.alert === true,
};
export function saveSettings(changes) {
  Object.assign(settings, changes);
  write('settings.json', { ...settings, folder: settings.folder?.replaceAll('\\', '/') });
}

const KEEP = ['id', 'site', 'videoId', 'url', 'title', 'channel', 'thumbnail', 'format', 'quality', 'shape', 'clip', 'joined', 'note', 'file', 'path', 'size', 'at'];
export function loadHistory() {
  const list = read('history.json', []);
  return (Array.isArray(list) ? list : [])
    .filter((j) => j && typeof j.id === 'string' && typeof j.path === 'string' && typeof j.file === 'string' && ['mp4', 'mp3'].includes(j.format))
    .map((j) => ({ ...j, status: 'done' }));
}
export function saveHistory(jobs) {
  const done = jobs.filter((j) => j.status === 'done').slice(-HISTORY_LIMIT);
  write('history.json', done.map((j) => Object.fromEntries(KEEP.filter((k) => j[k] != null).map((k) => [k, j[k]]))));
}
