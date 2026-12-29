import { openPlayer } from './picker.js';

const $ = (id) => document.getElementById(id);
const QUALITY = {
  mp4: [['1080', '1080p'], ['best', 'Highest available'], ['720', '720p'], ['480', '480p'], ['360', '360p']],
  mp3: [['320', '320 kbps'], ['192', '192 kbps'], ['128', '128 kbps']],
};
const SITE = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', x: 'X', facebook: 'Facebook' };

let jobs = [];         // everything the app knows about, oldest first
let polling = false;
let preview = null;    // the video whose link is in the box
let player = null;     // its player, if the site allows one
let now = 0;           // where that player is, in seconds
let looking = false;   // its details are on their way
let lookup = 0;
let parts = [];        // extra parts to save from it: { start, end } as typed
const chosen = {};     // remembers the quality picked for each format
const rows = new Map(); // job id -> its row in the queue

/* ---------- Small helpers ---------- */

const format = () => document.querySelector('[name=format]:checked').value;
const links = () => [...new Set($('url').value.split(/[\s,]+/).filter(Boolean))];
const isPending = (job) => job.status === 'queued' || job.status === 'running';
const nameOf = (job) => job.name || job.title || (job.url ?? '').replace(/^https:\/\/(www\.)?|\/$/g, '');
const poster = (video) => video.site === 'youtube' ? `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg` : video.thumbnail;
const element = (tag, props = {}, ...children) => { const el = Object.assign(document.createElement(tag), props); el.append(...children); return el; };
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('The app has stopped. Close this window and open ClipJar again.'); }
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error ?? 'Something went wrong.');
  return data;
}

function say(text, isError = false) {
  setText($('message'), text);
  $('message').classList.toggle('error', isError);
}
const complain = (err) => say(err.message, true);

