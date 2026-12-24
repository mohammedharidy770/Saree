import type { AnalyzedMedia } from '../types/media';

const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv', 'avi']);
const AUDIO_EXTS = new Set(['mp3', 'm4a', 'wav', 'ogg', 'flac', 'aac', 'opus', 'weba']);
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']);
const FILE_EXTS = new Set(['pdf', 'zip', 'tar', 'gz', '7z', 'doc', 'docx', 'csv', 'json']);
const PLAYLIST_EXTS = new Set(['m3u', 'm3u8']);

// GitHub Pages is static hosting: it cannot serve the Express /api/* routes.
// Skip backend requests there and use the browser-only analyzer instead.
function isStaticGitHubPages(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return host === 'github.io' || host.endsWith('.github.io');
}

const BACKEND_ONLY_HOSTS = [
  'youtube.com',
  'youtu.be',
  'vimeo.com',
  'tiktok.com',
  'instagram.com',
  'facebook.com',
  'fb.watch',
  'twitter.com',
  'x.com',
  'reddit.com',
  'twitch.tv',
  'dailymotion.com',
  'soundcloud.com',
  'spotify.com',
  'netflix.com',
  'disneyplus.com',
  'bilibili.com',
  'pinterest.com',
];

function extToMime(ext: string): string {
  const map: Record<string, string> = {
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    m4v: 'video/x-m4v',
    ogv: 'video/ogg',
    mkv: 'video/x-matroska',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    aac: 'audio/aac',
    opus: 'audio/opus',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    pdf: 'application/pdf',
    zip: 'application/zip',
  };
  return map[ext] || 'application/octet-stream';
}

function getKind(ext: string, mimeType: string): 'video' | 'audio' | 'image' | 'file' {
  if (mimeType.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
  if (mimeType.startsWith('audio/') || AUDIO_EXTS.has(ext)) return 'audio';
  if (mimeType.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
  return 'file';
}

function extractFileInfo(urlObj: URL): { fileName: string; title: string; ext: string } {
  const rawSegment = decodeURIComponent(urlObj.pathname.split('/').filter(Boolean).pop() || '');
  const cleanName = rawSegment.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  const dotIdx = cleanName.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < cleanName.length - 1) {
    const ext = cleanName.slice(dotIdx + 1).toLowerCase();
    if (/^[a-z0-9]{2,5}$/.test(ext)) {
      return {
        fileName: cleanName,
        title: cleanName.slice(0, dotIdx).replace(/[_-]+/g, ' ').trim() || cleanName,
        ext,
      };
    }
  }
  return {
    fileName: cleanName || 'media-file',
    title: cleanName ? cleanName.replace(/[_-]+/g, ' ').trim() : urlObj.hostname,
    ext: '',
  };
}

function isKnownBackendPlatform(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  return BACKEND_ONLY_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
}

function looksLikePlaylistUrl(urlObj: URL): boolean {
  const lower = urlObj.toString().toLowerCase();
  return (
    urlObj.searchParams.has('list') ||
    lower.includes('/playlist') ||
    lower.includes('/sets/') ||
    lower.includes('/album/')
  );
}

export interface ParsedPlaylistEntry {
  url: string;
  title?: string;
}

export function parseM3uContent(content: string, baseUrl?: string, limit = 30): ParsedPlaylistEntry[] {
  const lines = content.split(/\r?\n/);
  const entries: ParsedPlaylistEntry[] = [];
  const seen = new Set<string>();
  let pendingTitle: string | undefined;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const commaIdx = line.indexOf(',');
      if (commaIdx !== -1) {
        const title = line.slice(commaIdx + 1).trim();
        if (title) pendingTitle = title;
      }
      continue;
    }
    if (line.startsWith('#')) continue;

    let resolved: URL | null = null;
    try {
      const u = baseUrl ? new URL(line, baseUrl) : new URL(line);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        resolved = u;
      }
    } catch {
      resolved = null;
    }

    if (resolved) {
      const str = resolved.toString();
      if (!seen.has(str)) {
        seen.add(str);
        entries.push({ url: str, title: pendingTitle });
      }
    }
    pendingTitle = undefined;
    if (entries.length >= limit) break;
  }

  return entries;
}

function probeVideoElement(url: string, withCors: boolean): Promise<{
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  thumbnail: string | null;
}> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    if (withCors) video.crossOrigin = 'anonymous';

    let settled = false;
    const finish = (data: {
      durationSeconds: number | null;
      width: number | null;
      height: number | null;
      thumbnail: string | null;
    }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.src = '';
      video.load();
      resolve(data);
    };

    const timer = window.setTimeout(() => {
      finish({ durationSeconds: null, width: null, height: null, thumbnail: null });
    }, 6000);

    video.onloadedmetadata = () => {
      const durationSeconds = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      const width = video.videoWidth > 0 ? video.videoWidth : null;
      const height = video.videoHeight > 0 ? video.videoHeight : null;

      if (withCors && width && height) {
        try {
          video.currentTime = Math.min(1, (durationSeconds || 2) * 0.1);
          video.onseeked = () => {
            try {
              const canvas = document.createElement('canvas');
              const targetW = 480;
              const targetH = Math.round((height / width) * targetW);
              canvas.width = targetW;
              canvas.height = targetH;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.drawImage(video, 0, 0, targetW, targetH);
                finish({ durationSeconds, width, height, thumbnail: canvas.toDataURL('image/jpeg', 0.8) });
                return;
              }
            } catch {
              // CORS blocked frame capture
            }
            finish({ durationSeconds, width, height, thumbnail: null });
          };
          return;
        } catch {
          // ignore
        }
      }
      finish({ durationSeconds, width, height, thumbnail: null });
    };

    video.onerror = () => finish({ durationSeconds: null, width: null, height: null, thumbnail: null });
    video.src = url;
  });
}

