/** A tool in Brian's registry, as pickers list it. */
export interface BrianToolInfo {
  name: string;
  description: string;
  /** 'brian'. */
  source: string;
  readOnly: boolean;
  /** Set for writes: the autonomy task kind their calls are proposed under. */
  taskKind: string | null;
}
