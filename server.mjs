import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  parseLink, parsePlaylist, readLinks, readClips, formatArgs, clipArgs, fileTime, overallPercent, explainError,
  safeName, shiftSubtitles, cropFilter, joinArgs, QUALITIES, SHAPES,
} from './lib.mjs';
import { settings, saveSettings, THEMES, loadHistory, saveHistory } from './store.mjs';

const ROOT = import.meta.dirname;
const BIN = path.join(ROOT, 'bin');
const YTDLP = path.join(BIN, 'yt-dlp.exe');
const FFMPEG = path.join(BIN, 'ffmpeg.exe');
const LAUNCHER = path.join(ROOT, 'ClipJar.exe');
const PORT = Number(process.env.PORT) || 47821;
const ADDRESS = `http://127.0.0.1:${PORT}`;
const WORK = path.join(os.tmpdir(), `clipjar-${PORT}`);
const WINDOWED = process.argv.includes('--window'); // started by ClipJar.exe
const DETAILS = '%(.{id,title,channel,uploader,thumbnail,duration,is_live})j'; // printed by yt-dlp as JSON
const MAX_WAITING = 200;
const DEFAULT_FOLDER = downloadsFolder();

const jobs = loadHistory(); // oldest first; finished ones are remembered between runs
let current = null; // { job, child }
let updating = false;
let picking = false;
let tally = { saved: 0, failed: 0 }; // since the queue was last empty

const saveFolder = () => process.env.OUT_DIR || settings.folder || DEFAULT_FOLDER;
const isPending = (job) => job.status === 'queued' || job.status === 'running';

function downloadsFolder() {
  const fallback = path.join(os.homedir(), 'Downloads');
  const { stdout } = spawnSync('reg', ['query',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
    '/v', '{374DE290-123F-4565-9164-39C4925E467B}'], { encoding: 'utf8', windowsHide: true });
  const found = stdout?.match(/REG_(?:EXPAND_)?SZ\s+(.+)/)?.[1].trim()
    .replace(/%([^%]+)%/g, (all, name) => process.env[name] ?? all);
  return found && fs.existsSync(found) ? found : fallback;
}

/* ---------- The queue ---------- */

function addJobs(added) {
  jobs.push(...added.map((job) => ({ id: randomUUID(), title: '', status: 'queued', percent: 0, ...job })));
  startNext();
}

/** Fills in titles one by one, so a long list doesn't flood the site. */
async function fillTitles(ids) {
  for (const id of ids) {
    const job = jobs.find((j) => j.id === id);
    if (job && !job.title) {
      const found = await lookUp(job);
      if (!job.title) Object.assign(job, found);
    }
  }
}

/** Jobs run one at a time, oldest first. */
function startNext() {
  if (current || updating) return;
  const job = jobs.find((j) => j.status === 'queued');
  if (!job) return;
  current = { job, child: null };
  runJob(job).finally(() => {
    current = null;
    startNext();
    if (!jobs.some(isPending)) { tellPages('finished', tally); tally = { saved: 0, failed: 0 }; }
  });
}

async function runJob(job) {
  const dir = path.join(WORK, randomUUID());
  Object.assign(job, { status: 'running', step: 'Finding the video', percent: 0, eta: null, error: null });
  try {
    fs.mkdirSync(dir, { recursive: true });
    const made = job.joined ? await joinFiles(job, dir) : await convert(job, dir);
    stopIfCancelled(job);
    const saved = moveIntoPlace(made.file, made.name);
    Object.assign(job, { status: 'done', percent: 100, eta: null, path: saved, file: path.basename(saved), size: fs.statSync(saved).size, at: Date.now() });
    tally.saved++;
    saveHistory(jobs);
  } catch (err) {
    if (job.status !== 'cancelled') { Object.assign(job, { status: 'failed', error: err.message }); tally.failed++; }
  } finally {
    fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }, () => {});
  }
}

