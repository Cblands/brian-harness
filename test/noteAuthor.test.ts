import { describe, expect, it } from 'vitest';
import { testDb } from './helpers/db';

describe('who wrote a note', () => {
  it('is a model unless the write says it was the user, and a save by the user makes it theirs', () => {
    const { repos } = testDb();
    const written = repos.brainNotes.create({ kind: 'investigation', title: 'P2 #101', body: 'Likely cause: pool exhausted.', sourceRef: 'opsgenie:a1' });
    expect(written.writtenBy).toBe('model');
    const typed = repos.brainNotes.create({ kind: 'note', title: 'Deploys', body: 'Never on Fridays.', sourceRef: null, writtenBy: 'user' });
    expect(typed.writtenBy).toBe('user');

    // Saving it in the Brain tab is the user reading it.
    expect(repos.brainNotes.update(written.id, { body: 'Likely cause: a slow query.', writtenBy: 'user' }).writtenBy).toBe('user');
    // The mark follows the text: a rename keeps it, and a body rewritten by a model is a model's again.
    expect(repos.brainNotes.update(typed.id, { title: 'Deploy rules' }).writtenBy).toBe('user');
    expect(repos.brainNotes.update(typed.id, { body: 'Deploy any day.' }).writtenBy).toBe('model');
    expect(repos.brainNotes.get(written.id)!.writtenBy).toBe('user');
  });
});
