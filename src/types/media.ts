export interface MediaOption {
  id: string;
  format: string;
  quality: string;
  mimeType: string;
  sizeBytes: number | null;
  label: string;
}

export interface AnalyzedMedia {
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

export type QueueStatus = 'downloading' | 'direct' | 'completed' | 'failed' | 'cancelled';

export interface QueueItem {
  id: string;
  url: string;
  fileName: string;
  source: string;
  format: string;
  quality: string;
  kind: 'video' | 'audio' | 'image' | 'file';
  totalBytes: number | null;
  downloadedBytes: number;
  speedBps: number;
  etaSeconds: number | null;
  progress: number | null; // null when server blocks CORS progress tracking
  status: QueueStatus;
  optionId?: string;
  serverBacked?: boolean;
  error?: string;
  createdAt: number;
}

export interface HistoryRecord {
  id: string;
  url: string;
  fileName: string;
  source: string;
  format: string;
  quality: string;
  sizeBytes: number | null;
  status: 'completed' | 'direct' | 'failed' | 'cancelled';
  date: string;
}
