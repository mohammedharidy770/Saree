import type { HistoryRecord } from '../types/media';

export function playSoftChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(523.25, ctx.currentTime); // C5
    osc.frequency.exponentialRampToValueAtTime(783.99, ctx.currentTime + 0.14); // G5
    gain.gain.setValueAtTime(0.055, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.32);
    window.setTimeout(() => ctx.close().catch(() => undefined), 450);
  } catch {
    // audio blocked prior to gesture
  }
}

export function notifyUser(
  title: string,
  body: string,
  soundEnabled: boolean,
  browserEnabled: boolean
) {
  if (soundEnabled) playSoftChime();
  if (!browserEnabled) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      icon: './pwa-192x192.png',
    });
  } catch {
    // ignore Notification API restrictions
  }
}

export function sanitizeFileName(raw: string, fallbackExt?: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim()
    .slice(0, 140);
  const base = cleaned.length > 0 ? cleaned.replace(/^\.+/, '') : 'saree-media';
  if (fallbackExt && !base.includes('.')) {
    return `${base}.${fallbackExt.toLowerCase()}`;
  }
  return base || 'saree-media';
}

function escapeCsvCell(value: string | number | null | undefined): string {
  let str = value === null || value === undefined ? '' : String(value);
  // Neutralize CSV formula injection in spreadsheet apps
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

export function exportHistoryAsJson(records: HistoryRecord[]) {
  const blob = new Blob([JSON.stringify(records, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  downloadBlob(blob, `saree-history-${new Date().toISOString().slice(0, 10)}.json`);
}

export function exportHistoryAsCsv(records: HistoryRecord[]) {
  const header = ['File Name', 'Source', 'Format', 'Quality', 'Size (Bytes)', 'Status', 'Date', 'URL'];
  const rows = records.map((r) =>
    [
      escapeCsvCell(r.fileName),
      escapeCsvCell(r.source),
      escapeCsvCell(r.format),
      escapeCsvCell(r.quality),
      escapeCsvCell(r.sizeBytes ?? ''),
      escapeCsvCell(r.status),
      escapeCsvCell(r.date),
      escapeCsvCell(r.url),
    ].join(',')
  );
  const csv = [header.join(','), ...rows].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `saree-history-${new Date().toISOString().slice(0, 10)}.csv`);
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