function stopIfCancelled(job) { if (job.status === 'cancelled') throw new Error('Cancelled'); }

/** Runs a program for the current job. Resolves with its exit code and the end of its error output. */
function run(program, args, { onLine = () => {}, onError = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (current) current.child = child;
    let stderr = '', rest = '';
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr = (stderr + d).slice(-8000); onError(d); });
    child.stdout.setEncoding('utf8').on('data', (d) => {
      const lines = (rest + d).split(/\r?\n/);
      rest = lines.pop();
      lines.forEach(onLine);
    });
    child.on('error', () => reject(new Error(`A part of the app couldn’t start. Check that ${path.basename(program)} is in the bin folder and isn’t blocked by antivirus.`)));
    child.on('close', (code) => { if (current) current.child = null; resolve({ code, stderr }); });
  });
}

const COMMON = ['--ignore-config', '--no-playlist', '--color', 'never', '--encoding', 'utf-8', '--js-runtimes', `node:${process.execPath}`, '--ffmpeg-location', BIN];

async function convert(job, dir) {
  const { site, url, format, quality, clip, shape, subtitles } = job;
  const reshape = format === 'mp4' && shape !== 'original';
  const span = reshape ? 0.6 : 1; // reshaping takes the rest of the bar
  const args = [...COMMON, '--newline', '--match-filters', clip ? `!is_live & duration>?${Math.floor(clip.start)}` : '!is_live',
    '--no-mtime', '--windows-filenames',
    '--progress-template', 'download:@@P|%(progress._percent)s|%(info.vcodec)s|%(progress.eta)s',
    '--no-quiet', '--no-simulate', '--print', `pre_process:@@I${DETAILS}`,
    '--paths', dir, '--output', '%(title).150B.%(ext)s',
    ...formatArgs(format, quality, site), ...(clip ? clipArgs(format, site, clip) : []), '--', url];
  const { code, stderr } = await run(YTDLP, args, {
    onLine: (line) => readLine(job, line, span),
    onError: (text) => { if (clip) readClipProgress(job, text, span); },
  });
  stopIfCancelled(job);
  if (code !== 0) throw new Error(explainError(stderr));
  const found = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith('.' + format));
  if (!found && clip && !job.live) throw new Error('The start time is past the end of this video.');
  if (!found) throw new Error('This is a live stream. Try again once it has finished.');

  let file = path.join(dir, found);
  if (format === 'mp4') file = await finishVideo(job, dir, file, reshape);

  // Clips say so in their name, so they don't look like the full video.
  const suffix = !clip ? '' : clip.end === null ? ` [from ${fileTime(clip.start)}]` : ` [${fileTime(clip.start)} to ${fileTime(clip.end)}]`;
  return { file, name: (job.name || path.parse(found).name) + suffix };
}

function readLine(job, line, span) {
  if (job.status !== 'running') return;
  if (line.startsWith('@@I')) {
    const { videoId, ...details } = readDetails(line.slice(3));
    Object.assign(job, details, videoId && { videoId });
  } else if (line.startsWith('@@P|')) {
    if (job.clip) return; // clips report through readClipProgress instead
    const [, percent, vcodec, eta] = line.split('|');
    const value = Number.parseFloat(percent);
    if (!Number.isFinite(value)) return;
    const audioOnly = vcodec === 'none';
    job.step = job.format === 'mp4' && !audioOnly ? 'Downloading the picture' : 'Downloading the sound';
    job.percent = Math.max(job.percent, overallPercent(job.format, audioOnly, value) * span);
    job.eta = Number.isFinite(Number.parseFloat(eta)) ? Math.round(Number.parseFloat(eta)) : null;
  } else if (/^\[(ExtractAudio|Merger|VideoRemuxer|Metadata|EmbedThumbnail)\]/.test(line)) {
    job.step = job.format === 'mp3' ? 'Making the MP3' : 'Making the MP4';
    job.percent = Math.max(job.percent, 96 * span);
    job.eta = null;
  }
}

