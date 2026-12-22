import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const MAX_CONCURRENT_JOBS = 3;
const MAX_PLAYLIST_ITEMS = 25;
const ANALYZE_TIMEOUT_MS = 28_000;
const DOWNLOAD_TIMEOUT_MS = 8 * 60_000;
const MAX_REDIRECT_HOPS = 5;

const LOCAL_YTDLP_PATH = path.resolve(__dirname, 'bin', 'yt-dlp');
const SAFE_FORMAT_ID_RE = /^[a-zA-Z0-9_+.-]{1,40}$/;

const DIRECT_MEDIA_EXTS = new Set([
  'mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv', 'avi',
  'mp3', 'm4a', 'wav', 'ogg', 'flac', 'aac', 'opus', 'weba',
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'avif',
  'pdf', 'zip', 'tar', 'gz', '7z',
]);

const MIME_BY_EXT: Record<string, string> = {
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

interface YtDlpCommand {
  bin: string;
  baseArgs: string[];
}

interface MediaOption {
  id: string;
  format: string;
  quality: string;
  mimeType: string;
  sizeBytes: number | null;
  label: string;
}

interface AnalyzedMediaPayload {
  url: string;
  status: 'ready' | 'requires_backend' | 'error';
  title: string;
  fileName: string;
  source: string;
  mimeType: string;
  kind: 'video' | 'audio' | 'image' | 'file';
  thumbnail: string | null;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  corsReadable: boolean;
  serverBacked?: boolean;
  options: MediaOption[];
  message?: string;
}

interface YtDlpFormat {
  format_id?: string;
  ext?: string;
  acodec?: string;
  vcodec?: string;
  height?: number;
  width?: number;
  fps?: number;
  abr?: number;
  tbr?: number;
  filesize?: number;
  filesize_approx?: number;
  format_note?: string;
  protocol?: string;
}

interface YtDlpEntry {
  url?: string;
  webpage_url?: string;
  title?: string;
  id?: string;
  duration?: number;
  thumbnail?: string;
}

interface YtDlpInfo {
  _type?: string;
  title?: string;
  fulltitle?: string;
  webpage_url?: string;
  original_url?: string;
  extractor_key?: string;
  extractor?: string;
  ext?: string;
  duration?: number;
  thumbnail?: string;
  thumbnails?: Array<{ url?: string; width?: number; height?: number }>;
  width?: number;
  height?: number;
  filesize?: number;
  filesize_approx?: number;
  formats?: YtDlpFormat[];
  entries?: YtDlpEntry[];
}

let activeDownloads = 0;
let cachedYtDlp: YtDlpCommand | null | undefined;
let cachedFfmpeg: boolean | undefined;

function checkExecutable(bin: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, args, { stdio: 'ignore', shell: false });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve(false);
      }, 4000);
      child.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    } catch {
      resolve(false);
    }
  });
}

async function resolveYtDlp(): Promise<YtDlpCommand | null> {
  if (cachedYtDlp !== undefined) return cachedYtDlp;

  if (fs.existsSync(LOCAL_YTDLP_PATH)) {
    const ok = await checkExecutable('python3', [LOCAL_YTDLP_PATH, '--version']);
    if (ok) {
      cachedYtDlp = { bin: 'python3', baseArgs: [LOCAL_YTDLP_PATH] };
      return cachedYtDlp;
    }
  }
  if (await checkExecutable('yt-dlp', ['--version'])) {
    cachedYtDlp = { bin: 'yt-dlp', baseArgs: [] };
    return cachedYtDlp;
  }
  if (await checkExecutable('python3', ['-m', 'yt_dlp', '--version'])) {
    cachedYtDlp = { bin: 'python3', baseArgs: ['-m', 'yt_dlp'] };
    return cachedYtDlp;
  }

  cachedYtDlp = null;
  return null;
}

async function hasFfmpeg(): Promise<boolean> {
  if (cachedFfmpeg !== undefined) return cachedFfmpeg;
  cachedFfmpeg = await checkExecutable('ffmpeg', ['-version']);
  return cachedFfmpeg;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  const ver = net.isIP(lower);
  if (ver === 4) return isPrivateIpv4(lower);
  if (ver === 6) {
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true;
    }
    if (lower.startsWith('ff')) return true;
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIP(mapped) === 4) return isPrivateIpv4(mapped);
    }
    return false;
  }
  return true;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0 || rawUrl.length > 4096) {
    throw new Error('Invalid URL.');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Local or private URLs are not allowed.');
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('Local or private IP addresses are not allowed.');
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0) {
    throw new Error('Unable to resolve host.');
  }
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error('Resolved address is not allowed.');
    }
  }
  return parsed;
}

function sanitizeFileName(raw: string, ext?: string): string {
  const cleaned = raw
    .replace(/[\r\n\0-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  const base = cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'saree-media';
  if (!ext) return base;
  const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8);
  if (!cleanExt) return base;
  const stripped = base.replace(/\.[^.]+$/, '');
  return `${stripped || 'saree-media'}.${cleanExt}`;
}

function buildContentDisposition(mode: 'attachment' | 'inline', fileName: string): string {
  const asciiFallback = fileName
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\;]/g, '_')
    .trim() || 'saree-media';
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function getExtFromUrl(urlObj: URL): string {
  const seg = decodeURIComponent(urlObj.pathname.split('/').filter(Boolean).pop() || '');
  const dot = seg.lastIndexOf('.');
  if (dot > 0 && dot < seg.length - 1) {
    const ext = seg.slice(dot + 1).toLowerCase();
    if (/^[a-z0-9]{2,5}$/.test(ext)) return ext;
  }
  return '';
}

