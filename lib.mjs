// Small pure helpers, kept apart from the server so they can be tested.

const YOUTUBE = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const TIKTOK = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com']);
const INSTAGRAM = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com']);
const X = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const FACEBOOK = new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com']);

function toUrl(input) {
  const text = String(input ?? '').trim();
  if (!text) return null;
  try { return new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text); } catch { return null; }
}

/** The playlist ID in a YouTube link, or null. */
export function parsePlaylist(input) {
  const url = toUrl(input);
  const host = url?.hostname.toLowerCase();
  if (!YOUTUBE.has(host) && host !== 'youtu.be') return null;
  const id = url.searchParams.get('list') ?? '';
  return /^[\w-]{12,64}$/.test(id) ? id : null;
}

/**
 * Recognises a video link from a supported site. Returns { site, id, url } or null.
 * The url is rebuilt from the parts we recognise, so nothing else in the link is passed on.
 */
export function parseLink(input) {
  const url = toUrl(input);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (TIKTOK.has(host)) {
    const [user, kind, id] = parts;
    if (/^@[\w.-]*$/.test(user ?? '') && kind === 'video' && /^\d{5,25}$/.test(id ?? '')) return { site: 'tiktok', id, url: `https://www.tiktok.com/${user}/video/${id}` };
    if (user === 't' && /^\w{5,20}$/.test(kind ?? '')) return { site: 'tiktok', id: kind, url: `https://www.tiktok.com/t/${kind}/` };
    return null;
  }
  if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') { // links from the app's Share button
    return /^\w{5,20}$/.test(parts[0] ?? '') ? { site: 'tiktok', id: parts[0], url: `https://${host}/${parts[0]}/` } : null;
  }

  if (INSTAGRAM.has(host)) {
    const at = parts.findIndex((p) => ['p', 'reel', 'reels', 'tv'].includes(p));
    const code = parts[at + 1] ?? '';
    if (at < 0 || at > 1 || !/^[\w-]{5,40}$/.test(code)) return null;
    return { site: 'instagram', id: code, url: `https://www.instagram.com/${parts[at] === 'p' ? 'p' : 'reel'}/${code}/` };
  }
  if (X.has(host)) {
    const at = parts.indexOf('status');
    const post = parts[at + 1] ?? '';
    return at > 0 && /^\d{5,25}$/.test(post) ? { site: 'x', id: post, url: `https://x.com/i/status/${post}` } : null;
  }
  if (FACEBOOK.has(host)) {
    const v = url.searchParams.get('v') ?? '';
    if ((parts[0] === 'watch' || parts[0] === 'video.php') && /^\d{5,25}$/.test(v)) return { site: 'facebook', id: v, url: `https://www.facebook.com/watch/?v=${v}` };
    if (parts[0] === 'reel' && /^\d{5,25}$/.test(parts[1] ?? '')) return { site: 'facebook', id: parts[1], url: `https://www.facebook.com/reel/${parts[1]}` };
    if (parts[0] === 'share' && /^[vr]$/.test(parts[1] ?? '') && /^\w{5,30}$/.test(parts[2] ?? '')) return { site: 'facebook', id: parts[2], url: `https://www.facebook.com/share/${parts[1]}/${parts[2]}/` };
    if (/^[\w.-]+$/.test(parts[0] ?? '') && parts[1] === 'videos' && /^\d{5,25}$/.test(parts.at(-1))) return { site: 'facebook', id: parts.at(-1), url: `https://www.facebook.com/${parts[0]}/videos/${parts.at(-1)}/` };
    return null;
  }
  if (host === 'fb.watch') return /^[\w-]{5,30}$/.test(parts[0] ?? '') ? { site: 'facebook', id: parts[0], url: `https://fb.watch/${parts[0]}/` } : null;

  let id = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') id = parts[0];
  else if (YOUTUBE.has(host)) {
    if (parts[0] === 'watch') id = url.searchParams.get('v');
    else if (['shorts', 'live', 'embed', 'v'].includes(parts[0])) id = parts[1];
  }
  return /^[\w-]{11}$/.test(id ?? '') ? { site: 'youtube', id, url: `https://www.youtube.com/watch?v=${id}` } : null;
}

/** Splits pasted text into video links (repeats dropped) and anything that isn't one. */
export function readLinks(text) {
  const links = new Map(), bad = [];
  for (const word of String(text ?? '').split(/[\s,]+/).filter(Boolean)) {
    const link = parseLink(word);
    if (link) links.set(link.url, link); else bad.push(word);
  }
  return { links: [...links.values()], bad };
}

export const QUALITIES = {
  mp4: ['best', '1080', '720', '480', '360'],
  mp3: ['320', '192', '128'],
};
export const SHAPES = ['original', 'vertical', 'vertical-left', 'vertical-right'];