function probeAudioDuration(url: string): Promise<number | null> {
  return new Promise((resolve) => {
    const audio = document.createElement('audio');
    audio.preload = 'metadata';
    let settled = false;
    const finish = (dur: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.src = '';
      audio.load();
      resolve(dur);
    };
    const timer = window.setTimeout(() => finish(null), 5000);
    audio.onloadedmetadata = () => {
      finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
    };
    audio.onerror = () => finish(null);
    audio.src = url;
  });
}

export function buildServerDownloadUrl(
  mediaUrl: string,
  formatId: string,
  fileName: string,
  ext: string,
  mode: 'attachment' | 'inline' = 'attachment'
): string {
  const params = new URLSearchParams({
    url: mediaUrl,
    formatId,
    fileName,
    ext: ext.toLowerCase(),
    mode,
  });
  return `./api/download?${params.toString()}`;
}

export async function analyzeMediaOrPlaylistUrl(
  rawInput: string,
  titleOverride?: string
): Promise<AnalyzedMedia[]> {
  let urlObj: URL;
  try {
    urlObj = new URL(rawInput.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported.');
  }

  const normalizedUrl = urlObj.toString();
  const source = urlObj.hostname.replace(/^www\./i, '');
  const { ext } = extractFileInfo(urlObj);

  // Try the real backend extractor first (supports SoundCloud, YouTube, TikTok, playlists, and CORS-blocked direct files)
  if (!PLAYLIST_EXTS.has(ext) && !isStaticGitHubPages()) {
    try {
      const apiRes = await fetch('./api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: normalizedUrl }),
        signal: AbortSignal.timeout(30000),
      });
      if (apiRes.ok) {
        const data = (await apiRes.json()) as { items?: AnalyzedMedia[] };
        if (Array.isArray(data.items) && data.items.length > 0) {
          return data.items;
        }
      } else if (apiRes.status === 400 || apiRes.status === 422 || apiRes.status === 429) {
        const errData = (await apiRes.json().catch(() => ({}))) as { error?: string };
        return [
          {
            url: normalizedUrl,
            status: 'error',
            title: source,
            fileName: source,
            source,
            mimeType: 'text/plain',
            kind: 'file',
            thumbnail: null,
            durationSeconds: null,
            width: null,
            height: null,
            sizeBytes: null,
            corsReadable: false,
            options: [],
            message: errData.error || 'Could not extract media from this link.',
          },
        ];
      }
      // 404/405/503 -> no backend available (e.g. static GitHub Pages), fall through to browser analyzer
    } catch {
      // Network/static host fallback -> proceed to browser analyzer
    }
  }

  // Real direct M3U / M3U8 playlist parsing (CORS-accessible playlists)
  if (PLAYLIST_EXTS.has(ext)) {
    try {
      const res = await fetch(normalizedUrl, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const entries = parseM3uContent(text, normalizedUrl, 25);
      if (entries.length === 0) {
        return [
          {
            url: normalizedUrl,
            status: 'requires_backend',
            title: source,
            fileName: source,
            source,
            mimeType: 'application/x-mpegurl',
            kind: 'file',
            thumbnail: null,
            durationSeconds: null,
            width: null,
            height: null,
            sizeBytes: null,
            corsReadable: false,
            options: [],
            message: 'The playlist file contained no direct downloadable HTTP/HTTPS media entries.',
          },
        ];
      }
      const items = await Promise.all(
        entries.map((entry) => analyzeMediaUrlInBrowser(entry.url, entry.title))
      );
      return items;
    } catch {
      return [
        {
          url: normalizedUrl,
          status: 'requires_backend',
          title: source,
          fileName: source,
          source,
          mimeType: 'application/x-mpegurl',
          kind: 'file',
          thumbnail: null,
          durationSeconds: null,
          width: null,
          height: null,
          sizeBytes: null,
          corsReadable: false,
          options: [],
          message:
            'Could not read this playlist file from the browser due to CORS restrictions. You can download or paste the .m3u/.txt file contents directly into Batch mode instead.',
        },
      ];
    }
  }

  // Known platform playlist URL (e.g. YouTube/SoundCloud/Spotify playlist)
  if (isKnownBackendPlatform(urlObj.hostname) && looksLikePlaylistUrl(urlObj)) {
    return [
      {
        url: normalizedUrl,
        status: 'requires_backend',
        title: `${source} playlist`,
        fileName: `${source}-playlist`,
        source,
        mimeType: 'text/html',
        kind: 'file',
        thumbnail: null,
        durationSeconds: null,
        width: null,
        height: null,
        sizeBytes: null,
        corsReadable: false,
        options: [],
        message: `${source} playlists cannot be extracted directly in a static browser app (like Snaptube does), because Snaptube uses native server/device extractors (yt-dlp/FFmpeg) that GitHub Pages cannot run. Direct .m3u/.m3u8 and .txt link lists ARE supported directly here.`,
      },
    ];
  }

  return [await analyzeMediaUrlInBrowser(normalizedUrl, titleOverride)];
}

export async function analyzeMediaUrlInBrowser(
  rawInput: string,
  titleOverride?: string
): Promise<AnalyzedMedia> {
  let urlObj: URL;
  try {
    urlObj = new URL(rawInput.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported.');
  }

  const normalizedUrl = urlObj.toString();
  const source = urlObj.hostname.replace(/^www\./i, '');
  const { fileName, title: derivedTitle, ext } = extractFileInfo(urlObj);
  const title = titleOverride || derivedTitle;

  const isDirectExt =
    VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext) || IMAGE_EXTS.has(ext) || FILE_EXTS.has(ext);

  if (!isDirectExt && isKnownBackendPlatform(urlObj.hostname)) {
    return {
      url: normalizedUrl,
      status: 'requires_backend',
      title,
      fileName: source,
      source,
      mimeType: 'text/html',
      kind: 'file',
      thumbnail: null,
      durationSeconds: null,
      width: null,
      height: null,
      sizeBytes: null,
      corsReadable: false,
      options: [],
      message: `${source} pages cannot be extracted directly in a static browser app (GitHub Pages has no Python, yt-dlp, or FFmpeg server). Provide a direct permitted media URL (such as .mp4, .webm, or .mp3) or a direct .m3u/.txt list to download here.`,
    };
  }

  let corsReadable = false;
  let mimeType = ext ? extToMime(ext) : '';
  let sizeBytes: number | null = null;

  try {
    const res = await fetch(normalizedUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(7000),
    });
    if (res.ok) {
      corsReadable = true;
      const ct = res.headers.get('content-type');
      if (ct) mimeType = ct.split(';')[0].trim().toLowerCase();
      const cl = res.headers.get('content-length');
      if (cl && /^\d+$/.test(cl)) {
        const parsed = Number.parseInt(cl, 10);
        if (parsed > 0) sizeBytes = parsed;
      }
    }
  } catch {
    corsReadable = false;
  }

  if (
    mimeType === 'text/html' ||
    mimeType === 'application/xhtml+xml' ||
    (!isDirectExt &&
      !mimeType.startsWith('video/') &&
      !mimeType.startsWith('audio/') &&
      !mimeType.startsWith('image/'))
  ) {
    return {
      url: normalizedUrl,
      status: 'requires_backend',
      title,
      fileName,
      source,
      mimeType: mimeType || 'text/html',
      kind: 'file',
      thumbnail: null,
      durationSeconds: null,
      width: null,
      height: null,
      sizeBytes: null,
      corsReadable,
      options: [],
      message:
        'This URL does not appear to be a direct downloadable media file. Static hosting (GitHub Pages) cannot extract embedded streams from HTML web pages or bypass platform restrictions.',
    };
  }

  const finalExt = ext || (mimeType.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase();
  const finalMime = mimeType || extToMime(finalExt);
  const kind = getKind(finalExt, finalMime);

  let durationSeconds: number | null = null;
  let width: number | null = null;
  let height: number | null = null;
  let thumbnail: string | null = kind === 'image' ? normalizedUrl : null;

  if (kind === 'video') {
    const meta = await probeVideoElement(normalizedUrl, corsReadable);
    durationSeconds = meta.durationSeconds;
    width = meta.width;
    height = meta.height;
    if (meta.thumbnail) thumbnail = meta.thumbnail;
    if (durationSeconds === null && width === null && corsReadable) {
      const fallbackMeta = await probeVideoElement(normalizedUrl, false);
      durationSeconds = fallbackMeta.durationSeconds;
      width = fallbackMeta.width;
      height = fallbackMeta.height;
    }
  } else if (kind === 'audio') {
    durationSeconds = await probeAudioDuration(normalizedUrl);
  }

  const qualityLabel = width && height ? `${height}p (${width}×${height})` : 'Original';
  const finalFileName = fileName.includes('.') ? fileName : `${fileName}.${finalExt}`;

  return {
    url: normalizedUrl,
    status: 'ready',
    title,
    fileName: finalFileName,
    source,
    mimeType: finalMime,
    kind,
    thumbnail,
    durationSeconds,
    width,
    height,
    sizeBytes,
    corsReadable,
    options: [
      {
        id: 'original',
        format: finalExt.toUpperCase(),
        quality: qualityLabel,
        mimeType: finalMime,
        sizeBytes,
        label: `${finalExt.toUpperCase()} · ${qualityLabel}`,
      },
    ],
  };
}
