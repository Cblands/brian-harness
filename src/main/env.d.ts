declare module '*.md?raw' {
  const text: string;
  export default text;
}

declare module '*.sql?raw' {
  const sql: string;
  export default sql;
}