/** While cutting a clip, ffmpeg reports how much of it is done as "time=00:00:12.34 ... speed=1.9x". */
function readClipProgress(job, text, span) {
  const time = [...text.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
  if (!time || job.status !== 'running') return;
  const end = Math.min(job.clip.end ?? Infinity, job.duration ?? Infinity);
  job.step = 'Capturing your clip';
  if (!Number.isFinite(end)) return;
  const length = end - job.clip.start;
  const done = time[1] * 3600 + time[2] * 60 + Number(time[3]);
  const speed = Number([...text.matchAll(/speed=\s*([\d.]+)x/g)].pop()?.[1]);
  job.percent = Math.max(job.percent, Math.min(95, (done / length) * 95) * span);
  job.eta = speed > 0 ? Math.max(0, Math.round((length - done) / speed)) : null;
}

/** Runs ffmpeg and moves the job's progress from `from` to 99 percent. */
async function runFfmpeg(job, args, seconds, from) {
  const { code, stderr } = await run(FFMPEG, ['-hide_banner', '-y', '-nostdin', '-progress', 'pipe:1', '-nostats', ...args], {
    onLine: (line) => {
      const done = line.match(/^out_time_us=(\d+)/)?.[1] / 1e6;
      if (done && seconds) job.percent = Math.max(job.percent, Math.min(99, from + (done / seconds) * (99 - from)));
    },
  });
  stopIfCancelled(job);
  if (code !== 0) {
    console.error(stderr.slice(-2000));
    throw new Error(/No space left/i.test(stderr) ? 'Your disk is full. Free up some space and try again.' : 'The video was downloaded, but editing it failed. Try again, or use the original shape without subtitles.');
  }
}

/** Second pass for MP4s: adds subtitles, cuts the picture to 9:16, and makes sure it plays everywhere. */
async function finishVideo(job, dir, file, reshape) {
  const tracks = job.subtitles ? await getSubtitles(job, dir) : [];
  if (job.subtitles && !tracks.length) job.note = 'no subtitles found';
  // Facebook only has HD as VP9, which many phones and players can't open.
  const convert = !reshape && job.site !== 'youtube' && job.quality !== 'best' && (await probe(file)).codec !== 'h264';
  if (!reshape && !convert && !tracks.length) return file;
  Object.assign(job, { step: reshape ? 'Making it vertical' : convert ? 'Making the MP4' : 'Adding subtitles', eta: null });
  const output = path.join(dir, 'finished.mp4');
  await runFfmpeg(job, ['-i', file, ...tracks.flatMap((t) => ['-i', t.file]),
    '-map', '0:v:0', '-map', '0:a?', ...tracks.flatMap((_, i) => ['-map', String(i + 1)]),
    ...(reshape ? ['-vf', cropFilter(job.shape)] : convert ? ['-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2'] : []),
    '-c:v', ...(reshape || convert ? ['libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p'] : ['copy']),
    '-c:a', 'copy', '-c:s', 'mov_text', ...tracks.flatMap((t, i) => [`-metadata:s:s:${i}`, `language=${t.language}`]),
    '-movflags', '+faststart', output], (await probe(file)).duration, job.percent);
  return output;
}

/** Downloads English and Filipino subtitles if there are any. Problems here never fail the video. */
async function getSubtitles(job, dir) {
  Object.assign(job, { step: 'Getting subtitles', eta: null });
  const folder = path.join(dir, 'subtitles');
  await run(YTDLP, [...COMMON, '--ignore-errors', '--skip-download', '--write-subs', '--write-auto-subs',
    '--sub-langs', 'en,en-US,en-GB,eng-US,fil,tl,fil-PH', '--convert-subs', 'srt', '--paths', folder, '--output', 's.%(ext)s', '--', job.url]);
  stopIfCancelled(job);
  if (!fs.existsSync(folder)) return [];
  const tracks = new Map(); // one per language
  for (const name of fs.readdirSync(folder).filter((f) => f.endsWith('.srt')).sort()) {
    const language = /\.(fil|tl)/.test(name) ? 'fil' : 'eng';
    const text = shiftSubtitles(fs.readFileSync(path.join(folder, name), 'utf8'), job.clip ?? { start: 0, end: null });
    if (!text || tracks.has(language)) continue;
    const file = path.join(folder, `${language}-ready.srt`);
    fs.writeFileSync(file, text);
    tracks.set(language, { language, file });
  }
  return [...tracks.values()];
}

async function joinFiles(job, dir) {
  job.step = 'Checking the clips';
  const inputs = [];
  for (const file of job.joined) {
    const info = fs.existsSync(file) ? await probe(file) : null;
    if (!info?.duration || (job.format === 'mp4' && !info.width) || (job.format === 'mp3' && !info.hasSound)) throw new Error(`Couldn’t read ${path.basename(file)}. It may have been moved or deleted.`);
    inputs.push(info);
  }
  stopIfCancelled(job);
  job.step = 'Joining the clips';
  const output = path.join(dir, `joined.${job.format}`);
  await runFfmpeg(job, joinArgs(inputs, job.format, output), inputs.reduce((sum, i) => sum + i.duration, 0), 0);
  return { file: output, name: job.name || 'Joined clips' };
}

function probe(file) {
  return new Promise((resolve) => {
    execFile(path.join(BIN, 'ffprobe.exe'), ['-v', 'error', '-of', 'json', '-show_streams', '-show_format', file],
      { windowsHide: true, encoding: 'utf8', timeout: 20_000 }, (err, stdout) => {
        try {
          const { streams, format } = JSON.parse(stdout);
          const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
          const [n, d] = (video?.avg_frame_rate ?? '0/1').split('/').map(Number);
          const turned = Math.abs(video?.side_data_list?.find((s) => s.rotation)?.rotation ?? 0) % 180 === 90;
          resolve({
            path: file, codec: video?.codec_name, duration: Number(format.duration) || 0, fps: d ? Math.round((n / d) * 1000) / 1000 : 0,
            width: turned ? video.height : video?.width, height: turned ? video.width : video?.height,
            hasSound: streams.some((s) => s.codec_type === 'audio'),
          });
        } catch { resolve({}); }
      });
  });
}

/** Moves a finished file to the save folder without ever replacing an existing one. */
function moveIntoPlace(from, name) {
  const folder = saveFolder(), ext = path.extname(from);
  try { fs.mkdirSync(folder, { recursive: true }); } catch { throw new Error(`Couldn’t save to ${folder}. Choose another folder and try again.`); }
  for (let n = 0; ; n++) {
    const to = path.join(folder, n ? `${name} (${n})${ext}` : name + ext);
    try { fs.closeSync(fs.openSync(to, 'wx')); } catch (err) {
      if (err.code === 'EEXIST') continue;
      throw new Error(`Couldn’t save to ${folder}. Choose another folder and try again.`);
    }
    try {
      try { fs.renameSync(from, to); } catch (err) { if (err.code !== 'EXDEV') throw err; fs.copyFileSync(from, to); }
      return to;
    } catch (err) { fs.rmSync(to, { force: true }); throw err; }
  }
}

function stopCurrent() {
  if (!current) return;
  current.job.status = 'cancelled';
  // yt-dlp runs helpers of its own, so end the whole tree.
  if (current.child?.pid) spawnSync('taskkill', ['/pid', String(current.child.pid), '/T', '/F'], { windowsHide: true });
}

/** Stops a running conversion, or takes a waiting or failed one off the list. */
function removeJob(job) {
  if (job.status === 'done') return;
  if (job === current?.job) stopCurrent();
  jobs.splice(jobs.indexOf(job), 1);
}

/* ---------- Looking things up ---------- */

/** Tidies the details yt-dlp prints about a video. Anything missing is left out. */
function readDetails(json) {
  let info;
  try { info = JSON.parse(json); } catch { return {}; }
  const details = { duration: Number(info.duration) || null, live: info.is_live === true };
  if (info.id) details.videoId = String(info.id);
  if (info.title) details.title = info.title;
  if (info.channel || info.uploader) details.channel = info.channel || info.uploader;
  if (/^https:\/\//.test(info.thumbnail ?? '')) details.thumbnail = info.thumbnail;
  return details;
}

function ask(args, timeout) {
  return new Promise((resolve) => {
    execFile(YTDLP, [...COMMON, '--no-warnings', ...args], { windowsHide: true, timeout, encoding: 'utf8', maxBuffer: 64e6 },
      (err, stdout, stderr) => resolve({ stdout: String(stdout).trim(), stderr: String(stderr) }));
  });
}

/** Title, channel, thumbnail and ID of a link, or {} if they can't be found. */
async function lookUp({ site, url }) {
  if (site !== 'youtube') {
    const { stdout } = await ask(['--simulate', '--playlist-items', '1', '--print', DETAILS, '--', url], 25_000);
    const { title, channel, thumbnail, videoId } = readDetails(stdout.split('\n')[0]);
    return title ? { title, channel, thumbnail, videoId } : {};
  }
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return {};
    const { title, author_name: channel } = await res.json();
    return { title, channel };
  } catch { return {}; }
}

async function readPlaylist(id) {
  const { stdout, stderr } = await ask(['--yes-playlist', '--flat-playlist', '--playlist-items', `1:${MAX_WAITING}`, '--dump-single-json', '--', `https://www.youtube.com/playlist?list=${id}`], 60_000);
  let list = null;
  try { list = JSON.parse(stdout); } catch { /* handled below */ }
  if (!list) return { error: /private|does not exist|unavailable|unviewable/i.test(stderr) ? 'This playlist is private or can’t be opened.' : 'Couldn’t read this playlist. Check the link and your connection.' };
  const videos = (list.entries ?? [])
    .filter((v) => /^[\w-]{11}$/.test(v?.id ?? '') && !/^\[(private|deleted) video\]$/i.test(v.title ?? ''))
    .map((v) => ({ videoId: v.id, title: v.title || v.id, channel: v.channel || v.uploader || '', duration: v.duration ?? null }));
  return videos.length ? { title: list.title || 'Playlist', total: list.playlist_count ?? videos.length, videos } : { error: 'There are no videos to convert in this playlist.' };
}

/* A small copy of the video in the link box, for picking a part of it. Only the latest one is kept. */
let sample = null; // { url, child, ready: Promise<file path or null> }

function dropSample() {
  if (!sample) return;
  if (sample.child.exitCode === null) spawnSync('taskkill', ['/pid', String(sample.child.pid), '/T', '/F'], { windowsHide: true });
  fs.rm(sample.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }, () => {});
  sample = null;
}

