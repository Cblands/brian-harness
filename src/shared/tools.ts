/** A tool in Brian's registry (built-in or from an MCP server), as pickers list it. */
export interface BrianToolInfo {
  name: string;
  description: string;
  /** 'brian' or 'mcp:<server>'. */
  source: string;
  readOnly: boolean;
  /** Set for writes: the autonomy task kind their calls are proposed under. */
  taskKind: string | null;
}
