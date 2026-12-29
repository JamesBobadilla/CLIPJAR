import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLink, overallPercent, explainError, formatArgs, parseTime, readClip, fileTime, readLinks, clipArgs, parsePlaylist, readClips, safeName, shiftSubtitles, cropFilter, joinArgs } from './lib.mjs';

test('accepts the usual YouTube link shapes', () => {
  for (const link of [
    'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    'https://www.youtube.com/watch?list=PL123&v=jNQXAC9IVRw&t=4s',
    'youtube.com/watch?v=jNQXAC9IVRw',
    'https://youtu.be/jNQXAC9IVRw?si=abc',
    'https://m.youtube.com/shorts/jNQXAC9IVRw',
    'https://music.youtube.com/watch?v=jNQXAC9IVRw',
    '  https://www.youtube.com/live/jNQXAC9IVRw  ',
  ]) assert.equal(parseLink(link)?.url, 'https://www.youtube.com/watch?v=jNQXAC9IVRw', link);
});

test('rejects anything else', () => {
  for (const link of ['', null, 'hello', '--exec calc', 'https://vimeo.com/123',
    'https://youtube.com.evil.test/watch?v=jNQXAC9IVRw', 'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/watch?v=short', 'file:///c:/x']) assert.equal(parseLink(link), null, String(link));
});

test('progress never runs backwards from picture to sound', () => {
  assert.ok(overallPercent('mp4', true, 0) >= overallPercent('mp4', false, 100));
  assert.ok(overallPercent('mp3', true, 150) <= 100);
});

test('explains common errors', () => {
  assert.match(explainError('ERROR: [youtube] jNQXAC9IVRw: Private video. Sign in'), /private/);
  assert.match(explainError('ERROR: [youtube] jNQXAC9IVRw: weird thing'), /Update downloader.*weird thing/);
});

test('quality reaches the downloader', () => {
  assert.ok(formatArgs('mp3', '192').includes('192K'));
  assert.ok(formatArgs('mp4', '720').some((a) => a.startsWith('res:720,')));
});

test('reads times', () => {
  assert.equal(parseTime('90'), 90);
  assert.equal(parseTime(' 1:30 '), 90);
  assert.equal(parseTime('1:02:03.5'), 3723.5);
  assert.equal(parseTime(''), null);
  for (const bad of ['abc', '1:75', '-5', '1:2:3:4', '1:', '*1-2', '1e3']) assert.ok(Number.isNaN(parseTime(bad)), bad);
});

test('checks a start and end pair', () => {
  assert.deepEqual(readClip('', ''), { clip: null });
  assert.deepEqual(readClip('0:00', ''), { clip: null });
  assert.deepEqual(readClip('1:30', '1:45'), { clip: { start: 90, end: 105 } });
  assert.deepEqual(readClip('', '10'), { clip: { start: 0, end: 10 } });
  assert.deepEqual(readClip('10', ''), { clip: { start: 10, end: null } });
  assert.match(readClip('20', '10').error, /after/);
  assert.match(readClip('', '0').error, /after/);
  assert.match(readClip('x', '').error, /1:30/);
});

test('writes times for file names', () => {
  assert.equal(fileTime(5), '5s');
  assert.equal(fileTime(90), '1m30s');
  assert.equal(fileTime(3723.5), '1h02m03.5s');
  assert.equal(fileTime(65), '1m05s');
});

test('accepts TikTok links and drops tracking', () => {
  assert.deepEqual(parseLink('https://www.tiktok.com/@scout2015/video/6718335390845095173?is_from_webapp=1&sender_device=pc'),
    { site: 'tiktok', id: '6718335390845095173', url: 'https://www.tiktok.com/@scout2015/video/6718335390845095173' });
  assert.equal(parseLink('vm.tiktok.com/ZMabc1234/').url, 'https://vm.tiktok.com/ZMabc1234/');
  assert.equal(parseLink('https://vt.tiktok.com/ZSabc1234').url, 'https://vt.tiktok.com/ZSabc1234/');
  assert.equal(parseLink('https://www.tiktok.com/t/ZTabc1234/').url, 'https://www.tiktok.com/t/ZTabc1234/');
  for (const link of ['https://www.tiktok.com/@scout2015', 'https://www.tiktok.com/@a/photo/6718335390845095173',
    'https://tiktok.com.evil.test/@a/video/6718335390845095173', 'https://vm.tiktok.com/']) assert.equal(parseLink(link), null, link);
});

test('TikTok keeps the video\'s own sound and a playable format', () => {
  assert.equal(formatArgs('mp3', '320', 'tiktok')[1], 'b');
  assert.ok(formatArgs('mp4', '1080', 'tiktok').some((a) => a.startsWith('vcodec:h264,res:1080')));
  assert.ok(formatArgs('mp4', '720', 'facebook').some((a) => a.startsWith('res:720,')));
  assert.ok(formatArgs('mp4', 'best', 'tiktok').some((a) => a.startsWith('res,vcodec:h264')));
});

