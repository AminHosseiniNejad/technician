import { describe, expect, it } from 'vitest';
import { parseMessageTexts } from '../../src/classic/messages.js';
import { fixtureFile, newContext, textFile } from './fixture.js';

describe('parseMessageTexts', () => {
  it('reads tab-separated texts per language', () => {
    const ctx = newContext();
    parseMessageTexts(ctx, fixtureFile('Texts/Messages.txt', 'classic-message-texts'));
    expect(ctx.model.alarms).toContainEqual({ id: '1', text: 'Motor overload', language: 'English', block: 'FB10' });
    expect(ctx.model.alarms).toContainEqual({ id: '2', text: 'Nödstopp intryckt', language: 'Swedish', block: 'FC2' });
    expect(ctx.model.alarms).toHaveLength(4);
  });

  it('reads semicolon-separated files and reports unknown layouts', () => {
    const ctx = newContext();
    parseMessageTexts(ctx, textFile('m.csv', 'classic-message-texts', 'ID;Meldetext Deutsch\n7;Motorschutz ausgelöst\n'));
    expect(ctx.model.alarms).toEqual([{ id: '7', text: 'Motorschutz ausgelöst', language: 'Deutsch' }]);
    const ctx2 = newContext();
    parseMessageTexts(ctx2, textFile('m.txt', 'classic-message-texts', 'ALARM_S something\nfoo'));
    expect(ctx2.model.alarms).toEqual([]);
    expect(ctx2.model.diagnostics[0]).toMatchObject({ severity: 'info', code: 'message-format-unknown' });
  });
});
