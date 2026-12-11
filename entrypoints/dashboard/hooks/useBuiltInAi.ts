import { useCallback, useEffect, useState } from 'react';
import {
  downloadBuiltInAiModel,
  probeBuiltInAiAvailability,
  type BuiltInAiAvailability
} from '../../../core/built-in-ai';

export interface BuiltInAiState {
  availability: BuiltInAiAvailability;
  isDownloading: boolean;
  downloadProgress: number | null;
  triggerDownload: () => Promise<BuiltInAiAvailability>;
}

export function useBuiltInAi(shouldProbe: boolean): BuiltInAiState {
  const [availability, setAvailability] = useState<BuiltInAiAvailability>('unavailable');
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);

  useEffect(() => {
    if (!shouldProbe) return;
    let cancelled = false;
    void probeBuiltInAiAvailability().then((status) => {
      if (!cancelled) setAvailability(status);
    });
    return () => {
      cancelled = true;
    };
  }, [shouldProbe]);

  const triggerDownload = useCallback(async (): Promise<BuiltInAiAvailability> => {
    if (isDownloading) return availability;
    setIsDownloading(true);
    setAvailability('downloading');
    setDownloadProgress(0);
    try {
      const nextStatus = await downloadBuiltInAiModel((pct) => setDownloadProgress(pct));
      setAvailability(nextStatus);
      return nextStatus;
    } finally {
      setIsDownloading(false);
      setDownloadProgress(null);
    }
  }, [availability, isDownloading]);

  return {
    availability,
    isDownloading,
    downloadProgress,
    triggerDownload
  };
}
