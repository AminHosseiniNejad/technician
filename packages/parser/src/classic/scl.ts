import type { DecodedFile, ParseContext } from '../types.js';
import { analyzeScl } from '../text/scl.js';
import { dedent, finishSourceBlocks, readSourceBlocks } from './awl.js';

/**
 * STEP 7 Classic .scl sources. Block framing, headers and declarations are the
 * same as in .awl sources (see awl.ts); the code after BEGIN becomes one
 * network (index 1, language SCL). Classic SCL writes locals without '#', so
 * the interface member names go to the analyser as localNames (done by
 * finishSourceBlocks).
 */
export function parseSclSource(ctx: ParseContext, file: DecodedFile): void {
  const blocks = readSourceBlocks(ctx, file, 'SCL');
  finishSourceBlocks(ctx, blocks, (sb, opts) => {
    const text = dedent(sb.code);
    sb.block.networks = [
      {
        index: 1,
        language: 'SCL',
        body: { kind: 'text', text },
        accesses: analyzeScl(text, opts),
      },
    ];
  });
}