function getSample({ site, url }) {
  if (sample?.url === url) return sample.ready;
  dropSample();
  const dir = path.join(WORK, `sample-${randomUUID()}`);
  let done;
  const ready = new Promise((resolve) => { done = resolve; });
  const child = execFile(YTDLP, [...COMMON, '--no-warnings', '--playlist-items', '1', '--match-filters', '!is_live & duration<?1200', '--paths', dir, '--output', 'sample.%(ext)s',
    ...formatArgs('mp4', '480', site), '--', url], { windowsHide: true, timeout: 90_000 }, () => {
    const file = path.join(dir, 'sample.mp4');
    const good = fs.existsSync(file);
    if (!good && sample?.child === child) sample = null; // so it can be tried again
    done(good ? file : null);
  });
  sample = { url, dir, child, ready };
  return ready;
}

/** Sends a file, or the piece of it the video player asked for. */
function sendVideo(req, res, file) {
  const total = fs.statSync(file).size;
  const [, from, to] = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/) ?? [];
  const start = Number(from ?? 0), end = to ? Math.min(Number(to), total - 1) : total - 1;
  if (start > end) { res.writeHead(416, { 'content-range': `bytes */${total}` }); return res.end(); }
  res.writeHead(from ? 206 : 200, {
    'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': end - start + 1, 'cache-control': 'no-store',
    ...(from && { 'content-range': `bytes ${start}-${end}/${total}` }),
  });
  fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}