function getKindFromExtOrMime(ext: string, mime: string): 'video' | 'audio' | 'image' | 'file' {
  const video = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv', 'avi']);
  const audio = new Set(['mp3', 'm4a', 'wav', 'ogg', 'flac', 'aac', 'opus', 'weba']);
  const image = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']);
  if (mime.startsWith('video/') || video.has(ext)) return 'video';
  if (mime.startsWith('audio/') || audio.has(ext)) return 'audio';
  if (mime.startsWith('image/') || image.has(ext)) return 'image';
  return 'file';
}

function looksLikePlaylistUrl(urlObj: URL): boolean {
  const lower = urlObj.toString().toLowerCase();
  const host = urlObj.hostname.toLowerCase();
  if (host.includes('youtube.com') || host.includes('youtu.be')) {
    const hasList = urlObj.searchParams.has('list');
    const isPlaylistPath = lower.includes('/playlist');
    return isPlaylistPath || (hasList && !urlObj.searchParams.has('v'));
  }
  return (
    lower.includes('/playlist') ||
    lower.includes('/sets/') ||
    lower.includes('/album/')
  );
}

function runYtDlpJson(cmd: YtDlpCommand, url: string, flatPlaylist: boolean): Promise<YtDlpInfo> {
  return new Promise((resolve, reject) => {
    const args = [
      ...cmd.baseArgs,
      '--no-config',
      '--no-batch-file',
      '--no-exec',
      '--no-warnings',
      '--no-download',
      '--dump-single-json',
      '--socket-timeout', '15',
      ...(flatPlaylist
        ? ['--flat-playlist', '--playlist-end', String(MAX_PLAYLIST_ITEMS)]
        : ['--no-playlist']),
      '--',
      url,
    ];

    const child = spawn(cmd.bin, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let totalStdout = 0;

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Analysis timed out.'));
    }, ANALYZE_TIMEOUT_MS);

    child.stdout.on('data', (chunk: Buffer) => {
      totalStdout += chunk.length;
      if (totalStdout > 12 * 1024 * 1024) {
        child.kill('SIGKILL');
        clearTimeout(timer);
        reject(new Error('Metadata response too large.'));
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 16) stderrChunks.push(chunk);
    });

    child.on('error', () => {
      clearTimeout(timer);
      reject(new Error('Failed to start media extractor.'));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const rawOut = Buffer.concat(stdoutChunks).toString('utf8').trim();
      if (code !== 0 || !rawOut) {
        const errText = Buffer.concat(stderrChunks).toString('utf8').trim();
        if (/not a bot|confirm you.{0,3}re not a bot/i.test(errText)) {
          reject(
            new Error(
              'YouTube is blocking automated requests from this cloud server IP (bot check). Try running Saree locally on your device or use another supported link.'
            )
          );
        } else if (/private|sign in|login|drm|copyright|unavailable|not available/i.test(errText)) {
          reject(new Error('This media is private, restricted, or unavailable.'));
        } else {
          reject(new Error('Could not extract media from this link.'));
        }
        return;
      }
      try {
        resolve(JSON.parse(rawOut) as YtDlpInfo);
      } catch {
        reject(new Error('Could not read media details.'));
      }
    });
  });
}

