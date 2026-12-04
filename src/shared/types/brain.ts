export interface BrainNote {
  id: string;
  kind: string;
  title: string;
  body: string;
  sourceRef: string | null;
  createdAt: number;
  updatedAt: number;
}