/** Files already saved from this video that are still there. */
function alreadySaved(site, videoId) {
  return jobs.filter((j) => j.status === 'done' && !j.joined && j.site === site && j.videoId === videoId && fs.existsSync(j.path)).map((j) => j.file);
}

function update() {
  return new Promise((resolve) => {
    updating = true;
    let out = '';
    const child = spawn(YTDLP, ['--ignore-config', '-U'], { windowsHide: true });
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const done = (code) => {
      updating = false;
      startNext();
      if (code !== 0) resolve({ error: 'The update didn’t go through. Check your internet connection and try again.' });
      else resolve({ message: /up to date/i.test(out) ? 'The downloader is already up to date.' : 'The downloader is updated.' });
    };
    child.on('error', () => done(1));
    child.on('close', done);
  });
}

/** Shows the Windows folder window. Resolves with the chosen folder, or null if it was closed. */
function pickFolder() {
  picking = true;
  return new Promise((resolve, reject) => {
    execFile(LAUNCHER, ['--pick-folder', saveFolder()], { encoding: 'utf8' }, (err, stdout) => {
      picking = false;
      if (err) reject(new Error('Couldn’t open the folder window.'));
      else resolve(stdout.trim() || null);
    });
  });
}

/* ---------- The window ---------- */

// Each open page holds one of these connections. In windowed mode, no pages left means the window was closed.
const pages = new Set();
let quitTimer = null;