function buildOptionsFromInfo(info: YtDlpInfo, ffmpegAvailable: boolean): {
  kind: 'video' | 'audio';
  options: MediaOption[];
  primaryExt: string;
  primarySize: number | null;
  width: number | null;
  height: number | null;
} {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  const videoFormats = formats.filter(
    (f) => f.format_id && f.vcodec && f.vcodec !== 'none' && (f.height || 0) > 0
  );
  const audioFormats = formats.filter(
    (f) => f.format_id && f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none')
  );

  const hasVideo = videoFormats.length > 0;
  const options: MediaOption[] = [];

  if (hasVideo) {
    // Deduplicate best video per resolution height
    const byHeight = new Map<number, YtDlpFormat>();
    for (const f of videoFormats) {
      const h = f.height || 0;
      if (h < 144) continue;
      const existing = byHeight.get(h);
      const score = (x: YtDlpFormat) =>
        (x.ext === 'mp4' ? 100 : 0) + (x.acodec && x.acodec !== 'none' ? 50 : 0) + (x.tbr || 0);
      if (!existing || score(f) > score(existing)) {
        byHeight.set(h, f);
      }
    }

    const sortedHeights = Array.from(byHeight.keys()).sort((a, b) => b - a).slice(0, 6);
    for (const h of sortedHeights) {
      const f = byHeight.get(h)!;
      const fmtId = String(f.format_id);
      const hasEmbeddedAudio = Boolean(f.acodec && f.acodec !== 'none');
      const id = hasEmbeddedAudio || !ffmpegAvailable ? fmtId : `${fmtId}+bestaudio`;
      const sizeBytes = f.filesize || f.filesize_approx || null;
      const ext = hasEmbeddedAudio ? (f.ext || 'mp4') : 'mp4';
      if (!SAFE_FORMAT_ID_RE.test(id)) continue;
      options.push({
        id,
        format: ext.toUpperCase(),
        quality: f.width ? `${h}p (${f.width}×${h})` : `${h}p`,
        mimeType: MIME_BY_EXT[ext] || 'video/mp4',
        sizeBytes,
        label: `${ext.toUpperCase()} · ${h}p`,
      });
    }

    if (options.length === 0) {
      options.push({
        id: ffmpegAvailable ? 'bestvideo_mp4' : 'best',
        format: 'MP4',
        quality: 'Best',
        mimeType: 'video/mp4',
        sizeBytes: info.filesize || info.filesize_approx || null,
        label: 'MP4 · Best',
      });
    }

    if (ffmpegAvailable) {
      options.push({
        id: 'mp3_192',
        format: 'MP3',
        quality: '192 kbps (Audio)',
        mimeType: 'audio/mpeg',
        sizeBytes: null,
        label: 'MP3 · 192k Audio',
      });
    }

    const top = sortedHeights.length > 0 ? byHeight.get(sortedHeights[0]) : undefined;
    return {
      kind: 'video',
      options,
      primaryExt: options[0].format.toLowerCase(),
      primarySize: options[0].sizeBytes,
      width: top?.width || info.width || null,
      height: top?.height || info.height || null,
    };
  }

  // Audio-only source (SoundCloud, podcasts, music tracks, etc.)
  const seenKey = new Set<string>();
  const sortedAudio = [...audioFormats].sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));

  for (const f of sortedAudio) {
    if (!f.format_id || !SAFE_FORMAT_ID_RE.test(String(f.format_id))) continue;
    const ext = (f.ext || info.ext || 'm4a').toLowerCase();
    const bitrate = Math.round(f.abr || f.tbr || 0);
    const dedupeKey = `${ext}-${bitrate}`;
    if (seenKey.has(dedupeKey)) continue;
    seenKey.add(dedupeKey);
    const quality = bitrate > 0 ? `${bitrate} kbps` : 'Original';
    const sizeBytes = f.filesize || f.filesize_approx || null;
    options.push({
      id: String(f.format_id),
      format: ext.toUpperCase(),
      quality,
      mimeType: MIME_BY_EXT[ext] || 'audio/mp4',
      sizeBytes,
      label: `${ext.toUpperCase()} · ${quality}`,
    });
    if (options.length >= 4) break;
  }

  if (ffmpegAvailable) {
    options.push({
      id: 'mp3_192',
      format: 'MP3',
      quality: '192 kbps',
      mimeType: 'audio/mpeg',
      sizeBytes: info.duration ? Math.round((info.duration * 192 * 1000) / 8) : null,
      label: 'MP3 · 192 kbps',
    });
  }

  if (options.length === 0) {
    const ext = (info.ext || 'm4a').toLowerCase();
    options.push({
      id: 'bestaudio',
      format: ext.toUpperCase(),
      quality: 'Original',
      mimeType: MIME_BY_EXT[ext] || 'audio/mp4',
      sizeBytes: info.filesize || info.filesize_approx || null,
      label: `${ext.toUpperCase()} · Original`,
    });
  }

  return {
    kind: 'audio',
    options,
    primaryExt: options[0].format.toLowerCase(),
    primarySize: options[0].sizeBytes,
    width: null,
    height: null,
  };
}

