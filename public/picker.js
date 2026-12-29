// Plays the video in the link box and reports where playback is, so parts of it can be picked.

const YOUTUBE = 'https://www.youtube-nocookie.com';

/**
 * Puts a player in `box`. Calls onTime(seconds) as it plays and onFail() if it can't be played.
 * YouTube videos use YouTube's own player. Others play a small copy that ClipJar fetches.
 */
export function openPlayer(box, video, poster, { onTime, onFail }) {
  return video.site === 'youtube' ? openYouTube(box, video, onTime, onFail) : openSample(box, video, poster, onTime, onFail);
}

function openSample(box, video, poster, onTime, onFail) {
  const el = Object.assign(document.createElement('video'), { controls: true, preload: 'auto', src: `/api/sample?url=${encodeURIComponent(video.url)}` });
  if (poster) el.poster = poster;
  el.setAttribute('aria-label', `Preview of ${video.title}`);
  const tell = () => onTime(el.currentTime);
  el.addEventListener('timeupdate', tell);
  el.addEventListener('seeking', tell);
  let closed = false;
  el.addEventListener('error', () => { if (!closed) onFail(); });
  box.append(el);
  return { close() { closed = true; el.removeAttribute('src'); el.load(); el.remove(); } };
}

/** YouTube's player sends messages to the page around it, so none of its code has to run in this one. */
function openYouTube(box, video, onTime, onFail) {
  const frame = Object.assign(document.createElement('iframe'), {
    title: `Preview of ${video.title}`,
    allow: 'autoplay; encrypted-media; fullscreen',
    referrerPolicy: 'strict-origin-when-cross-origin', // YouTube refuses to play without this
    src: `${YOUTUBE}/embed/${video.videoId}?enablejsapi=1&playsinline=1&rel=0&origin=${encodeURIComponent(location.origin)}`,
  });
  const send = (message) => frame.contentWindow?.postMessage(JSON.stringify({ ...message, id: 1, channel: 'widget' }), YOUTUBE);
  let greeting;
  const listen = (event) => {
    if (event.source !== frame.contentWindow || event.origin !== YOUTUBE) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    clearInterval(greeting);
    if (message.event === 'onError') onFail();
    else if (Number.isFinite(message.info?.currentTime)) onTime(message.info.currentTime);
  };
  addEventListener('message', listen);
  frame.addEventListener('load', () => {
    clearInterval(greeting);
    greeting = setInterval(() => { // until the player answers
      send({ event: 'listening' });
      send({ event: 'command', func: 'addEventListener', args: ['onError'] });
    }, 300);
  });
  box.append(frame);
  return { close() { clearInterval(greeting); removeEventListener('message', listen); frame.remove(); } };
}
