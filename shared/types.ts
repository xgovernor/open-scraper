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

export type FieldKind = 'text' | 'link' | 'image' | 'attribute';

export interface FieldDef {
  id: string;
  name: string;
  kind: FieldKind;
  selector: string;
  attribute?: string;
}

export interface ScrapedRow {
  [fieldId: string]: string;
}

export interface SelectionPreview {
  itemSelector: string;
  itemCount: number;
  fields: FieldDef[];
  rows: ScrapedRow[];
  pageUrl: string;
  pageTitle: string;
}

export interface SessionDraft {
  version: 1;
  createdAt: string;
  updatedAt: string;
  sourceUrl: string;
  pageTitle: string;
  itemSelector: string;
  fields: FieldDef[];
  dedupeKeyFieldId: string | null;
  previewRows: ScrapedRow[];
}
