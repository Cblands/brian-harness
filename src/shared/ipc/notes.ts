import { z } from 'zod';
import type { BrainNote } from '../types';
import { id } from './common';

export const notesRequests = {
  'notes:get': z.object({ id }),
} as const;

export interface NotesResponses {
  'notes:get': BrainNote;
}