/** Format-specific yt-dlp arguments. */
export function formatArgs(format, quality, site = 'youtube') {
  const tiktok = site === 'tiktok';
  if (format === 'mp3') {
    // TikTok's separate audio is the background song, which isn't always what the video sounds like.
    return ['-f', tiktok ? 'b' : 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', `${quality}K`,
      '--embed-metadata', '--embed-thumbnail', '--convert-thumbnails', 'jpg'];
  }
  // Prefer H.264 + AAC at the chosen size: it plays everywhere.
  const res = quality === 'best' ? 'res' : `res:${quality}`;
  // Other sites' largest size is often H.265, which many Windows PCs can't play, so only "best" goes for it.
  // Facebook has no H.264 worth picking, so it goes by size and gets converted afterwards.
  const order = !['youtube', 'facebook'].includes(site) && quality !== 'best' ? `vcodec:h264,${res}` : `${res},vcodec:h264`;
  return ['-f', tiktok ? 'b' : 'bv*+ba/b', '-S', `${order},acodec:aac`,
    '--merge-output-format', 'mp4', '--remux-video', 'mp4', '--embed-metadata'];
}

/**
 * Arguments for keeping only part of the video. The part is always re-encoded: copying it
 * as is starts at the nearest earlier point the file allows, which can be the very beginning.
 */
export function clipArgs(format, site, { start, end }) {
  const hasPicture = format === 'mp4' || site === 'tiktok';
  return ['--download-sections', `*${start}-${end ?? 'inf'}`, '--force-keyframes-at-cuts',
    '--downloader-args', `ffmpeg_o:${hasPicture ? '-preset veryfast -crf 18 ' : ''}-b:a 256k`];
}

/** MP4s download as picture, then sound. Blend both into one 0-100 figure. */
export function overallPercent(format, isAudioOnly, percent) {
  const p = Math.min(100, Math.max(0, percent)) / 100;
  if (format === 'mp3') return p * 85;
  return isAudioOnly ? 85 + p * 10 : p * 85;
}

