export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'error';

export interface TargetTab {
  id: number;
  url: string;
  title: string;
}

export interface PingResult {
  ok: boolean;
  pageUrl?: string;
  pageTitle?: string;
  message?: string;
}
