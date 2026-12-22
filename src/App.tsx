import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Bell,
  BellRing,
  CheckCircle2,
  ClipboardPaste,
  Download,
  ExternalLink,
  Eye,
  FileUp,
  Globe,
  Layers,
  Loader2,
  PlayCircle,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AnimatedBackground, Hero3DEmblem } from './components/AnimatedBackground';
import { MediaPreviewCard } from './components/MediaPreviewCard';
import { PWAInstallButton } from './components/PWAInstallButton';
import { applyDocumentDirection } from './i18n';
import { HistoryPage } from './pages/HistoryPage';
import { formatBytes, formatEta, formatSpeed } from './services/format';
import { loadHistoryRecords, saveHistoryRecord } from './services/historyDb';
import {
  analyzeMediaOrPlaylistUrl,
  parseM3uContent,
} from './services/mediaAnalyzer';
import { downloadBlob, notifyUser } from './services/notify';
import type { AnalyzedMedia, MediaOption, QueueItem } from './types/media';

type ViewMode = 'home' | 'history';
type InputMode = 'single' | 'batch';

interface ParsedBatch {
  valid: string[];
  duplicates: string[];
  invalid: string[];
}

function parseBatchUrls(text: string): ParsedBatch {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));
  const seen = new Set<string>();
  const valid: string[] = [];
  const duplicates: string[] = [];
  const invalid: string[] = [];

  for (const line of lines) {
    let parsed: URL | null = null;
    try {
      const candidate = new URL(line);
      if (candidate.protocol === 'http:' || candidate.protocol === 'https:') {
        parsed = candidate;
      }
    } catch {
      parsed = null;
    }
    if (!parsed) {
      invalid.push(line);
      continue;
    }
    const normalized = parsed.toString();
    if (seen.has(normalized)) duplicates.push(normalized);
    else {
      seen.add(normalized);
      valid.push(normalized);
    }
  }
  return { valid, duplicates, invalid };
}

