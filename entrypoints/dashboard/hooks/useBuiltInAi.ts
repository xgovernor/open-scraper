import { useCallback, useEffect, useState } from 'react';
import {
  downloadBuiltInAiModel,
  probeBuiltInAiAvailability,
  type BuiltInAiAvailability
} from '../../../core/built-in-ai';
import type { AiLanguage } from '../../../shared/types';

export interface BuiltInAiState {
  availability: BuiltInAiAvailability;
  isDownloading: boolean;
  downloadProgress: number | null;
  triggerDownload: () => Promise<BuiltInAiAvailability>;
}

export function useBuiltInAi(
  shouldProbe: boolean,
  inputLanguage: AiLanguage = 'en',
  outputLanguage: AiLanguage = 'en'
): BuiltInAiState {
  const [availability, setAvailability] = useState<BuiltInAiAvailability>('unavailable');
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);

  useEffect(() => {
    if (!shouldProbe) return;
    let cancelled = false;
    void probeBuiltInAiAvailability({ inputLanguage, outputLanguage }).then((status) => {
      if (!cancelled) setAvailability(status);
    });
    return () => {
      cancelled = true;
    };
  }, [shouldProbe, inputLanguage, outputLanguage]);

  const triggerDownload = useCallback(async (): Promise<BuiltInAiAvailability> => {
    if (isDownloading) return availability;
    setIsDownloading(true);
    setAvailability('downloading');
    setDownloadProgress(0);
    try {
      const nextStatus = await downloadBuiltInAiModel(
        (pct) => setDownloadProgress(pct),
        { inputLanguage, outputLanguage }
      );
      setAvailability(nextStatus);
      return nextStatus;
    } finally {
      setIsDownloading(false);
      setDownloadProgress(null);
    }
  }, [availability, inputLanguage, isDownloading, outputLanguage]);

  return {
    availability,
    isDownloading,
    downloadProgress,
    triggerDownload
  };
}
