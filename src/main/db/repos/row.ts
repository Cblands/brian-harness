/** Row helpers shared by the repositories: SQLite values to the app's nullable types. */
export type Row = Record<string, unknown>;

export const bool = (v: unknown) => v === 1 || v === true;
export const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