function triggerAnchorDownload(url: string, fileName: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener noreferrer';
  link.target = '_blank';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export default function App() {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState<ViewMode>('home');
  const [lang, setLang] = useState<'en' | 'ar'>(() =>
    i18n.language === 'ar' ? 'ar' : 'en'
  );

  const [inputMode, setInputMode] = useState<InputMode>('single');
  const [urlInput, setUrlInput] = useState('');
  const [batchText, setBatchText] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [results, setResults] = useState<AnalyzedMedia[]>([]);

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [focusMode, setFocusMode] = useState(false);
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('saree_sound') !== 'false';
    } catch {
      return true;
    }
  });
  const [browserAlerts, setBrowserAlerts] = useState<boolean>(() => {
    if (typeof Notification === 'undefined') return false;
    try {
      return Notification.permission === 'granted' && window.localStorage.getItem('saree_alerts') === 'true';
    } catch {
      return false;
    }
  });

  const [globalDrag, setGlobalDrag] = useState(false);
  const [localStats, setLocalStats] = useState<{ count: number; bytes: number; topFormat: string }>({
    count: 0,
    bytes: 0,
    topFormat: '—',
  });

  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const singleInputRef = useRef<HTMLInputElement | null>(null);
  const batchInputRef = useRef<HTMLTextAreaElement | null>(null);
  const txtFileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  const batchParsed = useMemo(() => parseBatchUrls(batchText), [batchText]);

  const refreshStats = useCallback(async () => {
    try {
      const rows = await loadHistoryRecords();
      const totalBytes = rows.reduce((sum, r) => sum + (r.sizeBytes || 0), 0);
      const freq = new Map<string, number>();
      for (const r of rows) {
        if (!r.format) continue;
        const key = r.format.toUpperCase();
        freq.set(key, (freq.get(key) || 0) + 1);
      }
      let topFormat = '—';
      let maxCount = 0;
      for (const [k, v] of freq.entries()) {
        if (v > maxCount) {
          maxCount = v;
          topFormat = k;
        }
      }
      setLocalStats({ count: rows.length, bytes: totalBytes, topFormat });
    } catch {
      // ignore IndexedDB unavailable
    }
  }, []);

  useEffect(() => {
    void refreshStats();
  }, [refreshStats, view]);

  useEffect(() => {
    applyDocumentDirection(lang);
    void i18n.changeLanguage(lang);
    try {
      window.localStorage.setItem('saree_lang', lang);
    } catch {
      // ignore
    }
  }, [lang, i18n]);

  // Pre-fill URL if opened with ?url= or ?text= (supports Web Share / shortcuts)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shared = params.get('url') || params.get('text');
    if (shared) {
      const trimmed = shared.trim();
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          setUrlInput(parsed.toString());
        }
      } catch {
        // ignore invalid query strings
      }
    }
  }, []);

  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      controllers.forEach((ctrl) => ctrl.abort());
    };
  }, []);

  const analyzeUrls = useCallback(async (urls: string[]) => {
    if (urls.length === 0) return;
    setAnalyzing(true);
    setInputError(null);
    setResults([]);
    setView('home');
    try {
      const nested = await Promise.all(
        urls.slice(0, 20).map(async (u) => {
          try {
            return await analyzeMediaOrPlaylistUrl(u);
          } catch (err) {
            return [
              {
                url: u,
                status: 'requires_backend' as const,
                title: u,
                fileName: u,
                source: u,
                mimeType: 'text/plain',
                kind: 'file' as const,
                thumbnail: null,
                durationSeconds: null,
                width: null,
                height: null,
                sizeBytes: null,
                corsReadable: false,
                options: [],
                message: err instanceof Error ? err.message : 'Unable to inspect this URL.',
              },
            ];
          }
        })
      );
      setResults(nested.flat());
    } finally {
      setAnalyzing(false);
    }
  }, []);

  const handleAnalyzeSubmit = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      setInputError(null);

      if (inputMode === 'single') {
        const trimmed = urlInput.trim();
        let valid = false;
        try {
          const u = new URL(trimmed);
          valid = u.protocol === 'http:' || u.protocol === 'https:';
        } catch {
          valid = false;
        }
        if (!valid) {
          setInputError(t('hero.invalidUrl'));
          return;
        }
        await analyzeUrls([trimmed]);
      } else {
        if (batchParsed.valid.length === 0) {
          setInputError(t('hero.invalidUrl'));
          return;
        }
        await analyzeUrls(batchParsed.valid);
      }
    },
    [inputMode, urlInput, batchParsed.valid, analyzeUrls, t]
  );

  // Global keyboard shortcuts (Ctrl/Cmd+K focus, Ctrl/Cmd+Enter analyze, Escape clear overlay)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setView('home');
        window.setTimeout(() => {
          if (inputMode === 'single') singleInputRef.current?.focus();
          else batchInputRef.current?.focus();
        }, 20);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && view === 'home') {
        e.preventDefault();
        void handleAnalyzeSubmit();
      } else if (e.key === 'Escape') {
        setGlobalDrag(false);
        setFocusMode(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inputMode, view, handleAnalyzeSubmit]);

  // Global Drag & Drop for links or .txt / .m3u / .m3u8 files anywhere in the window
  const loadTxtFile = useCallback(
    async (file: File) => {
      const lowerName = file.name.toLowerCase();
      const isSupported =
        lowerName.endsWith('.txt') ||
        lowerName.endsWith('.m3u') ||
        lowerName.endsWith('.m3u8') ||
        file.type.startsWith('text/') ||
        file.type.includes('mpegurl');
      if (!isSupported) {
        setInputError(t('hero.invalidUrl'));
        return;
      }
      const text = await file.text();
      const isM3u = lowerName.endsWith('.m3u') || lowerName.endsWith('.m3u8') || text.includes('#EXTM3U');
      const extracted = isM3u
        ? parseM3uContent(text, undefined, 25).map((e) => e.url)
        : parseBatchUrls(text).valid;
      setBatchText(extracted.join('\n') || text);
      setInputMode('batch');
      setView('home');
      if (extracted.length > 0) {
        await analyzeUrls(extracted);
      }
    },
    [analyzeUrls, t]
  );

  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current += 1;
      setGlobalDrag(true);
    };
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
    };
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current -= 1;
      if (dragDepthRef.current <= 0) {
        dragDepthRef.current = 0;
        setGlobalDrag(false);
      }
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setGlobalDrag(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void loadTxtFile(file);
        return;
      }
      const droppedText =
        e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain');
      if (droppedText) {
        const parsed = parseBatchUrls(droppedText);
        if (parsed.valid.length > 1) {
          setInputMode('batch');
          setBatchText(parsed.valid.join('\n'));
          void analyzeUrls(parsed.valid);
        } else if (parsed.valid.length === 1) {
          setInputMode('single');
          setUrlInput(parsed.valid[0]);
          void analyzeUrls(parsed.valid);
        }
      }
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [analyzeUrls, loadTxtFile]);

  const handlePaste = async () => {
    setInputError(null);
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return;
      if (inputMode === 'single') setUrlInput(text.trim());
      else setBatchText((prev) => (prev.trim() ? `${prev.trim()}\n${text.trim()}` : text.trim()));
    } catch {
      setInputError(t('hero.clipboardError'));
    }
  };

  const toggleSound = () => {
    setSoundOn((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('saree_sound', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const toggleBrowserAlerts = async () => {
    if (typeof Notification === 'undefined') return;
    if (browserAlerts) {
      setBrowserAlerts(false);
      try {
        window.localStorage.setItem('saree_alerts', 'false');
      } catch {
        // ignore
      }
      return;
    }
    const perm = await Notification.requestPermission();
    const granted = perm === 'granted';
    setBrowserAlerts(granted);
    try {
      window.localStorage.setItem('saree_alerts', String(granted));
    } catch {
      // ignore
    }
  };

  const updateQueueItem = (id: string, patch: Partial<QueueItem>) => {
    setQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const startServerChunkedDownload = async (
    id: string,
    controller: AbortController,
    url: string,
    fileName: string,
    source: string,
    option: MediaOption
  ) => {
    let jobId: string | null = null;
    const CHUNK_SIZE = 4 * 1024 * 1024;

    const cleanupServerJob = (targetJobId: string) => {
      void fetch(`./api/jobs/${targetJobId}`, { method: 'DELETE' }).catch(() => {});
    };

    try {
      const startRes = await fetch('./api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          formatId: option.id,
          fileName,
          ext: option.format.toLowerCase(),
        }),
        signal: controller.signal,
      });
      if (!startRes.ok) {
        const errBody = (await startRes.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `HTTP ${startRes.status}`);
      }
      const startData = (await startRes.json()) as { jobId: string };
      jobId = startData.jobId;

      interface JobSnapshot {
        status: 'preparing' | 'downloading' | 'converting' | 'ready' | 'failed' | 'cancelled';
        progress: number | null;
        downloadedBytes: number;
        totalBytes: number | null;
        speedBps: number;
        etaSeconds: number | null;
        fileName: string;
        mimeType: string;
        error: string | null;
      }

      // Phase 1: Wait while server extracts/converts with live progress polling
      let readyJob: JobSnapshot | null = null;
      while (true) {
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const pollRes = await fetch(`./api/jobs/${jobId}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!pollRes.ok) {
          const errBody = (await pollRes.json().catch(() => ({}))) as { error?: string };
          throw new Error(errBody.error || `HTTP ${pollRes.status}`);
        }
        const snap = (await pollRes.json()) as JobSnapshot;

        if (snap.status === 'failed') {
          throw new Error(snap.error || t('queue.status.failed'));
        }
        if (snap.status === 'cancelled') {
          throw new DOMException('Aborted', 'AbortError');
        }
        if (snap.status === 'ready') {
          readyJob = snap;
          break;
        }

        // Map server preparation progress into 0–75% of overall bar
        const mappedPct =
          snap.progress !== null ? Math.min(75, Math.round(snap.progress * 0.75)) : null;
        updateQueueItem(id, {
          progress: mappedPct,
          downloadedBytes: snap.downloadedBytes,
          totalBytes: snap.totalBytes ?? option.sizeBytes,
          speedBps: snap.speedBps,
          etaSeconds: snap.etaSeconds,
        });

        await new Promise((r) => window.setTimeout(r, 650));
      }

      const finalTotal = readyJob.totalBytes || 0;
      if (finalTotal <= 0) {
        throw new Error('Empty output file.');
      }

      // Phase 2: Fetch file in safe 4MB chunks (bypasses proxy/Cloud Run 32MB limit)
      const chunks: Uint8Array[] = [];
      let offset = 0;
      let winStart = performance.now();
      let winBytes = 0;
      let speed = 0;

      while (offset < finalTotal) {
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        const reqSize = Math.min(CHUNK_SIZE, finalTotal - offset);
        const chunkRes = await fetch(
          `./api/jobs/${jobId}/chunk?offset=${offset}&size=${reqSize}`,
          { cache: 'no-store', signal: controller.signal }
        );
        if (!chunkRes.ok) {
          throw new Error(`HTTP ${chunkRes.status}`);
        }
        const buf = new Uint8Array(await chunkRes.arrayBuffer());
        if (buf.byteLength === 0) break;
        chunks.push(buf);
        offset += buf.byteLength;
        winBytes += buf.byteLength;

        const now = performance.now();
        const elapsed = Math.max(0.05, (now - winStart) / 1000);
        if (elapsed >= 0.2) {
          speed = Math.round(winBytes / elapsed);
          winStart = now;
          winBytes = 0;
        }
        const transferRatio = Math.min(1, offset / finalTotal);
        const overallPct = Math.min(99.9, 75 + transferRatio * 25);
        const eta = speed > 0 ? Math.max(0, Math.round((finalTotal - offset) / speed)) : null;

        updateQueueItem(id, {
          progress: overallPct,
          downloadedBytes: offset,
          totalBytes: finalTotal,
          speedBps: speed,
          etaSeconds: eta,
        });
      }

      const finalName = readyJob.fileName || fileName;
      const blob = new Blob(chunks as BlobPart[], { type: readyJob.mimeType || option.mimeType });
      downloadBlob(blob, finalName);

      updateQueueItem(id, {
        status: 'completed',
        fileName: finalName,
        progress: 100,
        downloadedBytes: offset,
        totalBytes: offset,
        speedBps: 0,
        etaSeconds: 0,
      });

      await saveHistoryRecord({
        id,
        url,
        fileName: finalName,
        source,
        format: option.format,
        quality: option.quality,
        sizeBytes: offset,
        status: 'completed',
        date: new Date().toISOString(),
      });
      void refreshStats();
      notifyUser(t('queue.notifCompleteTitle'), finalName, soundOn, browserAlerts);
    } catch (err) {
      if (jobId) cleanupServerJob(jobId);
      if (controller.signal.aborted) {
        updateQueueItem(id, { status: 'cancelled', speedBps: 0, etaSeconds: null });
        await saveHistoryRecord({
          id,
          url,
          fileName,
          source,
          format: option.format,
          quality: option.quality,
          sizeBytes: option.sizeBytes,
          status: 'cancelled',
          date: new Date().toISOString(),
        });
        void refreshStats();
      } else {
        const msg = err instanceof Error ? err.message : t('queue.status.failed');
        updateQueueItem(id, {
          status: 'failed',
          progress: null,
          speedBps: 0,
          etaSeconds: null,
          error: msg,
        });
        await saveHistoryRecord({
          id,
          url,
          fileName,
          source,
          format: option.format,
          quality: option.quality,
          sizeBytes: option.sizeBytes,
          status: 'failed',
          date: new Date().toISOString(),
        });
        void refreshStats();
        notifyUser(t('queue.notifFailedTitle'), fileName, soundOn, browserAlerts);
      }
      return;
    } finally {
      controllersRef.current.delete(id);
    }

    if (jobId) cleanupServerJob(jobId);
  };

  const startStreamDownload = async (
    url: string,
    fileName: string,
    source: string,
    option: MediaOption,
    kind: AnalyzedMedia['kind'],
    existingId?: string,
    serverBacked = false
  ) => {
    const id = existingId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    controllersRef.current.set(id, controller);

    const newItem: QueueItem = {
      id,
      url,
      fileName,
      source,
      format: option.format,
      quality: option.quality,
      kind,
      totalBytes: option.sizeBytes,
      downloadedBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      progress: 0,
      status: 'downloading',
      optionId: option.id,
      serverBacked,
      createdAt: Date.now(),
    };

    if (existingId) updateQueueItem(existingId, newItem);
    else setQueue((prev) => [newItem, ...prev]);

    if (serverBacked) {
      await startServerChunkedDownload(id, controller, url, fileName, source, option);
      return;
    }

    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `HTTP ${res.status}`);
      }

      const cl = res.headers.get('content-length');
      const total = cl && /^\d+$/.test(cl) ? Number.parseInt(cl, 10) : option.sizeBytes;
      const body = res.body;
      if (!body) throw new Error('Empty stream');

      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      let downloaded = 0;
      let winStart = performance.now();
      let winBytes = 0;
      let speed = 0;
      let lastUi = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        chunks.push(value);
        downloaded += value.byteLength;
        winBytes += value.byteLength;

        const now = performance.now();
        const elapsed = (now - winStart) / 1000;
        if (elapsed >= 0.28) {
          speed = Math.round(winBytes / elapsed);
          winStart = now;
          winBytes = 0;
        }
        if (now - lastUi >= 110) {
          lastUi = now;
          const progress = total ? Math.min(99.9, (downloaded / total) * 100) : null;
          const eta = total && speed > 0 ? Math.max(0, Math.round((total - downloaded) / speed)) : null;
          updateQueueItem(id, {
            downloadedBytes: downloaded,
            totalBytes: total,
            speedBps: speed,
            etaSeconds: eta,
            progress,
          });
        }
      }

      const responseMime = res.headers.get('content-type') || option.mimeType;
      const blob = new Blob(chunks as BlobPart[], { type: responseMime });
      downloadBlob(blob, fileName);

      updateQueueItem(id, {
        status: 'completed',
        progress: 100,
        downloadedBytes: downloaded,
        totalBytes: downloaded,
        speedBps: 0,
        etaSeconds: 0,
      });

      await saveHistoryRecord({
        id,
        url,
        fileName,
        source,
        format: option.format,
        quality: option.quality,
        sizeBytes: downloaded,
        status: 'completed',
        date: new Date().toISOString(),
      });
      void refreshStats();
      notifyUser(t('queue.notifCompleteTitle'), fileName, soundOn, browserAlerts);
    } catch {
      if (controller.signal.aborted) {
        updateQueueItem(id, { status: 'cancelled', speedBps: 0, etaSeconds: null });
        await saveHistoryRecord({
          id,
          url,
          fileName,
          source,
          format: option.format,
          quality: option.quality,
          sizeBytes: option.sizeBytes,
          status: 'cancelled',
          date: new Date().toISOString(),
        });
        void refreshStats();
      } else {
        // Host blocked CORS fetch — fall back gracefully to native browser download
        triggerAnchorDownload(url, fileName);
        updateQueueItem(id, { status: 'direct', progress: null, speedBps: 0, etaSeconds: null });
        await saveHistoryRecord({
          id,
          url,
          fileName,
          source,
          format: option.format,
          quality: option.quality,
          sizeBytes: option.sizeBytes,
          status: 'direct',
          date: new Date().toISOString(),
        });
        void refreshStats();
      }
    } finally {
      controllersRef.current.delete(id);
    }
  };

  const handleDownloadMedia = (media: AnalyzedMedia, option: MediaOption, customFileName: string) => {
    if (!media.serverBacked && !media.corsReadable) {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      triggerAnchorDownload(media.url, customFileName);
      setQueue((prev) => [
        {
          id,
          url: media.url,
          fileName: customFileName,
          source: media.source,
          format: option.format,
          quality: option.quality,
          kind: media.kind,
          totalBytes: option.sizeBytes,
          downloadedBytes: 0,
          speedBps: 0,
          etaSeconds: null,
          progress: null,
          status: 'direct',
          createdAt: Date.now(),
        },
        ...prev,
      ]);
      void saveHistoryRecord({
        id,
        url: media.url,
        fileName: customFileName,
        source: media.source,
        format: option.format,
        quality: option.quality,
        sizeBytes: option.sizeBytes,
        status: 'direct',
        date: new Date().toISOString(),
      }).then(() => refreshStats());
      return;
    }

    void startStreamDownload(
      media.url,
      customFileName,
      media.source,
      option,
      media.kind,
      undefined,
      Boolean(media.serverBacked)
    );
  };

  const handleDownloadAllReady = () => {
    for (const item of results) {
      if (item.status === 'ready' && item.options[0]) {
        handleDownloadMedia(item, item.options[0], item.fileName);
      }
    }
  };

  const readyCount = results.filter((r) => r.status === 'ready').length;
  const hasFinishedQueue = queue.some((q) => q.status !== 'downloading');
  const activeCount = queue.filter((q) => q.status === 'downloading').length;

  return (
    <div className="min-h-screen flex flex-col relative text-[#F0FDF4]">
      <AnimatedBackground focusMode={focusMode} />

      {/* Full-window drag & drop overlay */}
      {globalDrag && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#07130F]/88 p-6 pointer-events-none">
          <div className="max-w-sm w-full rounded-3xl border-2 border-dashed border-[#22C55E] saree-glass p-10 text-center space-y-3">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-[#22C55E]/15 border border-[#22C55E]/40 flex items-center justify-center saree-float">
              <FileUp className="w-7 h-7 text-[#86EFAC]" />
            </div>
            <h2 className="text-xl font-bold text-[#F0FDF4]">{t('hero.dropOverlayTitle')}</h2>
            <p className="text-sm text-[#94A3A8]">{t('hero.dropOverlaySub')}</p>
          </div>
        </div>
      )}

      {/* Clean Sticky Header (lightweight translucent surface) */}
      <header className="sticky top-0 z-30 border-b border-[#22C55E]/15 bg-[#07130F]/92">
        <div className="mx-auto max-w-5xl h-16 px-4 sm:px-6 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setView('home')}
            className="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-[#F0FDF4] hover:text-[#86EFAC] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#163628] to-[#0D1F17] border border-[#22C55E]/40 flex items-center justify-center shadow-[0_0_20px_-4px_rgba(34,197,94,0.5)]">
              <Zap className="w-4 h-4 text-[#22C55E]" fill="#22C55E" />
            </span>
            <span>{t('app.name')}</span>
          </button>

          <nav className="flex items-center gap-4 sm:gap-7 text-sm font-medium">
            <button
              type="button"
              onClick={() => setView('home')}
              className={`relative py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'home' ? 'text-[#86EFAC]' : 'text-[#94A3A8] hover:text-[#F0FDF4]'
              }`}
            >
              {t('nav.home')}
              {view === 'home' && (
                <span className="absolute inset-x-0 -bottom-[19px] h-[2px] bg-[#22C55E] rounded-full shadow-[0_0_12px_#22C55E]" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setView('history')}
              className={`relative py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                view === 'history' ? 'text-[#86EFAC]' : 'text-[#94A3A8] hover:text-[#F0FDF4]'
              }`}
            >
              {t('nav.history')}
              {view === 'history' && (
                <span className="absolute inset-x-0 -bottom-[19px] h-[2px] bg-[#22C55E] rounded-full shadow-[0_0_12px_#22C55E]" />
              )}
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setLang((prev) => (prev === 'en' ? 'ar' : 'en'))}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#22C55E]/25 bg-[#122A20]/80 px-3 py-1.5 text-xs font-medium text-[#F0FDF4] hover:border-[#22C55E]/60 hover:text-[#86EFAC] transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5 text-[#22C55E]" />
              <span>{t('nav.langSwitch')}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="flex-1 mx-auto w-full max-w-4xl px-4 sm:px-6 py-10 sm:py-16 space-y-12">
        {view === 'history' ? (
          <HistoryPage onGoHome={() => setView('home')} />
        ) : (
          <>
            {/* Hero Section (smoothly dimmed when Focus Mode is active) */}
            <section
              className={`text-center space-y-6 pt-1 sm:pt-4 transition-opacity duration-300 ${
                focusMode ? 'opacity-35 hover:opacity-100' : 'opacity-100'
              }`}
            >
              <div className="saree-enter">
                <Hero3DEmblem />
              </div>

              <div className="saree-enter-d1 space-y-2.5 max-w-2xl mx-auto">
                <h1 className="text-4xl sm:text-5xl md:text-[58px] font-bold tracking-tight leading-[1.12] text-balance">
                  <span className="text-[#F0FDF4]">{t('hero.titleLead')}</span>{' '}
                  <span className="saree-text-gradient">{t('hero.titleAccent')}</span>
                </h1>
                <p className="text-base sm:text-lg text-[#94A3A8]">
                  {t('hero.subtitle')}
                </p>
              </div>

              {/* Mode toggle: Single URL / Batch M3U */}
              <div className="saree-enter-d2 inline-flex items-center gap-1 p-1 rounded-xl bg-[#0D1F17] border border-[#22C55E]/15">
                <button
                  type="button"
                  onClick={() => {
                    setInputMode('single');
                    setInputError(null);
                  }}
                  className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                    inputMode === 'single'
                      ? 'bg-[#22C55E] text-[#07130F] shadow-[0_0_16px_-4px_rgba(34,197,94,0.65)]'
                      : 'text-[#94A3A8] hover:text-[#F0FDF4]'
                  }`}
                >
                  {t('hero.modeSingle')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInputMode('batch');
                    setInputError(null);
                  }}
                  className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                    inputMode === 'batch'
                      ? 'bg-[#22C55E] text-[#07130F] shadow-[0_0_16px_-4px_rgba(34,197,94,0.65)]'
                      : 'text-[#94A3A8] hover:text-[#F0FDF4]'
                  }`}
                >
                  {t('hero.modeBatch')}
                </button>
              </div>

              {/* Glass Input Card */}
              <form onSubmit={handleAnalyzeSubmit} className="mx-auto max-w-2xl space-y-3">
                {inputMode === 'single' ? (
                  <div className="flex flex-col sm:flex-row items-stretch gap-2 p-2 rounded-2xl border border-[#22C55E]/25 saree-glass focus-within:border-[#22C55E]/75 focus-within:shadow-[0_0_45px_-14px_rgba(34,197,94,0.5)] transition-all duration-300">
                    <div className="flex-1 flex items-center gap-2 min-w-0 px-2.5">
                      <input
                        ref={singleInputRef}
                        type="url"
                        dir="ltr"
                        value={urlInput}
                        onChange={(e) => {
                          setUrlInput(e.target.value);
                          if (inputError) setInputError(null);
                        }}
                        placeholder={t('hero.placeholder')}
                        className="w-full bg-transparent py-3 text-sm sm:text-base text-[#F0FDF4] placeholder:text-[#94A3A8]/55 focus:outline-none"
                      />
                      {urlInput && (
                        <button
                          type="button"
                          onClick={() => {
                            setUrlInput('');
                            setInputError(null);
                          }}
                          aria-label={t('hero.clearBtn')}
                          className="p-1.5 rounded-lg text-[#94A3A8] hover:text-[#F0FDF4] hover:bg-[#122A20] transition-colors cursor-pointer shrink-0"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handlePaste()}
                        className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#22C55E]/20 bg-[#07130F]/70 px-4 py-3 text-sm font-medium text-[#86EFAC] hover:bg-[#122A20] hover:border-[#22C55E]/45 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
                      >
                        <ClipboardPaste className="w-4 h-4 shrink-0" />
                        <span>{t('hero.pasteBtn')}</span>
                      </button>

                      <button
                        type="submit"
                        disabled={analyzing || !urlInput.trim()}
                        className="saree-glow-btn flex-1 sm:flex-none inline-flex items-center justify-center gap-2 rounded-xl bg-[#22C55E] px-6 py-3 text-sm font-bold text-[#07130F] hover:bg-[#86EFAC] active:scale-[0.98] disabled:opacity-50 disabled:shadow-none transition-all cursor-pointer whitespace-nowrap"
                      >
                        {analyzing ? (
                          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        ) : (
                          <Zap className="w-4 h-4 shrink-0" fill="#07130F" />
                        )}
                        <span>{analyzing ? t('hero.analyzing') : t('hero.analyzeBtn')}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-[#22C55E]/25 saree-glass p-3 space-y-3 text-start focus-within:border-[#22C55E]/75 transition-all">
                    <textarea
                      ref={batchInputRef}
                      rows={4}
                      dir="ltr"
                      value={batchText}
                      onChange={(e) => {
                        setBatchText(e.target.value);
                        if (inputError) setInputError(null);
                      }}
                      placeholder={t('hero.batchPlaceholder')}
                      className="w-full resize-y rounded-xl bg-[#07130F]/75 border border-[#22C55E]/15 p-3.5 font-mono text-xs sm:text-sm text-[#F0FDF4] placeholder:text-[#94A3A8]/55 focus:border-[#22C55E]/50 focus:outline-none"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-[#94A3A8]">
                        {batchParsed.valid.length > 0 && (
                          <span className="text-[#22C55E]">
                            {t('hero.batchValid', { count: batchParsed.valid.length })}
                          </span>
                        )}
                        {batchParsed.duplicates.length > 0 && (
                          <span className="text-amber-300">
                            {t('hero.batchDuplicate', { count: batchParsed.duplicates.length })}
                          </span>
                        )}
                        {batchParsed.invalid.length > 0 && (
                          <span className="text-rose-400">
                            {t('hero.batchInvalid', { count: batchParsed.invalid.length })}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 ms-auto">
                        <input
                          ref={txtFileInputRef}
                          type="file"
                          accept=".txt,.m3u,.m3u8,text/plain,application/x-mpegurl"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void loadTxtFile(f);
                            e.target.value = '';
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => txtFileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[#22C55E]/20 bg-[#07130F]/70 px-3.5 py-2 text-xs font-medium text-[#86EFAC] hover:bg-[#122A20] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <FileUp className="w-3.5 h-3.5" />
                          <span>{t('hero.uploadTxt')}</span>
                        </button>
                        <button
                          type="submit"
                          disabled={analyzing || batchParsed.valid.length === 0}
                          className="saree-glow-btn inline-flex items-center gap-2 rounded-xl bg-[#22C55E] px-5 py-2 text-xs font-bold text-[#07130F] hover:bg-[#86EFAC] disabled:opacity-50 transition-all cursor-pointer whitespace-nowrap"
                        >
                          {analyzing ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Zap className="w-3.5 h-3.5" fill="#07130F" />
                          )}
                          <span>{analyzing ? t('hero.analyzing') : t('hero.analyzeAllBtn')}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {inputError && (
                  <p role="alert" className="text-xs font-medium text-rose-400 saree-enter">
                    {inputError}
                  </p>
                )}

                <p className="text-xs text-[#94A3A8]/80 pt-1">{t('hero.supportedHint')}</p>
              </form>

              {/* Subtle real local stats row when history exists */}
              {localStats.count > 0 && results.length === 0 && queue.length === 0 && (
                <div className="inline-flex flex-wrap items-center justify-center gap-x-6 gap-y-2 rounded-2xl border border-[#22C55E]/15 bg-[#0D1F17]/65 backdrop-blur-md px-6 py-3 text-xs text-[#94A3A8]">
                  <span>
                    <strong className="font-mono tabular-nums text-[#F0FDF4]">
                      {localStats.count}
                    </strong>{' '}
                    {t('stats.savedFiles')}
                  </span>
                  <span aria-hidden="true" className="text-[#22C55E]/40">·</span>
                  <span>
                    <strong className="font-mono tabular-nums text-[#86EFAC]">
                      {formatBytes(localStats.bytes)}
                    </strong>{' '}
                    {t('stats.totalVolume')}
                  </span>
                  <span aria-hidden="true" className="text-[#22C55E]/40">·</span>
                  <span>
                    <strong className="font-mono text-[#22C55E]">{localStats.topFormat}</strong>{' '}
                    {t('stats.topFormat')}
                  </span>
                </div>
              )}
            </section>

            {/* Clean 3-column 3D Bento capability cards when idle */}
            {results.length === 0 && queue.length === 0 && (
              <section className="saree-enter-d3 grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                {[
                  {
                    icon: PlayCircle,
                    title: t('features.playerTitle'),
                    desc: t('features.playerDesc'),
                  },
                  {
                    icon: Layers,
                    title: t('features.batchTitle'),
                    desc: t('features.batchDesc'),
                  },
                  {
                    icon: ShieldCheck,
                    title: t('features.privateTitle'),
                    desc: t('features.privateDesc'),
                  },
                ].map((card) => {
                  const Icon = card.icon;
                  return (
                    <div
                      key={card.title}
                      className="saree-card-3d group rounded-2xl border border-[#22C55E]/18 saree-glass p-5 space-y-2.5"
                    >
                      <div className="w-10 h-10 rounded-xl bg-[#07130F] border border-[#22C55E]/30 flex items-center justify-center group-hover:scale-110 transition-transform duration-300">
                        <Icon className="w-5 h-5 text-[#22C55E]" />
                      </div>
                      <h2 className="text-sm font-semibold text-[#F0FDF4]">
                        {card.title}
                      </h2>
                      <p className="text-xs text-[#94A3A8]">
                        {card.desc}
                      </p>
                    </div>
                  );
                })}
              </section>
            )}

            {/* Preview Results */}
            {results.length > 0 && (
              <section
                className={`space-y-4 transition-opacity duration-500 ${
                  focusMode ? 'opacity-40 hover:opacity-100' : 'opacity-100'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-lg font-semibold text-[#F0FDF4]">
                    {results.length > 1 ? t('preview.batchHeading') : t('preview.heading')}
                  </h2>
                  <div className="flex items-center gap-2">
                    {results.length > 1 && readyCount > 1 && (
                      <button
                        type="button"
                        onClick={handleDownloadAllReady}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#22C55E] px-4 py-2 text-xs font-bold text-[#07130F] hover:bg-[#86EFAC] transition-colors cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{t('preview.queueAllReady')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setResults([])}
                      className="text-xs font-medium text-[#94A3A8] hover:text-[#F0FDF4] transition-colors cursor-pointer"
                    >
                      {t('preview.clearResults')}
                    </button>
                  </div>
                </div>

                <div className="space-y-4">
                  {results.map((media) => (
                    <MediaPreviewCard
                      key={media.url}
                      media={media}
                      onDownload={handleDownloadMedia}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* Download Queue */}
            {queue.length > 0 && (
              <section className="saree-enter space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <h2 className="text-lg font-semibold text-[#F0FDF4]">
                      {t('queue.heading')}
                    </h2>
                    {activeCount > 0 && (
                      <span className="font-mono text-xs tabular-nums text-[#22C55E]">
                        ({activeCount})
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={toggleSound}
                      title={soundOn ? t('queue.soundOn') : t('queue.soundOff')}
                      aria-label={soundOn ? t('queue.soundOn') : t('queue.soundOff')}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        soundOn
                          ? 'border-[#22C55E]/30 bg-[#122A20]/80 text-[#86EFAC]'
                          : 'border-[#22C55E]/15 bg-[#0D1F17]/60 text-[#94A3A8]'
                      }`}
                    >
                      {soundOn ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                    </button>

                    {typeof Notification !== 'undefined' && (
                      <button
                        type="button"
                        onClick={() => void toggleBrowserAlerts()}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          browserAlerts
                            ? 'border-[#22C55E]/35 bg-[#22C55E]/15 text-[#86EFAC]'
                            : 'border-[#22C55E]/15 bg-[#0D1F17]/60 text-[#94A3A8] hover:text-[#F0FDF4]'
                        }`}
                      >
                        {browserAlerts ? <BellRing className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
                        <span className="hidden sm:inline">
                          {browserAlerts ? t('queue.notifyActive') : t('queue.notifyBtn')}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setFocusMode((v) => !v)}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        focusMode
                          ? 'border-[#22C55E] bg-[#22C55E] text-[#07130F]'
                          : 'border-[#22C55E]/15 bg-[#0D1F17]/60 text-[#94A3A8] hover:text-[#F0FDF4]'
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">
                        {focusMode ? t('queue.focusOff') : t('queue.focusOn')}
                      </span>
                    </button>

                    {hasFinishedQueue && (
                      <button
                        type="button"
                        onClick={() =>
                          setQueue((prev) => prev.filter((item) => item.status === 'downloading'))
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#94A3A8] hover:text-[#F0FDF4] transition-colors cursor-pointer ms-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t('queue.clearDone')}</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-3">
                  {queue.map((item) => {
                    const isDownloading = item.status === 'downloading';
                    return (
                      <div
                        key={item.id}
                        className={`rounded-2xl border saree-glass p-4 sm:p-5 space-y-3 transition-all ${
                          isDownloading
                            ? 'border-[#22C55E]/40 shadow-[0_0_32px_-16px_rgba(34,197,94,0.45)]'
                            : 'border-[#22C55E]/15 hover:border-[#22C55E]/30'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <p dir="auto" className="text-sm font-semibold text-[#F0FDF4] truncate">
                              {item.fileName}
                            </p>
                            <div dir="ltr" className="flex flex-wrap items-center gap-x-2 text-xs text-[#94A3A8] font-mono tabular-nums w-fit">
                              <span className="text-[#86EFAC]">{item.format}</span>
                              <span aria-hidden="true">·</span>
                              <span>{item.quality}</span>
                              {item.totalBytes || item.downloadedBytes > 0 ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {item.totalBytes
                                      ? `${formatBytes(item.downloadedBytes)} / ${formatBytes(item.totalBytes)}`
                                      : formatBytes(item.downloadedBytes)}
                                  </span>
                                </>
                              ) : null}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {isDownloading ? (
                              <button
                                type="button"
                                onClick={() => controllersRef.current.get(item.id)?.abort()}
                                title={t('queue.cancel')}
                                aria-label={t('queue.cancel')}
                                className="p-2 rounded-lg border border-[#22C55E]/20 text-[#94A3A8] hover:text-rose-400 hover:border-rose-400/40 transition-colors cursor-pointer"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            ) : (
                              <>
                                {(item.status === 'failed' || item.status === 'cancelled') && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void startStreamDownload(
                                        item.url,
                                        item.fileName,
                                        item.source,
                                        {
                                          id: item.optionId || 'best',
                                          format: item.format,
                                          quality: item.quality,
                                          mimeType: 'application/octet-stream',
                                          sizeBytes: item.totalBytes,
                                          label: `${item.format} · ${item.quality}`,
                                        },
                                        item.kind,
                                        item.id,
                                        Boolean(item.serverBacked)
                                      )
                                    }
                                    title={t('queue.retry')}
                                    aria-label={t('queue.retry')}
                                    className="p-2 rounded-lg border border-[#22C55E]/20 text-[#86EFAC] hover:bg-[#07130F] transition-colors cursor-pointer"
                                  >
                                    <RotateCcw className="w-4 h-4" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    controllersRef.current.get(item.id)?.abort();
                                    setQueue((prev) => prev.filter((q) => q.id !== item.id));
                                  }}
                                  title={t('queue.remove')}
                                  aria-label={t('queue.remove')}
                                  className="p-2 rounded-lg border border-[#22C55E]/15 text-[#94A3A8] hover:text-rose-400 hover:border-rose-400/40 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {item.progress !== null && (
                          <div className="h-2 w-full rounded-full bg-[#07130F] overflow-hidden">
                            <div
                              className={`relative h-full rounded-full overflow-hidden transition-[width] duration-200 ${
                                item.status === 'completed'
                                  ? 'bg-[#22C55E]'
                                  : item.status === 'cancelled' || item.status === 'failed'
                                  ? 'bg-rose-500/80'
                                  : 'bg-gradient-to-r from-[#15803D] via-[#22C55E] to-[#86EFAC] saree-progress-sheen'
                              }`}
                              style={{
                                width: `${Math.max(
                                  item.status === 'downloading' ? 4 : 0,
                                  Math.min(100, item.progress)
                                )}%`,
                              }}
                            />
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-1.5 font-medium">
                            {item.status === 'completed' && (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E]" />
                                <span className="text-[#22C55E]">{t('queue.status.completed')}</span>
                              </>
                            )}
                            {item.status === 'downloading' && (
                              <>
                                <Loader2 className="w-3.5 h-3.5 text-[#86EFAC] animate-spin" />
                                <span className="text-[#86EFAC]">{t('queue.status.downloading')}</span>
                              </>
                            )}
                            {item.status === 'direct' && (
                              <>
                                <ExternalLink className="w-3.5 h-3.5 text-[#86EFAC]" />
                                <span className="text-[#86EFAC]">{t('queue.directNote')}</span>
                              </>
                            )}
                            {item.status === 'cancelled' && (
                              <>
                                <Ban className="w-3.5 h-3.5 text-[#94A3A8]" />
                                <span className="text-[#94A3A8]">{t('queue.status.cancelled')}</span>
                              </>
                            )}
                            {item.status === 'failed' && (
                              <>
                                <AlertCircle className="w-3.5 h-3.5 text-rose-400" />
                                <span className="text-rose-400">
                                  {item.error || t('queue.status.failed')}
                                </span>
                              </>
                            )}
                          </span>

                          <span className="font-mono tabular-nums text-[#94A3A8]">
                            {isDownloading && item.progress !== null
                              ? `${item.progress.toFixed(0)}% · ${formatSpeed(item.speedBps)} · ${formatEta(item.etaSeconds)}`
                              : item.status === 'completed'
                              ? '100%'
                              : ''}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </main>

      <footer className="border-t border-[#22C55E]/10 py-6 px-4 text-center">
        <p className="text-xs text-[#94A3A8]/80">{t('footer.note')}</p>
      </footer>
    </div>
  );
}