function quitUnlessPageOpens(ms) {
  if (!WINDOWED) return;
  clearTimeout(quitTimer);
  quitTimer = setTimeout(() => { if (!pages.size) quit(); }, ms);
}

function keepAlive(res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  res.write('retry: 500\n\n');
  pages.add(res);
  res.on('close', () => {
    pages.delete(res);
    if (!pages.size) quitUnlessPageOpens(3000); // a reload reconnects well within this
  });
}

function tellPages(event, data) { for (const res of pages) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }

function quit() { stopCurrent(); dropSample(); process.exit(); }

function openPage() {
  if (process.env.NO_OPEN) return;
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter(Boolean).flatMap((base) => [
      path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ]).find((file) => fs.existsSync(file));
  const [program, args] = WINDOWED && edge
    ? [edge, [`--app=${ADDRESS}`, `--user-data-dir=${path.join(ROOT, 'window-data')}`, '--window-size=1060,740',
      '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-background-mode']]
    : ['explorer.exe', [ADDRESS]];
  const child = spawn(program, args, { detached: true, stdio: 'ignore' });
  child.on('error', (err) => { console.error(`Couldn't open the window: ${err.message}`); });
  child.unref();
}

const FILES = {
  '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'], '/picker.js': ['picker.js', 'text/javascript'],
};
const POLICY = [
  "default-src 'self'", "frame-ancestors 'none'",
  "img-src 'self' data: https://i.ytimg.com https://*.tiktokcdn.com https://*.tiktokcdn-us.com https://*.tiktokcdn-eu.com https://pbs.twimg.com https://*.cdninstagram.com https://*.fbcdn.net",
  'frame-src https://www.youtube-nocookie.com',
].join('; ');

async function readJson(req) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 50_000) throw new Error('too large'); }
  const data = JSON.parse(body || '{}');
  return data && typeof data === 'object' ? data : {};
}

