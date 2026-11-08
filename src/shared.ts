export type RecordKind = 'note' | 'task' | 'article' | 'link';
export type RecordStatus = 'pending' | 'organized' | 'error';
export type CollectionStatus = 'none' | 'pending' | 'saved' | 'error';

export interface NoteRecord {
  id: string;
  kind: RecordKind;
  title: string;
  content: string;
  source: string;
  revision: string;
  sourceAvailable: boolean;
  createdAt: string;
  updatedAt: string;
  date: string;
  tags: string[];
  status: RecordStatus;
  error: string | null;
  archivePath: string | null;
  url: string | null;
  collectedTitle: string | null;
  collectedContent: string | null;
  collectionStatus: CollectionStatus;
  collectionError: string | null;
  done: boolean;
  due: string | null;
}

export interface SourceDocument {
  path: string;
  label: string;
  content: string;
  revision: string;
}

export interface WorkspaceSnapshot {
  records: NoteRecord[];
  sources: SourceDocument[];
  tags: string[];
  timeZone: string;
  modelConfigured: boolean;
}

export interface OrganizeReport {
  organized: number;
  skipped: number;
  failed: number;
  errors: { id: string; title: string; message: string }[];
}

export interface CollectedArticle {
  url: string;
  title: string;
  content: string;
}

export interface TagInput {
  title: string;
  content: string;
}

export type Tagger = (input: TagInput) => Promise<string[]>;
export type Collector = (url: string) => Promise<CollectedArticle>;