/** Turns yt-dlp's error output into something a person can act on. */
export function explainError(stderr) {
  const line = String(stderr).split(/\r?\n/).filter((l) => l.startsWith('ERROR:')).pop() ?? '';
  const has = (re) => re.test(line);
  if (has(/\[Instagram\]/i) && has(/log ?in|rate.limit|empty media|cookies|not available/i)) return 'Instagram wants a sign-in for this one, which this app doesn’t use. It may be private, or Instagram may be limiting you for now.';
  if (has(/\[(facebook|generic)\b.*(log.?in|No video found|Unsupported URL|Cannot parse)/i)) return 'Couldn’t get this video. It may be private or need a Facebook sign-in, which this app doesn’t use.';
  if (has(/\[twitter/i) && has(/No video/i)) return 'There’s no video in this X post.';
  if (has(/\[twitter/i) && has(/authenti|log.?in|NSFW|protected/i)) return 'This X post needs a sign-in, which this app doesn’t use.';
  if (has(/IP address is blocked/i)) return 'TikTok won’t show this video here. It may be private, removed or blocked in your country.';
  if (has(/\[TikTok\].*(log ?in|private|cookies)/i)) return 'This TikTok needs a signed-in account, which this app doesn’t use.';
  if (has(/private video/i)) return 'This video is private, so it can’t be converted.';
  if (has(/confirm your age|age.restricted/i)) return 'This video is age-restricted and needs a signed-in account, which this app doesn’t use.';
  if (has(/not a bot/i)) return 'YouTube is asking for a sign-in from this network. Wait a while, or try a different connection.';
  if (has(/members.only|join this channel/i)) return 'This video is for channel members only.';
  if (has(/country|region/i)) return 'This video isn’t available in your country.';
  if (has(/Requested format is not available/i)) return 'There’s nothing to save in that format. The video may have no sound, or the post may be photos only.';
  if (has(/DRM/)) return 'This video is copy-protected, so it can’t be converted.';
  if (has(/premieres in|will begin|live event/i)) return 'This video hasn’t aired yet. Try again once it’s finished.';
  if (has(/unavailable|been removed|terminated/i)) return 'This video is unavailable. Check that the link still opens in your browser.';
  if (has(/getaddrinfo|timed out|connection|resolve/i)) return 'Couldn’t reach the site. Check your internet connection and try again.';
  if (has(/No space left/i)) return 'Your disk is full. Free up some space and try again.';
  const detail = line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?([\w-]{11}:\s*)?/, '').slice(0, 200);
  return `The conversion failed. These sites change often, so try “Update downloader” below, then convert again.${detail ? ` Details: ${detail}` : ''}`;
}

/** Reads "90", "1:30" or "1:02:03" (seconds may have decimals). Blank gives null, nonsense gives NaN. */
export function parseTime(input) {
  const text = String(input ?? '').trim();
  if (!text) return null;
  if (!/^(\d+:){0,2}\d+(\.\d+)?$/.test(text)) return NaN;
  const parts = text.split(':').map(Number);
  if (parts.slice(1).some((n) => n >= 60)) return NaN;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

/** Checks a start/end pair. Returns { clip } (null for the whole video) or { error }. */
export function readClip(startText, endText) {
  const start = parseTime(startText), end = parseTime(endText);
  if (Number.isNaN(start) || Number.isNaN(end)) return { error: 'Write times like 1:30 or 1:02:03.' };
  if (end !== null && end <= (start ?? 0)) return { error: 'The end time needs to be after the start time.' };
  if (!start && end === null) return { clip: null };
  return { clip: { start: start ?? 0, end } };
}

/** Time as it appears in a file name, where ":" isn't allowed: 1h02m03s, 1m30s, 5s. */
export function fileTime(seconds) {
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60;
  const s = String(Number((seconds % 60).toFixed(2)));
  const two = (v) => (v.split('.')[0].length < 2 ? '0' + v : v);
  if (h) return `${h}h${two(String(m))}m${two(s)}s`;
  return m ? `${m}m${two(s)}s` : `${s}s`;
}

/** Checks every start/end pair. Returns { clips } ([null] means the whole video) or { error }. */
export function readClips(pairs) {
  if (!Array.isArray(pairs) || !pairs.length) return { clips: [null] };
  if (pairs.length > 50) return { error: 'Pick up to 50 parts at a time.' };
  const clips = [];
  for (const pair of pairs) {
    const { clip, error } = readClip(pair?.start, pair?.end);
    if (error) return { error };
    clips.push(clip);
  }
  return { clips };
}

/** Makes text safe to use as a Windows file name. Returns '' if nothing usable is left. */
export function safeName(text) {
  let name = String(text ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  name = [...name].slice(0, 120).join('').replace(/[. ]+$/, '');
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `_${name}` : name;
}

const srtTime = (s) => {
  const ms = Math.round(s * 1000), two = (n) => String(Math.floor(n)).padStart(2, '0');
  return `${two(ms / 3600000)}:${two((ms / 60000) % 60)}:${two((ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`;
};

/** Keeps the subtitles that fall inside a clip and moves them to match it. */
export function shiftSubtitles(srt, { start, end }) {
  const seconds = (t) => { const [h, m, s] = t.replace(',', '.').split(':').map(Number); return h * 3600 + m * 60 + s; };
  const out = [];
  for (const block of String(srt).replace(/^\uFEFF/, '').split(/\r?\n\r?\n+/)) {
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((l) => l.includes('-->'));
    const time = lines[at]?.match(/(\d+:\d+:\d+[,.]\d+)\s*-->\s*(\d+:\d+:\d+[,.]\d+)/);
    if (!time) continue;
    const from = Math.max(seconds(time[1]), start), to = Math.min(seconds(time[2]), end ?? Infinity);
    if (to <= from) continue;
    out.push(`${out.length + 1}\n${srtTime(from - start)} --> ${srtTime(to - start)}\n${lines.slice(at + 1).join('\n').trimEnd()}\n`);
  }
  return out.join('\n');
}

/** ffmpeg filter that cuts a 9:16 frame out of the middle, left or right of the picture. */
export function cropFilter(shape) {
  const x = { vertical: '(iw-ow)/2', 'vertical-left': '0', 'vertical-right': 'iw-ow' }[shape];
  return `crop=w='trunc(min(iw,ih*9/16)/2)*2':h='trunc(min(ih,iw*16/9)/2)*2':x='${x}':y='(ih-oh)/2',setsar=1`;
}

/** ffmpeg arguments that join files one after another, all fitted to the first one's frame. */
export function joinArgs(inputs, format, output) {
  const args = inputs.flatMap(({ path }) => ['-i', path]);
  const sound = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
  const chains = [];
  if (format === 'mp3') {
    inputs.forEach((_, i) => chains.push(`[${i}:a:0]${sound}[a${i}]`));
    chains.push(`${inputs.map((_, i) => `[a${i}]`).join('')}concat=n=${inputs.length}:v=0:a=1[a]`);
    return [...args, '-filter_complex', chains.join(';'), '-map', '[a]', '-c:a', 'libmp3lame', '-b:a', '320k', output];
  }
  const w = Math.max(2, Math.floor(inputs[0].width / 2) * 2), h = Math.max(2, Math.floor(inputs[0].height / 2) * 2);
  const fps = Math.min(60, Math.max(10, inputs[0].fps || 30));
  inputs.forEach(({ hasSound, duration }, i) => {
    chains.push(`[${i}:v:0]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[v${i}]`);
    chains.push(hasSound ? `[${i}:a:0]${sound}[a${i}]` : `anullsrc=r=48000:cl=stereo,atrim=duration=${duration},${sound}[a${i}]`);
  });
  chains.push(`${inputs.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${inputs.length}:v=1:a=1[v][a]`);
  return [...args, '-filter_complex', chains.join(';'), '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output];
}
