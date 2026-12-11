import { useCallback, useRef, useState } from 'react';
import type { DashboardListFramesResponse, FrameInfo } from '../../../shared/protocol';

export function useFrameInspection() {
  const [frames, setFrames] = useState<FrameInfo[]>([]);
  const [selectedFrameId, setSelectedFrameId] = useState<number>(0);
  const selectedFrameIdRef = useRef<number>(0);

  const selectFrame = useCallback((frameId: number) => {
    selectedFrameIdRef.current = frameId;
    setSelectedFrameId(frameId);
  }, []);

  const refreshFrames = useCallback(async (tabId: number): Promise<FrameInfo[]> => {
    try {
      const res = (await browser.runtime.sendMessage({
        type: 'DASHBOARD_LIST_FRAMES',
        tabId
      })) as DashboardListFramesResponse;
      if (!res.ok) {
        setFrames([]);
        return [];
      }
      setFrames(res.value.frames);
      return res.value.frames;
    } catch {
      setFrames([]);
      return [];
    }
  }, []);

  const clearFrames = useCallback(() => {
    setFrames([]);
    selectFrame(0);
  }, [selectFrame]);

  const ungrantedCrossOriginFrames = frames.filter(
    (f) => f.frameId > 0 && f.isCrossOrigin && f.requiresPermission
  );

  return {
    frames,
    selectedFrameId,
    selectedFrameIdRef,
    ungrantedCrossOriginFrames,
    selectFrame,
    refreshFrames,
    clearFrames
  };
}