test('reads several links at once', () => {
  const { links, bad } = readLinks('https://youtu.be/jNQXAC9IVRw\r\n\n https://vm.tiktok.com/ZMabc1234/, youtube.com/watch?v=jNQXAC9IVRw nope');
  assert.deepEqual(links.map((l) => l.site), ['youtube', 'tiktok']);
  assert.deepEqual(bad, ['nope']);
  assert.deepEqual(readLinks('  '), { links: [], bad: [] });
});

test('clips are always cut exactly, for sound as well as video', () => {
  for (const format of ['mp3', 'mp4']) for (const site of ['youtube', 'tiktok']) {
    const args = clipArgs(format, site, { start: 5, end: 8 });
    assert.ok(args.includes('*5-8') && args.includes('--force-keyframes-at-cuts'), format + site);
  }
});

test('accepts Instagram, X and Facebook links', () => {
  const url = (link) => parseLink(link)?.url;
  assert.equal(url('https://www.instagram.com/reel/Chunk8-jurw/?igsh=abc'), 'https://www.instagram.com/reel/Chunk8-jurw/');
  assert.equal(url('https://www.instagram.com/someone/p/aye83DjauH/'), 'https://www.instagram.com/p/aye83DjauH/');
  assert.equal(url('https://twitter.com/captainamerica/status/719944021058060289?s=20'), 'https://x.com/i/status/719944021058060289');
  assert.equal(url('https://www.facebook.com/watch/?v=10155529876156509'), 'https://www.facebook.com/watch/?v=10155529876156509');
  assert.equal(url('https://www.facebook.com/cnn/videos/some-title/10155529876156509/'), 'https://www.facebook.com/cnn/videos/10155529876156509/');
  assert.equal(url('https://fb.watch/abcDEF123/'), 'https://fb.watch/abcDEF123/');
  for (const bad of ['https://www.instagram.com/someone/', 'https://x.com/someone', 'https://www.facebook.com/someone', 'https://notx.com/a/status/719944021058060289']) assert.equal(parseLink(bad), null, bad);
});

test('finds playlists', () => {
  assert.equal(parsePlaylist('https://www.youtube.com/playlist?list=PLBB231211A4F62143'), 'PLBB231211A4F62143');
  assert.equal(parsePlaylist('https://www.youtube.com/watch?v=jNQXAC9IVRw&list=PLBB231211A4F62143'), 'PLBB231211A4F62143');
  assert.equal(parsePlaylist('https://youtu.be/jNQXAC9IVRw'), null);
  assert.equal(parsePlaylist('https://evil.test/?list=PLBB231211A4F62143'), null);
});

test('reads several parts', () => {
  assert.deepEqual(readClips(undefined), { clips: [null] });
  assert.deepEqual(readClips([{ start: '1', end: '2' }, { start: '0:05', end: '' }]).clips, [{ start: 1, end: 2 }, { start: 5, end: null }]);
  assert.ok(readClips([{ start: '5', end: '2' }]).error);
  assert.ok(readClips([{ start: { a: 1 }, end: [] }]).error);
});

test('makes safe file names', () => {
  assert.equal(safeName('My clip: part 1/2?'), 'My clip part 1 2');
  assert.equal(safeName('..\\..\\evil'), '.. .. evil');
  assert.equal(safeName('CON'), '_CON');
  assert.equal(safeName(' ... '), '');
  assert.ok(safeName('😀'.repeat(300)).length <= 240);
});

test('moves subtitles to match a clip', () => {
  const srt = '1\r\n00:00:01,000 --> 00:00:03,000\r\nbefore\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,500\r\nacross\r\n\r\n3\r\n00:00:07,000 --> 00:00:12,000\r\ninside\r\nline two\r\n';
  assert.equal(shiftSubtitles(srt, { start: 5, end: 10 }), '1\n00:00:00,000 --> 00:00:01,500\nacross\n\n2\n00:00:02,000 --> 00:00:05,000\ninside\nline two\n');
  assert.equal(shiftSubtitles(srt, { start: 60, end: null }), '');
});

test('joins fit the first clip and fill in missing sound', () => {
  const args = joinArgs([{ path: 'a', width: 1081, height: 1920, fps: 30, hasSound: true, duration: 3 }, { path: 'b', hasSound: false, duration: 2 }], 'mp4', 'o.mp4');
  const filter = args[args.indexOf('-filter_complex') + 1];
  assert.match(filter, /scale=1080:1920/);
  assert.match(filter, /anullsrc.*atrim=duration=2/);
  assert.match(cropFilter('vertical-left'), /x='0'/);
});
