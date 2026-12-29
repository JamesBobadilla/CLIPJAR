# CLIPJAR

A Windows app that saves online videos as MP4 or MP3. Paste a link from YouTube, TikTok, Instagram, X or Facebook, pick the part you want, and the file lands in your Downloads folder.

It runs on your own PC, without an account or an API key.

## What it can do

- **MP4 or MP3:** video from 360p up to the highest available, or sound at 128, 192 or 320 kbps.
- **Just the part you want:** play the video in the app and press **Start here** and **End here**, or type times like 1:30. You can save several parts of one video at once.
- **Playlists and queues:** tick the videos you want from a YouTube playlist, or paste several links. They convert one at a time.
- **Vertical 9:16:** keeps the middle, left or right of the picture.
- **Subtitles:** adds English and Filipino captions to the MP4 when the video has them.
- **Join clips:** puts finished files together in the order you click them.
- **Extras:** dark mode, a list of what you've converted, an alert when the queue is done, and a save folder of your choice.

## Set it up

You need Windows, [Node.js](https://nodejs.org) 22 or newer, and Microsoft Edge or Google Chrome.

1. On this page, click **Code**, then **Download ZIP**, and unzip it.
2. Make a folder named `bin` next to `server.mjs`, and put two free tools in it:
   - [`yt-dlp.exe`](https://github.com/yt-dlp/yt-dlp/releases/latest)
   - everything from the `bin` folder of [`ffmpeg-master-latest-win64-gpl-shared.zip`](https://github.com/yt-dlp/FFmpeg-Builds/releases/latest)
3. Open PowerShell in the folder and run:

```powershell
powershell -ExecutionPolicy Bypass -File desktop\install.ps1
```

This builds `ClipJar.exe`, copies the app to your user folder and puts a ClipJar icon on your desktop. You can delete the folder you downloaded after that.

## Good to know

- Only save videos you own or have permission to use.
- Private videos, and ones that need a sign-in, won't work. Instagram and Facebook fail the most.
- These sites change often. If videos stop converting, open **Settings** and press **Update downloader**.
- Saving part of a video runs at roughly 1.5 to 2 times playback speed, so long parts take a while.
- Outside YouTube, **Highest available** may give a file that some players can't open.
- The app only answers to your own PC, and your settings and list of converted files stay in its folder.

## What's inside

| File | What it does |
|---|---|
| [`server.mjs`](server.mjs) | Runs the queue and starts yt-dlp and ffmpeg |
| [`lib.mjs`](lib.mjs) | Reads links and times, and picks the settings for yt-dlp and ffmpeg |
| [`store.mjs`](store.mjs) | Keeps your settings and the list of converted files |
| [`public`](public) | The page you see, with the clip picker |
| [`desktop`](desktop) | The Windows launcher and the installer |

To run the tests, use `node --test`.

## Credits

ClipJar is built on two open-source projects. [yt-dlp](https://github.com/yt-dlp/yt-dlp) gets the videos, and [ffmpeg](https://ffmpeg.org) cuts, joins and converts them. Neither is included in this repo.

YouTube, TikTok, Instagram, X and Facebook belong to their owners. ClipJar has no connection to them.