function pickThumbnail(info: YtDlpInfo): string | null {
  if (info.thumbnail && /^https?:\/\//i.test(info.thumbnail)) {
    return info.thumbnail;
  }
  const thumbs = Array.isArray(info.thumbnails) ? info.thumbnails : [];
  for (let i = thumbs.length - 1; i >= 0; i -= 1) {
    const u = thumbs[i]?.url;
    if (u && /^https?:\/\//i.test(u)) return u;
  }
  return null;
}

async function fetchWithSafeRedirects(
  startUrl: string,
  method: 'HEAD' | 'GET',
  signal?: AbortSignal
): Promise<{ response: globalThis.Response; finalUrl: URL }> {
  let current = await assertSafePublicUrl(startUrl);
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const response = await fetch(current.toString(), {
      method,
      redirect: 'manual',
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Invalid redirect.');
      current = await assertSafePublicUrl(new URL(location, current).toString());
      continue;
    }
    return { response, finalUrl: current };
  }
  throw new Error('Too many redirects.');
}

async function probeDirectMedia(urlObj: URL): Promise<AnalyzedMediaPayload | null> {
  const ext = getExtFromUrl(urlObj);
  const isDirectExt = DIRECT_MEDIA_EXTS.has(ext);
  let mimeType = ext ? MIME_BY_EXT[ext] || 'application/octet-stream' : '';
  let sizeBytes: number | null = null;

  try {
    const { response } = await fetchWithSafeRedirects(
      urlObj.toString(),
      'HEAD',
      AbortSignal.timeout(7000)
    );
    if (response.ok) {
      const ct = response.headers.get('content-type');
      if (ct) mimeType = ct.split(';')[0].trim().toLowerCase();
      const cl = response.headers.get('content-length');
      if (cl && /^\d+$/.test(cl)) {
        const parsed = Number.parseInt(cl, 10);
        if (parsed > 0) sizeBytes = parsed;
      }
    }
  } catch {
    if (!isDirectExt) return null;
  }

  const isHtml = mimeType === 'text/html' || mimeType === 'application/xhtml+xml';
  if (isHtml) return null;
  if (!isDirectExt && !mimeType.startsWith('video/') && !mimeType.startsWith('audio/') && !mimeType.startsWith('image/')) {
    return null;
  }

  const finalExt = ext || (mimeType.split('/')[1] || 'bin').replace(/[^a-z0-9]/gi, '').toLowerCase();
  const finalMime = mimeType || MIME_BY_EXT[finalExt] || 'application/octet-stream';
  const kind = getKindFromExtOrMime(finalExt, finalMime);
  const rawName = decodeURIComponent(urlObj.pathname.split('/').filter(Boolean).pop() || 'media');
  const fileName = sanitizeFileName(rawName, finalExt);
  const title = fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || urlObj.hostname;

  return {
    url: urlObj.toString(),
    status: 'ready',
    title,
    fileName,
    source: urlObj.hostname.replace(/^www\./i, ''),
    mimeType: finalMime,
    kind,
    thumbnail: kind === 'image' ? urlObj.toString() : null,
    durationSeconds: null,
    width: null,
    height: null,
    sizeBytes,
    corsReadable: true,
    serverBacked: true,
    options: [
      {
        id: 'direct',
        format: finalExt.toUpperCase(),
        quality: 'Original',
        mimeType: finalMime,
        sizeBytes,
        label: `${finalExt.toUpperCase()} · Original`,
      },
    ],
  };
}

function buildYtDlpDownloadArgs(
  cmd: YtDlpCommand,
  url: string,
  formatId: string,
  outputTemplate: string,
  ffmpegAvailable: boolean
): string[] {
  const args = [
    ...cmd.baseArgs,
    '--no-config',
    '--no-batch-file',
    '--no-exec',
    '--no-warnings',
    '--no-playlist',
    '--no-part',
    '--max-filesize', '500M',
    '--socket-timeout', '20',
    '--retries', '3',
  ];

  if (formatId === 'mp3_192' && ffmpegAvailable) {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', '192K');
  } else if (formatId === 'bestvideo_mp4' && ffmpegAvailable) {
    args.push('-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best', '--merge-output-format', 'mp4');
  } else if (formatId.includes('+')) {
    args.push('-f', `${formatId}/best`, '--merge-output-format', 'mp4');
  } else if (formatId === 'bestaudio') {
    args.push('-f', 'bestaudio/best');
  } else if (formatId === 'best') {
    args.push('-f', 'best');
  } else {
    args.push('-f', `${formatId}/best`);
  }

  args.push('-o', outputTemplate, '--', url);
  return args;
}

async function cleanupDir(dirPath: string): Promise<void> {
  try {
    await fsp.rm(dirPath, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

const JOB_TTL_MS = 10 * 60_000;
const CHUNK_MAX_BYTES = 4 * 1024 * 1024; // 4 MB chunks safely stay below proxy/Cloud Run limits
const SAFE_JOB_ID_RE = /^[a-f0-9-]{36}$/;

interface DownloadJob {
  id: string;
  url: string;
  formatId: string;
  fileName: string;
  ext: string;
  dirPath: string;
  outputPath: string | null;
  mimeType: string;
  status: 'preparing' | 'downloading' | 'converting' | 'ready' | 'failed' | 'cancelled';
  progress: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
  speedBps: number;
  etaSeconds: number | null;
  error: string | null;
  child: ChildProcess | null;
  abortController: AbortController | null;
  createdAt: number;
  updatedAt: number;
}

const jobs = new Map<string, DownloadJob>();

function parseSizeToBytes(raw: string): number | null {
  const m = raw.trim().replace(/^~/, '').match(/^([\d.]+)\s*([KMGTP]?i?B)$/i);
  if (!m) return null;
  const val = Number.parseFloat(m[1]);
  if (!Number.isFinite(val) || val < 0) return null;
  const unit = m[2].toUpperCase();
  const mult: Record<string, number> = {
    B: 1,
    KB: 1000,
    KIB: 1024,
    MB: 1_000_000,
    MIB: 1024 * 1024,
    GB: 1_000_000_000,
    GIB: 1024 * 1024 * 1024,
  };
  return Math.round(val * (mult[unit] || 1));
}

function parseEtaToSeconds(raw: string): number | null {
  const parts = raw.trim().split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isInteger(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function applyYtDlpProgressLine(job: DownloadJob, line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (/\[ExtractAudio\]|\[Merger\]|\[ffmpeg\]|\[VideoConvertor\]/i.test(trimmed)) {
    job.status = 'converting';
    job.progress = 99;
    job.speedBps = 0;
    job.etaSeconds = null;
    job.updatedAt = Date.now();
    return;
  }
  const pctMatch = trimmed.match(/\[download\]\s+([\d.]+)%/i);
  if (pctMatch) {
    const pct = Number.parseFloat(pctMatch[1]);
    if (Number.isFinite(pct)) {
      job.status = 'downloading';
      job.progress = Math.max(0, Math.min(99, pct));
    }
    const ofMatch = trimmed.match(/of\s+(~?[\d.]+\s*[KMGTP]?i?B)/i);
    if (ofMatch) {
      const total = parseSizeToBytes(ofMatch[1]);
      if (total) {
        job.totalBytes = total;
        if (job.progress !== null) {
          job.downloadedBytes = Math.round((total * job.progress) / 100);
        }
      }
    }
    const speedMatch = trimmed.match(/at\s+([\d.]+\s*[KMGTP]?i?B)\/s/i);
    if (speedMatch) {
      const bps = parseSizeToBytes(speedMatch[1]);
      if (bps !== null) job.speedBps = bps;
    }
    const etaMatch = trimmed.match(/ETA\s+(\d+:\d+(?::\d+)?)/i);
    if (etaMatch) {
      job.etaSeconds = parseEtaToSeconds(etaMatch[1]);
    }
    job.updatedAt = Date.now();
  }
}

async function destroyJob(jobId: string): Promise<void> {
  const job = jobs.get(jobId);
  if (!job) return;
  jobs.delete(jobId);
  if (job.abortController && !job.abortController.signal.aborted) {
    job.abortController.abort();
  }
  if (job.child && !job.child.killed) {
    try {
      job.child.kill('SIGTERM');
      setTimeout(() => {
        try {
          job.child?.kill('SIGKILL');
        } catch {
          // already exited
        }
      }, 1000);
    } catch {
      // ignore
    }
  }
  await cleanupDir(job.dirPath);
}

// Periodically expire abandoned jobs
setInterval(() => {
  const now = Date.now();
  for (const [id, job] of jobs.entries()) {
    if (now - job.updatedAt > JOB_TTL_MS) {
      void destroyJob(id);
    }
  }
}, 60_000).unref();

async function runJobDirect(job: DownloadJob): Promise<void> {
  const ctrl = new AbortController();
  job.abortController = ctrl;
  job.status = 'downloading';
  job.updatedAt = Date.now();

  try {
    await fsp.mkdir(job.dirPath, { recursive: true, mode: 0o700 });
    const { response } = await fetchWithSafeRedirects(job.url, 'GET', ctrl.signal);
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`);
    }
    const cl = response.headers.get('content-length');
    const total = cl && /^\d+$/.test(cl) ? Number.parseInt(cl, 10) : null;
    if (total && total > 500 * 1024 * 1024) {
      throw new Error('File exceeds the 500 MB limit.');
    }
    job.totalBytes = total;
    const ct = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (ct) job.mimeType = ct;

    const targetPath = path.resolve(job.dirPath, 'media.bin');
    if (!targetPath.startsWith(job.dirPath + path.sep)) {
      throw new Error('Invalid output path.');
    }
    const ws = fs.createWriteStream(targetPath);
    const reader = response.body.getReader();
    let downloaded = 0;
    let winStart = Date.now();
    let winBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (ctrl.signal.aborted) {
        ws.destroy();
        return;
      }
      if (!value) continue;
      downloaded += value.byteLength;
      if (downloaded > 500 * 1024 * 1024) {
        ws.destroy();
        throw new Error('File exceeds the 500 MB limit.');
      }
      ws.write(value);
      winBytes += value.byteLength;
      const now = Date.now();
      const elapsed = (now - winStart) / 1000;
      if (elapsed >= 0.3) {
        job.speedBps = Math.round(winBytes / elapsed);
        winStart = now;
        winBytes = 0;
      }
      job.downloadedBytes = downloaded;
      if (total) {
        job.progress = Math.min(99, (downloaded / total) * 100);
        job.etaSeconds = job.speedBps > 0 ? Math.max(0, Math.round((total - downloaded) / job.speedBps)) : null;
      }
      job.updatedAt = now;
    }

    await new Promise<void>((resolve, reject) => {
      ws.end(() => resolve());
      ws.on('error', reject);
    });

    const stat = await fsp.stat(targetPath);
    job.outputPath = targetPath;
    job.totalBytes = stat.size;
    job.downloadedBytes = stat.size;
    job.progress = 100;
    job.speedBps = 0;
    job.etaSeconds = 0;
    job.status = 'ready';
    job.updatedAt = Date.now();
  } catch (err) {
    if (ctrl.signal.aborted) return;
    job.status = 'failed';
    job.error = err instanceof Error ? err.message : 'Download failed.';
    job.updatedAt = Date.now();
    await cleanupDir(job.dirPath);
  }
}

async function runJobYtDlp(job: DownloadJob, ytdlp: YtDlpCommand, ffmpegAvailable: boolean): Promise<void> {
  try {
    await fsp.mkdir(job.dirPath, { recursive: true, mode: 0o700 });
    const outputTemplate = path.join(job.dirPath, 'media.%(ext)s');
    const args = buildYtDlpDownloadArgs(ytdlp, job.url, job.formatId, outputTemplate, ffmpegAvailable);
    // Insert --newline right after baseArgs so stdout yields parseable progress lines
    const newlineArgs = [...args.slice(0, ytdlp.baseArgs.length), '--newline', '--progress', ...args.slice(ytdlp.baseArgs.length)];

    await new Promise<void>((resolve, reject) => {
      const child = spawn(ytdlp.bin, newlineArgs, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
      job.child = child;
      const stderrChunks: Buffer[] = [];
      let stdoutBuf = '';

      const timer = setTimeout(() => {
        if (child && !child.killed) child.kill('SIGKILL');
        reject(new Error('Download timed out.'));
      }, DOWNLOAD_TIMEOUT_MS);

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n|\r/);
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          applyYtDlpProgressLine(job, line);
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrChunks.length < 16) stderrChunks.push(chunk);
        const text = chunk.toString('utf8');
        for (const line of text.split(/\r?\n|\r/)) {
          applyYtDlpProgressLine(job, line);
        }
      });

      child.on('error', () => {
        clearTimeout(timer);
        reject(new Error('Failed to start download.'));
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        job.child = null;
        if (job.status === 'cancelled') {
          resolve();
          return;
        }
        if (code !== 0) {
          const errText = Buffer.concat(stderrChunks).toString('utf8');
          if (/File is larger than max-filesize/i.test(errText)) {
            reject(new Error('File exceeds the 500 MB limit.'));
          } else {
            reject(new Error('Could not download this media.'));
          }
          return;
        }
        resolve();
      });
    });

    if (job.status === 'cancelled') {
      await cleanupDir(job.dirPath);
      return;
    }

    const files = await fsp.readdir(job.dirPath);
    const outputFile = files.find((f) => f.startsWith('media.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
    if (!outputFile) {
      throw new Error('No output file produced.');
    }

    const resolvedPath = path.resolve(job.dirPath, outputFile);
    if (!resolvedPath.startsWith(job.dirPath + path.sep)) {
      throw new Error('Invalid output path.');
    }

    const stat = await fsp.stat(resolvedPath);
    const actualExt = path.extname(outputFile).slice(1).toLowerCase() || job.ext || 'bin';
    job.ext = actualExt;
    job.fileName = sanitizeFileName(job.fileName, actualExt);
    job.mimeType = MIME_BY_EXT[actualExt] || 'application/octet-stream';
    job.outputPath = resolvedPath;
    job.totalBytes = stat.size;
    job.downloadedBytes = stat.size;
    job.progress = 100;
    job.speedBps = 0;
    job.etaSeconds = 0;
    job.status = 'ready';
    job.updatedAt = Date.now();
  } catch (err) {
    if (job.status === 'cancelled') return;
    job.status = 'failed';
    job.error = err instanceof Error ? err.message : 'Download failed.';
    job.updatedAt = Date.now();
    await cleanupDir(job.dirPath);
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', async (_req: Request, res: Response) => {
    const [ytdlp, ffmpeg] = await Promise.all([resolveYtDlp(), hasFfmpeg()]);
    res.json({
      ok: true,
      ytdlp: Boolean(ytdlp),
      ffmpeg,
    });
  });

  app.post('/api/analyze', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    let urlObj: URL;
    try {
      urlObj = await assertSafePublicUrl(rawUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid URL.' });
      return;
    }

    const normalizedUrl = urlObj.toString();
    const source = urlObj.hostname.replace(/^www\./i, '');

    // Fast path for direct media URLs (.mp4, .mp3, .jpg, etc.)
    const ext = getExtFromUrl(urlObj);
    if (DIRECT_MEDIA_EXTS.has(ext)) {
      const direct = await probeDirectMedia(urlObj);
      if (direct) {
        res.json({ items: [direct] });
        return;
      }
    }

    const ytdlp = await resolveYtDlp();
    const ffmpegAvailable = await hasFfmpeg();

    if (!ytdlp) {
      const direct = await probeDirectMedia(urlObj);
      if (direct) {
        res.json({ items: [direct] });
        return;
      }
      res.status(503).json({ error: 'Media extractor is unavailable on this server.' });
      return;
    }

    try {
      const isPlaylist = looksLikePlaylistUrl(urlObj);
      const info = await runYtDlpJson(ytdlp, normalizedUrl, isPlaylist);

      if (info._type === 'playlist' && Array.isArray(info.entries) && info.entries.length > 0) {
        const entries = info.entries
          .filter((e) => e && (e.webpage_url || e.url))
          .slice(0, MAX_PLAYLIST_ITEMS);

        const items: AnalyzedMediaPayload[] = entries.map((entry, idx) => {
          const entryUrl = String(entry.webpage_url || entry.url);
          const entryTitle = (entry.title || `Track ${idx + 1}`).trim();
          const defaultOptions: MediaOption[] = ffmpegAvailable
            ? [
                {
                  id: 'mp3_192',
                  format: 'MP3',
                  quality: '192 kbps',
                  mimeType: 'audio/mpeg',
                  sizeBytes: null,
                  label: 'MP3 · 192 kbps',
                },
                {
                  id: 'bestvideo_mp4',
                  format: 'MP4',
                  quality: 'Best Video',
                  mimeType: 'video/mp4',
                  sizeBytes: null,
                  label: 'MP4 · Best Video',
                },
              ]
            : [
                {
                  id: 'bestaudio',
                  format: 'M4A',
                  quality: 'Best Audio',
                  mimeType: 'audio/mp4',
                  sizeBytes: null,
                  label: 'M4A · Best Audio',
                },
                {
                  id: 'best',
                  format: 'MP4',
                  quality: 'Best Video',
                  mimeType: 'video/mp4',
                  sizeBytes: null,
                  label: 'MP4 · Best Video',
                },
              ];

          return {
            url: entryUrl,
            status: 'ready',
            title: entryTitle,
            fileName: sanitizeFileName(entryTitle, defaultOptions[0].format.toLowerCase()),
            source,
            mimeType: defaultOptions[0].mimeType,
            kind: defaultOptions[0].format === 'MP3' || defaultOptions[0].format === 'M4A' ? 'audio' : 'video',
            thumbnail: entry.thumbnail && /^https?:\/\//i.test(entry.thumbnail) ? entry.thumbnail : null,
            durationSeconds: typeof entry.duration === 'number' && entry.duration > 0 ? entry.duration : null,
            width: null,
            height: null,
            sizeBytes: null,
            corsReadable: true,
            serverBacked: true,
            options: defaultOptions,
          };
        });

        res.json({ items });
        return;
      }

      const built = buildOptionsFromInfo(info, ffmpegAvailable);
      const title = (info.title || info.fulltitle || source).trim();
      const fileName = sanitizeFileName(title, built.primaryExt);

      const item: AnalyzedMediaPayload = {
        url: normalizedUrl,
        status: 'ready',
        title,
        fileName,
        source,
        mimeType: built.options[0].mimeType,
        kind: built.kind,
        thumbnail: pickThumbnail(info),
        durationSeconds: typeof info.duration === 'number' && info.duration > 0 ? info.duration : null,
        width: built.width,
        height: built.height,
        sizeBytes: built.primarySize,
        corsReadable: true,
        serverBacked: true,
        options: built.options,
      };

      res.json({ items: [item] });
    } catch (err) {
      const direct = await probeDirectMedia(urlObj);
      if (direct) {
        res.json({ items: [direct] });
        return;
      }
      res.status(422).json({
        error: err instanceof Error ? err.message : 'Unable to analyze this URL.',
      });
    }
  });

  // Start a background download job (avoids proxy timeouts and 32MB response caps)
  app.post('/api/jobs', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const formatId = typeof req.body?.formatId === 'string' ? req.body.formatId.trim() : 'best';
    const rawFileName = typeof req.body?.fileName === 'string' ? req.body.fileName : 'saree-media';
    const rawExt = typeof req.body?.ext === 'string' ? req.body.ext.toLowerCase() : '';

    if (!SAFE_FORMAT_ID_RE.test(formatId)) {
      res.status(400).json({ error: 'Invalid format selection.' });
      return;
    }

    let urlObj: URL;
    try {
      urlObj = await assertSafePublicUrl(rawUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid URL.' });
      return;
    }

    if (activeDownloads >= MAX_CONCURRENT_JOBS) {
      res.status(429).json({ error: 'Server is busy. Please wait a moment and retry.' });
      return;
    }

    const jobId = randomUUID();
    const dirPath = path.resolve(os.tmpdir(), `saree-job-${jobId}`);
    const ext = rawExt.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
    const cleanName = sanitizeFileName(rawFileName, ext);

    const job: DownloadJob = {
      id: jobId,
      url: urlObj.toString(),
      formatId,
      fileName: cleanName,
      ext,
      dirPath,
      outputPath: null,
      mimeType: MIME_BY_EXT[ext] || 'application/octet-stream',
      status: 'preparing',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: null,
      speedBps: 0,
      etaSeconds: null,
      error: null,
      child: null,
      abortController: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    jobs.set(jobId, job);
    activeDownloads += 1;

    const releaseSlot = () => {
      activeDownloads = Math.max(0, activeDownloads - 1);
    };

    if (formatId === 'direct') {
      void runJobDirect(job).finally(releaseSlot);
      res.status(201).json({ jobId });
      return;
    }

    const ytdlp = await resolveYtDlp();
    if (!ytdlp) {
      jobs.delete(jobId);
      releaseSlot();
      res.status(503).json({ error: 'Media extractor is unavailable.' });
      return;
    }
    const ffmpegAvailable = await hasFfmpeg();
    void runJobYtDlp(job, ytdlp, ffmpegAvailable).finally(releaseSlot);

    res.status(201).json({ jobId });
  });

  // Poll lightweight job status
  app.get('/api/jobs/:jobId', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_JOB_ID_RE.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const job = jobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: 'Download session expired.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      id: job.id,
      status: job.status,
      progress: job.progress,
      downloadedBytes: job.downloadedBytes,
      totalBytes: job.totalBytes,
      speedBps: job.speedBps,
      etaSeconds: job.etaSeconds,
      fileName: job.fileName,
      ext: job.ext,
      mimeType: job.mimeType,
      error: job.error,
    });
  });

  // Serve completed file in safe 4MB chunks (bypasses proxy 32MB response limit)
  app.get('/api/jobs/:jobId/chunk', async (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_JOB_ID_RE.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const job = jobs.get(jobId);
    if (!job || job.status !== 'ready' || !job.outputPath || !job.totalBytes) {
      res.status(404).json({ error: 'File is not ready.' });
      return;
    }
    const resolvedPath = path.resolve(job.outputPath);
    if (!resolvedPath.startsWith(job.dirPath + path.sep)) {
      res.status(403).json({ error: 'Invalid file path.' });
      return;
    }

    const offsetRaw = Number.parseInt(String(req.query.offset ?? '0'), 10);
    const sizeRaw = Number.parseInt(String(req.query.size ?? String(CHUNK_MAX_BYTES)), 10);
    if (!Number.isInteger(offsetRaw) || offsetRaw < 0 || offsetRaw >= job.totalBytes) {
      res.status(416).json({ error: 'Invalid byte offset.' });
      return;
    }
    const chunkSize = Math.min(
      CHUNK_MAX_BYTES,
      Number.isInteger(sizeRaw) && sizeRaw > 0 ? sizeRaw : CHUNK_MAX_BYTES,
      job.totalBytes - offsetRaw
    );
    const end = offsetRaw + chunkSize - 1;
    job.updatedAt = Date.now();

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(chunkSize));
    res.setHeader('X-Total-Size', String(job.totalBytes));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    await new Promise<void>((resolve) => {
      const stream = fs.createReadStream(resolvedPath, { start: offsetRaw, end });
      const done = () => {
        stream.destroy();
        resolve();
      };
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.end();
        done();
      });
      res.on('close', done);
      res.on('finish', done);
      stream.pipe(res);
    });
  });

  // Cancel or clean up a job
  app.delete('/api/jobs/:jobId', async (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '');
    if (!SAFE_JOB_ID_RE.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const job = jobs.get(jobId);
    if (job) {
      job.status = 'cancelled';
      await destroyJob(jobId);
    }
    res.json({ ok: true });
  });

  // Legacy single-request endpoint kept for direct small media links
  app.get('/api/download', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const formatId = typeof req.query.formatId === 'string' ? req.query.formatId.trim() : 'best';
    const rawFileName = typeof req.query.fileName === 'string' ? req.query.fileName : 'saree-media';
    const rawExt = typeof req.query.ext === 'string' ? req.query.ext : '';
    const mode = req.query.mode === 'inline' ? 'inline' : 'attachment';

    if (!SAFE_FORMAT_ID_RE.test(formatId)) {
      res.status(400).json({ error: 'Invalid format selection.' });
      return;
    }

    let urlObj: URL;
    try {
      urlObj = await assertSafePublicUrl(rawUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid URL.' });
      return;
    }

    const cleanFileName = sanitizeFileName(rawFileName, rawExt || undefined);

    if (formatId === 'direct') {
      const abortCtrl = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abortCtrl.abort();
      });
      try {
        const { response } = await fetchWithSafeRedirects(urlObj.toString(), 'GET', abortCtrl.signal);
        if (!response.ok || !response.body) {
          res.status(response.status || 502).json({ error: 'Failed to fetch media file.' });
          return;
        }
        const ct = response.headers.get('content-type');
        const cl = response.headers.get('content-length');
        res.setHeader('Content-Type', ct || 'application/octet-stream');
        res.setHeader('Content-Disposition', buildContentDisposition(mode, cleanFileName));
        if (cl && /^\d+$/.test(cl)) res.setHeader('Content-Length', cl);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');

        const nodeStream = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
        nodeStream.on('error', () => {
          if (!res.headersSent) res.status(502).end();
          else res.end();
        });
        nodeStream.pipe(res);
      } catch {
        if (!res.headersSent) res.status(502).json({ error: 'Download failed.' });
      }
      return;
    }

    const ytdlp = await resolveYtDlp();
    if (!ytdlp) {
      res.status(503).json({ error: 'Media extractor is unavailable.' });
      return;
    }

    if (activeDownloads >= MAX_CONCURRENT_JOBS) {
      res.status(429).json({ error: 'Server is busy. Please wait a moment and retry.' });
      return;
    }

    activeDownloads += 1;
    const jobId = randomUUID();
    const jobDir = path.resolve(os.tmpdir(), `saree-dl-${jobId}`);
    let child: ChildProcess | null = null;
    let clientClosed = false;

    const killChild = () => {
      if (child && !child.killed) {
        try {
          child.kill('SIGTERM');
          setTimeout(() => {
            try {
              child?.kill('SIGKILL');
            } catch {
              // already exited
            }
          }, 1500);
        } catch {
          // ignore
        }
      }
    };

    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        killChild();
      }
    });

    try {
      await fsp.mkdir(jobDir, { recursive: true, mode: 0o700 });
      const outputTemplate = path.join(jobDir, 'media.%(ext)s');
      const ffmpegAvailable = await hasFfmpeg();
      const args = buildYtDlpDownloadArgs(ytdlp, urlObj.toString(), formatId, outputTemplate, ffmpegAvailable);

      await new Promise<void>((resolve, reject) => {
        child = spawn(ytdlp.bin, args, { shell: false, stdio: ['ignore', 'ignore', 'pipe'] });
        const stderrChunks: Buffer[] = [];
        const timer = setTimeout(() => {
          killChild();
          reject(new Error('Download timed out.'));
        }, DOWNLOAD_TIMEOUT_MS);

        child.stderr?.on('data', (chunk: Buffer) => {
          if (stderrChunks.length < 16) stderrChunks.push(chunk);
        });

        child.on('error', () => {
          clearTimeout(timer);
          reject(new Error('Failed to start download.'));
        });

        child.on('close', (code) => {
          clearTimeout(timer);
          if (clientClosed) {
            reject(new Error('Client cancelled.'));
            return;
          }
          if (code !== 0) {
            const errText = Buffer.concat(stderrChunks).toString('utf8');
            if (/File is larger than max-filesize/i.test(errText)) {
              reject(new Error('File exceeds the 500 MB limit.'));
            } else {
              reject(new Error('Could not download this media.'));
            }
            return;
          }
          resolve();
        });
      });

      if (clientClosed) {
        await cleanupDir(jobDir);
        return;
      }

      const files = await fsp.readdir(jobDir);
      const outputFile = files.find((f) => f.startsWith('media.') && !f.endsWith('.part') && !f.endsWith('.ytdl'));
      if (!outputFile) {
        throw new Error('No output file produced.');
      }

      const resolvedPath = path.resolve(jobDir, outputFile);
      if (!resolvedPath.startsWith(jobDir + path.sep)) {
        throw new Error('Invalid output path.');
      }

      const stat = await fsp.stat(resolvedPath);
      const actualExt = path.extname(outputFile).slice(1).toLowerCase() || rawExt || 'bin';
      const finalDownloadName = sanitizeFileName(rawFileName, actualExt);
      const mimeType = MIME_BY_EXT[actualExt] || 'application/octet-stream';

      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Content-Disposition', buildContentDisposition(mode, finalDownloadName));
      res.setHeader('Accept-Ranges', 'none');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      await new Promise<void>((resolve) => {
        const readStream = fs.createReadStream(resolvedPath);
        const done = () => {
          readStream.destroy();
          resolve();
        };
        readStream.on('error', done);
        res.on('close', done);
        res.on('finish', done);
        readStream.pipe(res);
      });
    } catch (err) {
      if (!clientClosed && !res.headersSent) {
        res.status(422).json({
          error: err instanceof Error ? err.message : 'Download failed.',
        });
      }
    } finally {
      activeDownloads = Math.max(0, activeDownloads - 1);
      await cleanupDir(jobDir);
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Clean Express error handler (prevents raw HTML 500 pages / leaked traces)
  app.use((_err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Unexpected server error. Please retry.' });
    }
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Saree server running on http://localhost:${PORT}`);
  });
}

void startServer();
