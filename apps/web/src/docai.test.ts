import { describe, expect, it } from 'vitest';
import { docAiEn } from './i18n/docai.en';
import { docAiSv } from './i18n/docai.sv';

describe('AI-generated documents (demo client)', () => {
  it('marks uploads made with AI and has no AI drafting in the demo', async () => {
    const store = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const { mockApi } = await import('./api/mock');
    await mockApi.login({ username: 'admin', password: 'admin' });
    const file = new File(['made with an AI tool'], 'guide.txt', { type: 'text/plain' });
    const doc = await mockApi.uploadDocument('m1', { file, title: 'AI quick guide', category: 'manual', visibility: 'internal', aiGenerated: true });
    expect(doc.aiGenerated).toBe(true);
    const plain = await mockApi.uploadDocument('m1', { file, title: 'Hand-written guide', category: 'manual', visibility: 'internal' });
    expect(plain.aiGenerated).toBeUndefined();
    expect((await mockApi.listDocuments('m1')).find((d) => d.title === 'AI quick guide')?.aiGenerated).toBe(true);
    expect(await mockApi.listDocumentDrafts('m1')).toEqual([]);
    await expect(mockApi.createDocumentDraft('m1', { kind: 'troubleshooting' })).rejects.toMatchObject({ status: 503 });
  });

  it('loads the Documents tab first without a circular-import crash (blank app)', async () => {
    // The app imports DocumentsTab before AiDocuments; AiDocuments must not read DocumentsTab's exports at load time.
    const tab = await import('./documents/DocumentsTab');
    const ai = await import('./documents/AiDocuments');
    expect(typeof tab.DocumentsTab).toBe('function');
    expect(typeof ai.AiDocuments).toBe('function');
  });

  it('has every string in both languages', () => {
    expect(Object.keys(docAiEn).sort()).toEqual(Object.keys(docAiSv).sort());
    expect(Object.values(docAiEn).every((v) => v.trim().length > 0)).toBe(true);
  });
});
