export interface Persona {
  id: string;
  name: string;
  systemPrompt: string;
  /** Set for built-in personas (editable, not deletable). */
  builtinKey: string | null;
  createdAt: number;
  updatedAt: number;
}
