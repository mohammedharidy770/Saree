# Saree (سريع)

**Download Anything. Simply.**

A fast, lightweight, dark-green media downloader built with React, Vite, TypeScript, Tailwind CSS, and an optional built-in Express server (`server.ts`) powered by `yt-dlp` and `ffmpeg`.

No login, no database, no API keys, and no required environment variables.

## Running Locally (Recommended for YouTube, SoundCloud, TikTok & Playlists)

Running Saree on your own computer uses your regular internet connection, so supported public sites (including YouTube, SoundCloud, TikTok, playlists, MP3 conversion, and direct media links) work directly without cloud-server bot checks.

Requirements: **Node.js 20+**, **Python 3**, and **FFmpeg** (optional, needed for MP3 conversion and merging HD video + audio).

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

For a production build:

```bash
npm run build
NODE_ENV=production npm start
```

## How Downloads Work

- **With `server.ts` (local or Node.js host)**: Analyzes URLs via `yt-dlp`, supports real format selection + MP3 (192 kbps) + playlists (up to 25 items), and delivers files in safe 4 MB chunks with live progress, speed, ETA, cancel, and automatic temp-file cleanup.
- **On GitHub Pages (static `dist/` only)**: GitHub Pages cannot run Node.js, Python, `yt-dlp`, or `ffmpeg`, so Saree automatically falls back to browser-only mode for direct media links (`.mp4`, `.webm`, `.mp3`, `.wav`, etc.) and `.m3u` / `.m3u8` / `.txt` lists.

## Cloud Hosting Note

When hosted on cloud/datacenter servers (such as preview containers), YouTube may block automated requests with a "Sign in to confirm you're not a bot" check. Saree does not bypass DRM, logins, or bot protections — running locally on your own device resolves this for public videos.
