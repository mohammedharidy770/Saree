import React, { useRef, useState } from 'react';
import {
  Camera,
  Clock,
  Download,
  FileText,
  Film,
  Headphones,
  Image as ImageIcon,
  Info,
  Maximize2,
  Pencil,
  Play,
  Square,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatBytes, formatDuration } from '../services/format';
import { buildServerDownloadUrl } from '../services/mediaAnalyzer';
import { downloadBlob, sanitizeFileName } from '../services/notify';
import type { AnalyzedMedia, MediaOption } from '../types/media';

interface MediaPreviewCardProps {
  media: AnalyzedMedia;
  onDownload: (media: AnalyzedMedia, option: MediaOption, customFileName: string) => void;
}

function getKindIcon(kind: AnalyzedMedia['kind']) {
  if (kind === 'video') return Film;
  if (kind === 'audio') return Headphones;
  if (kind === 'image') return ImageIcon;
  return FileText;
}

export const MediaPreviewCard: React.FC<MediaPreviewCardProps> = ({ media, onDownload }) => {
  const { t } = useTranslation();
  const [selectedOptionId, setSelectedOptionId] = useState(media.options[0]?.id || 'original');
  const [customName, setCustomName] = useState(media.fileName);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [showPlayer, setShowPlayer] = useState(false);
  const [snapshotNote, setSnapshotNote] = useState<{ ok: boolean; text: string } | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  if (media.status === 'requires_backend' || media.status === 'error') {
    const isError = media.status === 'error';
    return (
      <article className={`saree-enter rounded-2xl border saree-glass p-5 sm:p-6 ${isError ? 'border-rose-500/30' : 'border-[#22C55E]/20'}`}>
        <div className="flex items-start gap-3.5">
          <div className={`w-10 h-10 rounded-xl bg-[#07130F] border flex items-center justify-center shrink-0 ${isError ? 'border-rose-500/30' : 'border-[#22C55E]/25'}`}>
            <Info className={`w-5 h-5 ${isError ? 'text-rose-400' : 'text-[#86EFAC]'}`} />
          </div>
          <div className="space-y-1.5 min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3A8]">
              <span dir="ltr">{media.source}</span>
            </div>
            <h3 className="text-base font-semibold text-[#F0FDF4]">
              {isError ? t('preview.errorTitle') : t('preview.backendNeededTitle')}
            </h3>
            <p dir="auto" className="text-sm text-[#94A3A8] leading-relaxed">
              {media.message || t('preview.backendNeededDefault')}
            </p>
            {!isError && (
              <p className="text-xs text-[#86EFAC]/85 pt-1">{t('preview.tryDifferent')}</p>
            )}
          </div>
        </div>
      </article>
    );
  }

  const KindIcon = getKindIcon(media.kind);
  const selectedOption =
    media.options.find((o) => o.id === selectedOptionId) || media.options[0];
  const canPlay = (media.kind === 'video' || media.kind === 'audio') && !media.serverBacked;
  const playSrc =
    media.serverBacked && selectedOption
      ? buildServerDownloadUrl(
          media.url,
          selectedOption.id,
          customName,
          selectedOption.format.toLowerCase(),
          'inline'
        )
      : media.url;

  const handleCaptureFrame = (format: 'png' | 'jpeg') => {
    setSnapshotNote(null);
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setSnapshotNote({ ok: false, text: t('preview.snapshotBlocked') });
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const mime = format === 'png' ? 'image/png' : 'image/jpeg';
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            setSnapshotNote({ ok: false, text: t('preview.snapshotBlocked') });
            return;
          }
          const stem = sanitizeFileName(customName).replace(/\.[^.]+$/, '');
          const ext = format === 'png' ? 'png' : 'jpg';
          downloadBlob(blob, `${stem}-frame.${ext}`);
          setSnapshotNote({ ok: true, text: t('preview.snapshotSaved') });
        },
        mime,
        0.92
      );
    } catch {
      setSnapshotNote({ ok: false, text: t('preview.snapshotBlocked') });
    }
  };

  const handleDownloadClick = () => {
    if (!selectedOption) return;
    const ext = selectedOption.format.toLowerCase();
    const safeName = sanitizeFileName(customName, ext);
    onDownload(media, selectedOption, safeName);
  };

  return (
    <article className="saree-enter saree-card-3d rounded-2xl border border-[#22C55E]/25 saree-glass p-5 sm:p-6 space-y-5">
      <div className="flex flex-col sm:flex-row gap-5">
        {/* Thumbnail */}
        <div className="w-full sm:w-52 h-36 sm:h-32 rounded-xl overflow-hidden border border-[#22C55E]/20 bg-[#07130F] flex items-center justify-center shrink-0 relative group">
          {media.thumbnail && !thumbFailed ? (
            <img
              src={media.thumbnail}
              alt={media.title}
              referrerPolicy="no-referrer"
              onError={() => setThumbFailed(true)}
              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-[#86EFAC]/75">
              <KindIcon className="w-8 h-8" />
              <span className="font-mono text-xs uppercase tracking-wider text-[#94A3A8]">
                {selectedOption?.format || media.kind}
              </span>
            </div>
          )}

          {canPlay && (
            <button
              type="button"
              onClick={() => {
                setShowPlayer((v) => !v);
                setSnapshotNote(null);
              }}
              aria-label={showPlayer ? t('preview.hidePreview') : t('preview.playPreview')}
              className="absolute inset-0 bg-[#07130F]/45 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity cursor-pointer"
            >
              <span className="w-11 h-11 rounded-full bg-[#22C55E] text-[#07130F] flex items-center justify-center shadow-[0_0_24px_rgba(34,197,94,0.65)]">
                {showPlayer ? (
                  <Square className="w-4 h-4 fill-current" />
                ) : (
                  <Play className="w-4 h-4 fill-current ms-0.5" />
                )}
              </span>
            </button>
          )}
        </div>

        {/* Metadata & Controls */}
        <div className="flex-1 min-w-0 flex flex-col justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-[#86EFAC] font-medium">{t('preview.readyBadge')}</span>
                <span aria-hidden="true" className="text-[#94A3A8]">·</span>
                <span className="text-[#94A3A8]">{media.source}</span>
              </div>

              {canPlay && (
                <button
                  type="button"
                  onClick={() => {
                    setShowPlayer((v) => !v);
                    setSnapshotNote(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#86EFAC] hover:text-[#F0FDF4] transition-colors cursor-pointer"
                >
                  {showPlayer ? <Square className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current" />}
                  <span>{showPlayer ? t('preview.hidePreview') : t('preview.playPreview')}</span>
                </button>
              )}
            </div>

            <h3 className="text-lg font-bold text-[#F0FDF4] leading-snug break-words">
              {media.title}
            </h3>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#94A3A8] font-mono tabular-nums">
              {media.durationSeconds ? (
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#22C55E]" />
                  {formatDuration(media.durationSeconds)}
                </span>
              ) : null}
              {media.width && media.height ? (
                <span className="inline-flex items-center gap-1.5">
                  <Maximize2 className="w-3.5 h-3.5 text-[#22C55E]" />
                  {media.width}×{media.height}
                </span>
              ) : null}
              <span>
                {media.sizeBytes ? formatBytes(media.sizeBytes) : t('preview.sizeUnknown')}
              </span>
            </div>
          </div>

          {/* Custom filename + format + Download */}
          <div className="space-y-3">
            <div className="relative">
              <Pencil className="w-3.5 h-3.5 text-[#22C55E]/80 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                dir="ltr"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                aria-label={t('preview.fileNameLabel')}
                placeholder={t('preview.fileNameLabel')}
                className="w-full rounded-xl border border-[#22C55E]/20 bg-[#07130F]/85 ps-9 pe-3 py-2 text-xs font-mono text-[#F0FDF4] placeholder:text-[#94A3A8]/50 focus:border-[#22C55E] focus:outline-none transition-colors"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
              {media.options.length > 0 && (
                <select
                  value={selectedOptionId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedOptionId(nextId);
                    const nextOpt = media.options.find((o) => o.id === nextId);
                    if (nextOpt) {
                      setCustomName((prev) =>
                        sanitizeFileName(prev, nextOpt.format.toLowerCase())
                      );
                    }
                  }}
                  aria-label={t('preview.quality')}
                  className="rounded-xl border border-[#22C55E]/25 bg-[#07130F] px-3.5 py-2.5 text-xs font-medium text-[#F0FDF4] focus:border-[#22C55E] focus:outline-none"
                >
                  {media.options.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={handleDownloadClick}
                className="saree-glow-btn inline-flex items-center justify-center gap-2 rounded-xl bg-[#22C55E] px-6 py-2.5 text-sm font-bold text-[#07130F] hover:bg-[#86EFAC] active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap sm:ms-auto"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>
                  {media.corsReadable ? t('preview.downloadBtn') : t('preview.openDirectBtn')}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Expandable In-App Media Player + Frame Snapshot */}
      {showPlayer && canPlay && (
        <div className="saree-enter pt-4 border-t border-[#22C55E]/15 space-y-3">
          {media.kind === 'video' ? (
            <>
              <video
                ref={videoRef}
                src={playSrc}
                controls
                playsInline
                crossOrigin={media.corsReadable ? 'anonymous' : undefined}
                className="w-full max-h-[380px] rounded-xl border border-[#22C55E]/20 bg-[#07130F]"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCaptureFrame('png')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#22C55E]/25 bg-[#07130F]/80 px-3 py-1.5 text-xs font-medium text-[#86EFAC] hover:border-[#22C55E]/60 hover:bg-[#122A20] transition-all cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>{t('preview.capturePng')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCaptureFrame('jpeg')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#22C55E]/25 bg-[#07130F]/80 px-3 py-1.5 text-xs font-medium text-[#86EFAC] hover:border-[#22C55E]/60 hover:bg-[#122A20] transition-all cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>{t('preview.captureJpg')}</span>
                  </button>
                </div>

                {snapshotNote && (
                  <p
                    className={`text-xs font-medium ${
                      snapshotNote.ok ? 'text-[#22C55E]' : 'text-amber-300'
                    }`}
                  >
                    {snapshotNote.text}
                  </p>
                )}
              </div>
            </>
          ) : (
            <audio
              src={playSrc}
              controls
              className="w-full rounded-xl"
            />
          )}
        </div>
      )}

      {!media.corsReadable && (
        <div className="flex items-start gap-2 pt-3 border-t border-[#22C55E]/15 text-xs text-[#94A3A8] leading-relaxed">
          <Info className="w-4 h-4 text-[#86EFAC] shrink-0 mt-0.5" />
          <span>{t('preview.corsNotice')}</span>
        </div>
      )}
    </article>
  );
};
