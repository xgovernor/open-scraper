export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'error';

export interface TargetTab {
  id: number;
  url: string;
  title: string;
}

export interface PingResult {
  pageUrl: string;
  pageTitle: string;
}
