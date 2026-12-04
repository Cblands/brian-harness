import { z } from 'zod';
import type { BrainSuggestion, ContextLogEntry } from '../brain';
import type { BrainHit, BrainNote } from '../types';
import { id } from './common';

export const notesRequests = {
  'notes:get': z.object({ id }),
  'brain:search': z.object({
    query: z.string().min(1).max(2000),
    kinds: z.array(z.string().min(1).max(40)).max(20).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  'brain:notes': z.object({
    kind: z.string().max(40).nullable().optional(),
    limit: z.number().int().min(1).max(500),
    offset: z.number().int().min(0).optional(),
  }),
  'brain:noteSave': z.object({
    id: id.nullable(),
    kind: z.string().min(1).max(40),
    title: z.string().min(1).max(300),
    body: z.string().max(200_000),
    sourceRef: z.string().max(2000).nullable().optional(),
  }),
  'brain:noteDelete': z.object({ id }),
  'brain:suggestions': z.void(),
  'brain:addSuggestion': z.object({ key: z.string().min(1).max(500) }),
  'brain:dismissSuggestion': z.object({ key: z.string().min(1).max(500) }),
  'brain:contextLog': z.object({ limit: z.number().int().min(1).max(500) }),
} as const;

export interface NotesResponses {
  'notes:get': BrainNote;
  'brain:search': { hits: BrainHit[]; vectors: boolean };
  'brain:notes': BrainNote[];
  'brain:noteSave': BrainNote;
  'brain:noteDelete': void;
  'brain:suggestions': BrainSuggestion[];
  'brain:addSuggestion': BrainNote;
  'brain:dismissSuggestion': void;
  'brain:contextLog': ContextLogEntry[];
}