const state = () => ({
  app: 'clipjar', folder: saveFolder(), theme: settings.theme, alert: settings.alert,
  jobs: jobs.map(({ path: _, joined, ...job }) => ({ ...job, joined: joined?.length })),
});

/** Each returns a reply, or throws an Error whose message is shown to the person. */
const ACTIONS = {
  convert(body) {
    const { links, bad } = readLinks(body.links);
    if (bad.length) throw new Error(`This isn’t a video link ClipJar knows: ${bad[0].slice(0, 80)}. It works with YouTube, TikTok, Instagram, X and Facebook.`);
    if (!links.length) throw new Error('Paste a video link first.');
    const { format, quality, shape = 'original' } = body;
    if (!QUALITIES[format]?.includes(quality) || !SHAPES.includes(shape)) throw new Error('Pick a format and quality.');
    const { clips, error } = readClips(body.clips);
    if (error) throw new Error(error);
    if (links.length > 1 && (clips.length > 1 || clips[0])) throw new Error('Start and end times work with one link at a time.');
    const added = links.flatMap(({ site, id, url }) => clips.map((clip) => ({
      id: randomUUID(), site, videoId: id, url, format, quality, clip, shape: format === 'mp4' ? shape : 'original',
      subtitles: format === 'mp4' && body.subtitles === true, name: links.length === 1 ? safeName(body.name) : '',
    })));
    checkRoom(added.length);
    addJobs(added);
    fillTitles(added.map((j) => j.id));
    return { added: added.length };
  },
  join(body) {
    const picked = (Array.isArray(body.ids) ? body.ids : []).map((id) => jobs.find((j) => j.id === id && j.status === 'done'));
    if (picked.length < 2 || picked.length > 50 || picked.includes(undefined)) throw new Error('Pick between 2 and 50 finished clips.');
    const { format, site, videoId, thumbnail } = picked[0];
    if (picked.some((j) => j.format !== format)) throw new Error('Join videos with videos, or sound with sound.');
    const gone = picked.find((j) => !fs.existsSync(j.path));
    if (gone) throw new Error(`${gone.file} has been moved or deleted, so it can’t be joined.`);
    checkRoom(1);
    const name = safeName(body.name) || 'Joined clips';
    addJobs([{ format, site, videoId, thumbnail, title: name, name, quality: QUALITIES[format][0], shape: 'original', joined: picked.map((j) => j.path) }]);
    return { added: 1 };
  },
  retry(body) {
    const job = jobs.find((j) => j.id === body.id && j.status === 'failed');
    if (job) {
      Object.assign(job, { status: 'queued', percent: 0, error: null, note: null });
      jobs.push(...jobs.splice(jobs.indexOf(job), 1));
      startNext();
    }
    return {};
  },
  cancel(body) {
    const targets = body.all ? jobs.filter(isPending).reverse() : jobs.filter((j) => j.id === body.id);
    targets.forEach(removeJob); // waiting ones first, so none starts as the running one stops
    return {};
  },
  forget(body) { // takes finished files off the list; the files themselves stay
    for (const job of jobs.filter((j) => j.status === 'done' && (body.all || j.id === body.id))) jobs.splice(jobs.indexOf(job), 1);
    saveHistory(jobs);
    return {};
  },
  show(body) {
    const job = jobs.find((j) => j.id === body.id && j.path);
    if (!job || !fs.existsSync(job.path)) throw new Error('That file has been moved or deleted.');
    spawn('explorer.exe', [`/select,"${job.path}"`], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore' }).unref();
    return {};
  },
  settings(body) {
    const changes = {};
    if (THEMES.includes(body.theme)) changes.theme = body.theme;
    if (typeof body.alert === 'boolean') changes.alert = body.alert;
    saveSettings(changes);
    return {};
  },
  async folder() {
    if (picking) throw new Error('The folder window is already open.');
    const folder = await pickFolder();
    if (!folder) return { folder: saveFolder() };
    try {
      const test = path.join(folder, `.clipjar-${randomUUID()}`);
      fs.writeFileSync(test, '');
      fs.rmSync(test);
    } catch { throw new Error(`ClipJar can’t save files in ${folder}. Choose another folder.`); }
    saveSettings({ folder });
    return { folder: saveFolder() };
  },
  update() {
    if (current || updating) throw new Error('Wait for the current task to finish first.');
    return update();
  },
};

function checkRoom(count) {
  if (jobs.filter(isPending).length + count > MAX_WAITING) throw new Error(`The queue holds up to ${MAX_WAITING} videos.`);
}

async function handle(req, res) {
  const send = (status, data) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  // Only this computer's own page may talk to the app, not other websites.
  const allowed = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
  if (!allowed.includes(req.headers.host)) return send(403, { error: 'Not allowed.' });
  const { origin } = req.headers;
  if (origin && !allowed.some((h) => origin === `http://${h}`)) return send(403, { error: 'Not allowed.' });

  const { pathname, searchParams } = new URL(req.url, ADDRESS);

  if (req.method === 'GET') {
    if (FILES[pathname]) {
      const [file, type] = FILES[pathname];
      let content = fs.readFileSync(path.join(ROOT, 'public', file), 'utf8');
      if (pathname === '/') content = content.replace('data-theme="light"', `data-theme="${settings.theme}"`);
      res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache', 'referrer-policy': 'no-referrer', 'content-security-policy': POLICY });
      return res.end(content);
    }
    if (pathname === '/api/alive') return keepAlive(res);
    if (pathname === '/api/state') return send(200, state());
    if (pathname === '/api/lookup') {
      const text = searchParams.get('url');
      const link = parseLink(text), playlist = parsePlaylist(text);
      if (!link) return playlist ? send(200, { playlist }) : send(400, { error: 'Not a video link.' });
      const video = { site: link.site, videoId: link.id, url: link.url, ...(await lookUp(link)) };
      return send(200, { ...video, playlist, saved: alreadySaved(video.site, video.videoId) });
    }
    if (pathname === '/api/sample') {
      const link = parseLink(searchParams.get('url'));
      const file = link && await getSample(link);
      return file && fs.existsSync(file) ? sendVideo(req, res, file) : send(404, { error: 'No preview.' });
    }
    if (pathname === '/api/playlist') {
      const id = parsePlaylist(`https://www.youtube.com/playlist?list=${searchParams.get('id')}`);
      const list = id ? await readPlaylist(id) : { error: 'Not a playlist link.' };
      return send(list.error ? 400 : 200, list);
    }
  }

  const action = req.method === 'POST' && pathname.startsWith('/api/') && Object.hasOwn(ACTIONS, pathname.slice(5)) && ACTIONS[pathname.slice(5)];
  if (action) {
    if (!req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'Expected JSON.' });
    let body;
    try { body = await readJson(req); } catch { return send(400, { error: 'Bad request.' }); }
    try { return send(200, await action(body)); } catch (err) { return send(400, { error: err.message }); }
  }
  send(404, { error: 'Not found.' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{"error":"Something went wrong in the app."}');
  });
});

server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    const other = await fetch(`${ADDRESS}/api/state`).then((r) => r.json()).catch(() => null);
    if (other?.app === 'clipjar') { openPage(); return; } // already open
    console.error(`Port ${PORT} is being used by another program.`);
  } else console.error(err.message);
  process.exitCode = 1;
});

server.listen(PORT, '127.0.0.1', () => {
  fs.rmSync(WORK, { recursive: true, force: true }); // leftovers from an interrupted run
  console.log(`ClipJar is running at ${ADDRESS}\nFiles are saved to ${saveFolder()}`);
  openPage();
  quitUnlessPageOpens(60_000); // don't linger unseen if no window ever appears
});

for (const signal of ['SIGINT', 'SIGHUP', 'SIGTERM']) process.on(signal, quit);