/** 90 -> "1:30", 3723 -> "1:02:03" */
function clock(seconds) {
  const tenths = Math.round(seconds * 10) / 10;
  const h = Math.floor(tenths / 3600), m = Math.floor(tenths / 60) % 60;
  const s = String(Number((tenths % 60).toFixed(1)));
  const two = (v) => (String(v).split('.')[0].length < 2 ? `0${v}` : v);
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
const size = (bytes) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`;
const timeLeft = (s) => s >= 60 ? `about ${Math.round(s / 60)} min left` : `${s} sec left`;
const partText = ({ start, end }) => `${start || '0:00'} to ${end || 'the end'}`;

function describe(job) {
  if (job.status === 'failed') return job.error;
  if (job.status === 'running') return job.percent ? `${job.step}, ${Math.floor(job.percent)}%${job.eta ? `, ${timeLeft(job.eta)}` : ''}` : `${job.step}…`;
  const bits = [job.joined ? `${job.joined} clips joined` : QUALITY[job.format].find(([value]) => value === job.quality)?.[1]];
  if (job.clip) bits.push(job.clip.end === null ? `from ${clock(job.clip.start)}` : `${clock(job.clip.start)} to ${clock(job.clip.end)}`);
  if (job.shape && job.shape !== 'original') bits.push('vertical');
  if (job.size) bits.push(size(job.size));
  if (job.note) bits.push(job.note);
  return bits.filter(Boolean).join(', ');
}

/* ---------- Left side: the video in the link box ---------- */

function closePlayer() { player?.close(); player = null; now = 0; }

function showPreview() {
  const image = preview && poster(preview);
  const many = links().length > 1;
  $('player').classList.toggle('tall', Boolean(preview) && preview.site !== 'youtube');
  $('hint').hidden = Boolean(preview);
  setText($('hint'), many ? `${links().length} videos ready to convert` : looking ? 'Finding the video…' : 'Paste a link to start');
  $('poster').hidden = !image || Boolean(player);
  if (image && $('poster').getAttribute('src') !== image) $('poster').src = image;
  $('details').hidden = !preview;
  setText($('title'), preview?.title ?? '');
  setText($('channel'), preview ? [preview.channel, SITE[preview.site]].filter(Boolean).join(' on ') : '');
  $('name').placeholder = preview?.title ?? '';
  $('mark-start').hidden = $('mark-end').hidden = !player;
  showNow();
  showParts();

  const notes = [];
  if (many) notes.push('To save part of a video or rename it, add its link on its own.');
  if (preview?.saved?.length) notes.push(`You’ve already saved this: ${preview.saved.at(-1)}${preview.saved.length > 1 ? ` and ${preview.saved.length - 1} more` : ''}.`);
  $('see-playlist').hidden = !preview?.playlist;
  if (preview?.playlist) notes.push('This video is in a playlist.');
  setText($('found-text'), notes.join(' '));
  $('found').hidden = !notes.length;
}

function showNow() {
  setText($('mark-start'), `Start here (${clock(now)})`);
  setText($('mark-end'), `End here (${clock(now)})`);
}

function showParts() {
  $('parts').hidden = !parts.length;
  $('parts').replaceChildren(...parts.map((part, index) => {
    const button = element('button', { type: 'button', textContent: `${partText(part)}  ×` });
    button.setAttribute('aria-label', `Remove part ${partText(part)}`);
    button.onclick = () => { parts.splice(index, 1); showParts(); };
    return element('li', {}, button);
  }));
  setText($('part-hint'), parts.length ? 'Each part is saved as its own file.'
    : player ? 'Play the video and press the buttons to mark a part, or leave blank for the whole video.'
      : 'Type times like 1:30, or leave blank for the whole video.');
}

function openPreview(video) {
  closePlayer();
  preview = video;
  player = openPlayer($('player'), video, poster(video), {
    onTime(time) { now = time; showNow(); },
    onFail() { closePlayer(); showPreview(); setText($('part-hint'), 'This video can’t be played here, but you can still convert it. Type times like 1:30 to save a part.'); },
  });
  showPreview();
}

function clearPreview() {
  closePlayer();
  preview = null;
  looking = false;
  parts = [];
  $('start').value = $('end').value = $('name').value = '';
}

async function readLink() {
  const mine = ++lookup;
  clearPreview();
  say('');
  looking = links().length === 1;
  showPreview();
  if (!looking) return;
  try {
    const found = await api(`lookup?url=${encodeURIComponent(links()[0])}`);
    if (mine !== lookup) return;
    looking = false;
    if (found.videoId) openPreview({ ...found, title: found.title || 'Untitled video' });
    else { showPreview(); openPlaylist(found.playlist); }
  } catch { // Not a full link yet; Convert explains if it still isn't.
    if (mine === lookup) { looking = false; showPreview(); }
  }
}

function resetLink() {
  clearTimeout(typing);
  lookup++;
  $('url').value = '';
  clearPreview();
  showPreview();
}

let typing;
$('url').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(readLink, 250); });
$('url').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('form').requestSubmit(); }
});
$('paste').addEventListener('click', async () => {
  let text;
  try { text = (await navigator.clipboard.readText()).trim(); } catch { say('ClipJar isn’t allowed to read what you copied. Click the box and press Ctrl+V instead.', true); $('url').focus(); return; }
  if (!text) { say('There’s no copied link to paste.', true); return; }
  $('url').value = [$('url').value.trim(), text].filter(Boolean).join('\n');
  $('url').focus();
  clearTimeout(typing);
  readLink();
});
$('mark-start').addEventListener('click', () => { $('start').value = clock(now); });
$('mark-end').addEventListener('click', () => { $('end').value = clock(now); });
$('add-part').addEventListener('click', () => {
  if (!$('start').value.trim() && !$('end').value.trim()) { say('Set a start or end time first.', true); return; }
  parts.push({ start: $('start').value.trim(), end: $('end').value.trim() });
  $('start').value = $('end').value = '';
  say('');
  showParts();
});
$('start').addEventListener('keydown', submitOnEnter);
$('end').addEventListener('keydown', submitOnEnter);
$('name').addEventListener('keydown', submitOnEnter);
function submitOnEnter(event) { if (event.key === 'Enter' && !event.isComposing) $('form').requestSubmit(); }

/* ---------- Options and converting ---------- */

function showFormat() {
  const f = format();
  $('quality').replaceChildren(...QUALITY[f].map(([value, text]) => new Option(text, value)));
  $('quality').value = chosen[f] ?? QUALITY[f][0][0];
  $('shape').hidden = $('subtitles-option').hidden = f !== 'mp4';
}
for (const radio of document.getElementsByName('format')) radio.addEventListener('change', showFormat);
$('quality').addEventListener('change', () => { chosen[format()] = $('quality').value; });

const options = () => ({ format: format(), quality: $('quality').value, shape: $('shape').value, subtitles: $('subtitles').checked });

let adding = false;
async function add(body) {
  if (adding) return false;
  adding = true;
  try {
    const waiting = jobs.some(isPending);
    const { added } = await api('convert', { ...options(), ...body });
    say(added > 1 ? `Added ${added} videos to the queue.` : waiting ? 'Added to the queue.' : '');
    await refresh();
    return true;
  } finally { adding = false; }
}

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!links().length) { say('Paste a video link first.', true); $('url').focus(); return; }
  const body = { links: $('url').value };
  if (links().length === 1) {
    if (/[?&]list=/.test(body.links) && !/[?&]v=|youtu\.be\/[\w-]{11}/.test(body.links)) { readLink(); return; } // a playlist: ask which videos
    const typed = { start: $('start').value, end: $('end').value };
    body.clips = typed.start.trim() || typed.end.trim() ? [...parts, typed] : [...parts];
    body.name = $('name').value;
  }
  try { if (await add(body)) { resetLink(); $('url').focus(); } } catch (err) { complain(err); }
});

/* ---------- Right side: queue and finished files ---------- */

/** One video in a list: thumbnail, title, details and buttons. */
function makeRow(job) {
  const row = { badge: element('span'), name: element('strong'), info: element('small'), buttons: element('div', { className: 'buttons' }), bar: element('progress', { max: 100, hidden: true }), img: element('img', { alt: '', hidden: true }) };
  row.img.onerror = () => { row.img.hidden = true; };
  row.li = element('li', {}, element('div', { className: 'thumb' }, row.img, row.badge, row.bar), row.name, row.info, row.buttons);
  row.badge.textContent = job.format.toUpperCase();
  showThumb(row, job);
  return row;
}

/** Some thumbnails arrive a little after the row does. */
function showThumb(row, job) {
  const image = poster(job);
  if (image && row.img.getAttribute('src') !== image) { row.img.src = image; row.img.hidden = false; }
}

function rowButton(text, job, action) {
  const button = element('button', { type: 'button', className: 'link', textContent: text });
  button.setAttribute('aria-label', `${text}: ${job.file ?? nameOf(job)}`);
  button.onclick = () => action().catch(complain);
  return button;
}
const send = (path, body) => api(path, body).then(refresh);

/** Rows are kept and updated in place, so buttons stay clickable while things change. */
function showQueue() {
  const shown = ['running', 'failed', 'queued'].flatMap((status) => jobs.filter((j) => j.status === status));
  for (const [id, row] of rows) if (!shown.some((j) => j.id === id)) { row.li.remove(); rows.delete(id); }
  shown.forEach((job, index) => {
    let row = rows.get(job.id);
    if (!row) rows.set(job.id, row = makeRow(job));
    showThumb(row, job);
    setText(row.name, nameOf(job));
    setText(row.info, describe(job));
    row.bar.hidden = job.status !== 'running';
    row.bar.value = job.percent;
    row.bar.setAttribute('aria-label', `Progress of ${nameOf(job)}`);
    row.li.classList.toggle('failed', job.status === 'failed');
    if (row.status !== job.status) {
      row.status = job.status;
      const cancel = () => send('cancel', { id: job.id });
      row.buttons.replaceChildren(...{
        running: () => [rowButton('Cancel', job, cancel)],
        queued: () => [rowButton('Remove', job, cancel)],
        failed: () => [rowButton('Try again', job, () => send('retry', { id: job.id })), rowButton('Dismiss', job, cancel)],
      }[job.status]());
    }
    if ($('waiting').children[index] !== row.li) $('waiting').insertBefore(row.li, $('waiting').children[index] ?? null);
  });
  $('queue').hidden = !shown.length;
  $('cancel-all').hidden = jobs.filter(isPending).length < 2;
}

let filesShown = '';
function showFiles() {
  const done = jobs.filter((j) => j.status === 'done').reverse();
  $('done').hidden = !done.length;
  $('open-join').hidden = done.length < 2;
  const key = done.map((j) => j.id).join();
  if (key === filesShown) return;
  filesShown = key;
  $('files').replaceChildren(...done.map((job) => {
    const row = makeRow(job);
    row.name.textContent = row.name.title = job.file;
    row.info.textContent = describe(job);
    row.buttons.append(rowButton('Show in folder', job, () => api('show', { id: job.id })), rowButton('Remove', job, () => send('forget', { id: job.id })));
    return row.li;
  }));
}

async function refresh() {
  const state = await api('state');
  const before = new Map(jobs.map((j) => [j.id, j.status]));
  jobs = state.jobs;
  setText($('folder'), state.folder);
  $('alert').checked = state.alert;
  $('theme').value = document.documentElement.dataset.theme = state.theme;
  setText($('go'), jobs.some(isPending) ? 'Add to queue' : 'Convert');
  $('update').disabled = jobs.some(isPending);
  showQueue();
  showFiles();
  $('empty').hidden = !$('queue').hidden || !$('done').hidden;
  for (const job of jobs) {
    if (!before.has(job.id) || before.get(job.id) === job.status) continue;
    if (job.status === 'done') say(`Saved ${job.file}`);
    if (job.status === 'failed') say(`Couldn’t convert ${nameOf(job)}. The queue shows why.`, true);
  }
  follow();
}

/** Keeps the window current while anything is waiting or running. */
function follow() {
  if (polling || !jobs.some(isPending)) return;
  polling = true;
  setTimeout(() => { polling = false; refresh().catch(complain); }, 500);
}

$('cancel-all').addEventListener('click', () => send('cancel', { all: true }).then(() => say('Queue cancelled.')).catch(complain));
$('clear').addEventListener('click', () => send('forget', { all: true }).then(() => say('List cleared. Your files are still in their folder.')).catch(complain));
$('change-folder').addEventListener('click', async () => {
  $('change-folder').disabled = true;
  try { setText($('folder'), (await api('folder', {})).folder); say(''); } catch (err) { complain(err); }
  $('change-folder').disabled = false;
});

/* ---------- Settings ---------- */

for (const dialog of document.querySelectorAll('dialog')) dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
$('open-settings').addEventListener('click', () => $('settings').showModal());
$('theme').addEventListener('change', () => {
  document.documentElement.dataset.theme = $('theme').value;
  api('settings', { theme: $('theme').value }).catch(complain);
});
$('alert').addEventListener('change', async () => {
  let on = $('alert').checked;
  if (on && await Notification.requestPermission() !== 'granted') {
    on = $('alert').checked = false;
    setText($('settings-message'), 'Windows notifications are blocked for ClipJar, so it can’t alert you.');
  } else setText($('settings-message'), on ? 'You’ll get a notification when the queue finishes and ClipJar isn’t in front.' : '');
  api('settings', { alert: on }).catch(complain);
});
$('update').addEventListener('click', async () => {
  $('update').disabled = true;
  setText($('settings-message'), 'Updating the downloader…');
  try { setText($('settings-message'), (await api('update', {})).message); } catch (err) { setText($('settings-message'), err.message); }
  $('update').disabled = jobs.some(isPending);
});

/* ---------- Playlists ---------- */

let playlistVideos = [];
let playlistAsked = 0;
const ticked = () => [...$('playlist-videos').querySelectorAll('input:checked')].map((box) => box.value);

async function openPlaylist(id) {
  const mine = ++playlistAsked;
  playlistVideos = [];
  setText($('playlist-title'), 'Playlist');
  setText($('playlist-note'), 'Reading the playlist…');
  $('playlist-videos').replaceChildren();
  countPlaylist();
  if (!$('playlist').open) $('playlist').showModal();
  try {
    const list = await api(`playlist?id=${encodeURIComponent(id)}`);
    if (mine !== playlistAsked) return;
    playlistVideos = list.videos;
    setText($('playlist-title'), list.title);
    setText($('playlist-note'), list.total > list.videos.length ? `Showing ${list.videos.length} of ${list.total} videos.` : '');
    $('playlist-videos').replaceChildren(...list.videos.map((video) => element('li', {}, element('label', {},
      element('input', { type: 'checkbox', value: video.videoId, checked: true }),
      element('div', { className: 'thumb' }, element('img', { src: `https://i.ytimg.com/vi/${video.videoId}/default.jpg`, alt: '', loading: 'lazy' })),
      element('strong', { textContent: video.title }),
      element('small', { textContent: video.duration ? clock(Math.round(video.duration)) : '' })))));
  } catch (err) { if (mine === playlistAsked) setText($('playlist-note'), err.message); }
  countPlaylist();
}

