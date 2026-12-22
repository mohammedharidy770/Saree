import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  Download,
  ExternalLink,
  Search,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '../services/format';
import {
  clearHistoryRecords,
  loadHistoryRecords,
  removeHistoryRecord,
} from '../services/historyDb';
import { exportHistoryAsCsv, exportHistoryAsJson } from '../services/notify';
import type { HistoryRecord } from '../types/media';

type FilterKind = 'all' | 'completed' | 'direct' | 'failed';

export const HistoryPage: React.FC<{ onGoHome: () => void }> = ({ onGoHome }) => {
  const { t, i18n } = useTranslation();
  const [records, setRecords] = useState<HistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKind>('all');
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    void loadHistoryRecords()
      .then((rows) => setRecords(rows))
      .finally(() => setLoading(false));
  }, []);

  const stats = useMemo(() => {
    const totalFiles = records.length;
    const totalBytes = records.reduce((sum, r) => sum + (r.sizeBytes || 0), 0);
    const freq = new Map<string, number>();
    for (const r of records) {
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
    return { totalFiles, totalBytes, topFormat };
  }, [records]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return records.filter((r) => {
      if (filter === 'completed' && r.status !== 'completed') return false;
      if (filter === 'direct' && r.status !== 'direct') return false;
      if (filter === 'failed' && r.status !== 'failed' && r.status !== 'cancelled') return false;
      if (q && !r.fileName.toLowerCase().includes(q) && !r.source.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [records, query, filter]);

  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-EG' : 'en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [i18n.language]
  );

  const handleDelete = async (id: string) => {
    await removeHistoryRecord(id);
    setRecords((prev) => prev.filter((r) => r.id !== id));
  };

  const handleClear = async () => {
    await clearHistoryRecords();
    setRecords([]);
    setConfirmClear(false);
  };

  const tabs: Array<{ id: FilterKind; label: string }> = [
    { id: 'all', label: t('history.filterAll') },
    { id: 'completed', label: t('history.filterCompleted') },
    { id: 'direct', label: t('history.filterDirect') },
    { id: 'failed', label: t('history.filterFailed') },
  ];

  const renderStatus = (status: HistoryRecord['status']) => {
    if (status === 'completed') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#22C55E]">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>{t('queue.status.completed')}</span>
        </span>
      );
    }
    if (status === 'direct') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#86EFAC]">
          <ExternalLink className="w-3.5 h-3.5" />
          <span>{t('queue.status.direct')}</span>
        </span>
      );
    }
    if (status === 'cancelled') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#94A3A8]">
          <Ban className="w-3.5 h-3.5" />
          <span>{t('queue.status.cancelled')}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-400">
        <AlertCircle className="w-3.5 h-3.5" />
        <span>{t('queue.status.failed')}</span>
      </span>
    );
  };

  return (
    <section className="saree-enter space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-3xl font-bold tracking-tight text-[#F0FDF4]">
            {t('history.heading')}
          </h1>
          <p className="text-sm text-[#94A3A8] max-w-xl leading-relaxed">
            {t('history.subtitle')}
          </p>
        </div>

        {records.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => exportHistoryAsJson(records)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#22C55E]/20 bg-[#122A20]/80 px-3 py-2 text-xs font-medium text-[#86EFAC] hover:border-[#22C55E]/50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t('history.exportJson')}</span>
            </button>
            <button
              type="button"
              onClick={() => exportHistoryAsCsv(records)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#22C55E]/20 bg-[#122A20]/80 px-3 py-2 text-xs font-medium text-[#86EFAC] hover:border-[#22C55E]/50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t('history.exportCsv')}</span>
            </button>

            {confirmClear ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#94A3A8]">{t('history.confirmClear')}</span>
                <button
                  type="button"
                  onClick={() => void handleClear()}
                  className="rounded-xl bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-400 transition-colors cursor-pointer"
                >
                  {t('history.confirm')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="rounded-xl border border-[#22C55E]/20 px-3 py-1.5 text-xs font-medium text-[#94A3A8] hover:text-[#F0FDF4] transition-colors cursor-pointer"
                >
                  {t('history.cancel')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#22C55E]/20 bg-[#122A20]/70 px-3 py-2 text-xs font-medium text-[#94A3A8] hover:text-rose-400 hover:border-rose-400/40 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('history.clearAll')}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Real local stats strip (computed strictly from IndexedDB records) */}
      {records.length > 0 && (
        <div className="grid grid-cols-3 gap-3">
          <div className="rounded-2xl border border-[#22C55E]/15 saree-glass p-4">
            <p className="text-xs text-[#94A3A8]">{t('stats.savedFiles')}</p>
            <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-[#F0FDF4] mt-1">
              {stats.totalFiles}
            </p>
          </div>
          <div className="rounded-2xl border border-[#22C55E]/15 saree-glass p-4">
            <p className="text-xs text-[#94A3A8]">{t('stats.totalVolume')}</p>
            <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-[#86EFAC] mt-1">
              {formatBytes(stats.totalBytes)}
            </p>
          </div>
          <div className="rounded-2xl border border-[#22C55E]/15 saree-glass p-4">
            <p className="text-xs text-[#94A3A8]">{t('stats.topFormat')}</p>
            <p className="text-xl sm:text-2xl font-bold font-mono text-[#22C55E] mt-1">
              {stats.topFormat}
            </p>
          </div>
        </div>
      )}

      {/* Search & filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[#94A3A8] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('history.searchPlaceholder')}
            className="w-full rounded-xl border border-[#22C55E]/20 bg-[#122A20]/80 ps-10 pe-4 py-2.5 text-sm text-[#F0FDF4] placeholder:text-[#94A3A8]/60 focus:border-[#22C55E] focus:outline-none transition-colors"
          />
        </div>
        <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#0D1F17] border border-[#22C55E]/15 overflow-x-auto">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                filter === tab.id
                  ? 'bg-[#22C55E] text-[#07130F]'
                  : 'text-[#94A3A8] hover:text-[#F0FDF4]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-[#22C55E]/15 saree-glass p-10 text-center text-sm text-[#94A3A8]">
          ...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#22C55E]/25 bg-[#0D1F17]/60 px-6 py-16 text-center space-y-3">
          <p className="text-base font-semibold text-[#F0FDF4]">{t('history.emptyTitle')}</p>
          <p className="text-sm text-[#94A3A8] max-w-md mx-auto">{t('history.emptyDesc')}</p>
          <button
            type="button"
            onClick={onGoHome}
            className="saree-glow-btn mt-2 inline-flex items-center justify-center rounded-xl bg-[#22C55E] px-5 py-2.5 text-sm font-bold text-[#07130F] hover:bg-[#86EFAC] transition-colors cursor-pointer"
          >
            {t('history.goHome')}
          </button>
        </div>
      ) : (
        <div className="rounded-2xl border border-[#22C55E]/15 saree-glass divide-y divide-[#22C55E]/10 overflow-hidden">
          {filtered.map((entry) => (
            <div
              key={entry.id}
              className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#07130F]/35 transition-colors"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-semibold text-[#F0FDF4] truncate">{entry.fileName}</p>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#94A3A8]">
                  <span>{entry.source}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-[#86EFAC]">{entry.format}</span>
                  {entry.sizeBytes ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatBytes(entry.sizeBytes)}</span>
                    </>
                  ) : null}
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {dateFmt.format(new Date(entry.date))}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                {renderStatus(entry.status)}
                <a
                  href={entry.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t('history.openUrl')}
                  aria-label={t('history.openUrl')}
                  className="p-2 rounded-lg text-[#94A3A8] hover:text-[#86EFAC] hover:bg-[#07130F]/50 transition-colors"
                >
                  <ExternalLink className="w-4 h-4" />
                </a>
                <button
                  type="button"
                  onClick={() => void handleDelete(entry.id)}
                  title={t('history.remove')}
                  aria-label={t('history.remove')}
                  className="p-2 rounded-lg text-[#94A3A8] hover:text-rose-400 hover:bg-[#07130F]/50 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