function countPlaylist() {
  const count = ticked().length;
  $('add-playlist').disabled = !count;
  setText($('add-playlist'), count === 1 ? 'Add 1 video' : `Add ${count || ''} videos`.replace('  ', ' '));
  $('playlist-all-option').hidden = !playlistVideos.length;
  $('playlist-all').checked = count > 0 && count === playlistVideos.length;
  $('playlist-all').indeterminate = count > 0 && count < playlistVideos.length;
}
$('see-playlist').addEventListener('click', () => openPlaylist(preview.playlist));
$('playlist-videos').addEventListener('change', countPlaylist);
$('playlist-all').addEventListener('change', () => {
  for (const box of $('playlist-videos').querySelectorAll('input')) box.checked = $('playlist-all').checked;
  countPlaylist();
});
$('playlist').addEventListener('close', () => { playlistAsked++; });
$('add-playlist').addEventListener('click', async () => {
  try {
    if (await add({ links: ticked().map((id) => `https://youtu.be/${id}`).join('\n') })) { $('playlist').close(); resetLink(); }
  } catch (err) { setText($('playlist-note'), err.message); }
});

/* ---------- Joining clips ---------- */

let order = []; // job ids, in the order they were clicked

function showJoin() {
  const first = jobs.find((j) => j.id === order[0]);
  for (const box of $('join-files').querySelectorAll('input')) {
    const at = order.indexOf(box.value);
    box.checked = at >= 0;
    box.disabled = Boolean(first) && jobs.find((j) => j.id === box.value)?.format !== first.format;
    setText(box.nextElementSibling, at >= 0 ? String(at + 1) : '');
  }
  $('start-join').disabled = order.length < 2;
  setText($('start-join'), order.length > 1 ? `Join ${order.length} clips` : 'Join');
}
$('open-join').addEventListener('click', () => {
  order = [];
  $('join-name').value = '';
  setText($('join-message'), '');
  $('join-files').replaceChildren(...jobs.filter((j) => j.status === 'done').reverse().map((job) => {
    const box = element('input', { type: 'checkbox', className: 'hidden', value: job.id });
    box.onchange = () => { order = box.checked ? [...order, job.id] : order.filter((id) => id !== job.id); showJoin(); };
    const img = element('img', { alt: '', src: poster(job) ?? '' });
    img.onerror = () => { img.hidden = true; };
    return element('li', {}, element('label', {}, box, element('span', { className: 'order' }), element('div', { className: 'thumb' }, img),
      element('strong', { textContent: job.file }), element('small', { textContent: job.format.toUpperCase() })));
  }));
  showJoin();
  $('join').showModal();
});
$('start-join').addEventListener('click', async () => {
  try {
    await api('join', { ids: order, name: $('join-name').value });
    $('join').close();
    await refresh();
  } catch (err) { setText($('join-message'), err.message); }
});

/* ---------- Starting up ---------- */

// Lets the app know this window is open, so it can quit when it closes. The app also uses it to say the queue is done.
const alive = new EventSource('/api/alive');
alive.addEventListener('finished', async (event) => {
  const { saved, failed } = JSON.parse(event.data);
  await refresh().catch(complain);
  if (!$('alert').checked || Notification.permission !== 'granted' || document.hasFocus() || !(saved + failed)) return;
  const body = [saved && `${saved} saved`, failed && `${failed} didn't work`].filter(Boolean).join(', ');
  new Notification('ClipJar is done', { body }).onclick = () => window.focus();
});
addEventListener('beforeunload', (event) => { if (jobs.some(isPending)) event.preventDefault(); });

showFormat();
showPreview();
refresh().catch(complain);
