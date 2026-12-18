/** v0.15: plain text with its web addresses made clickable (http and https only; nothing else is interpreted). */
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/g;

export function LinkedText({ text }: { text: string }) {
  const parts: (string | { url: string })[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    // a sentence's final full stop or comma is not part of the address
    const url = m[0].replace(/[.,;:]+$/, '');
    parts.push(text.slice(last, m.index), { url });
    last = m.index + url.length;
  }
  parts.push(text.slice(last));
  return (
    <>
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          p
        ) : (
          <a key={i} href={p.url} target="_blank" rel="noreferrer noopener">
            {p.url}
          </a>
        ),
      )}
    </>
  );
}

/** A note saved from the AI assistant (its full conversation can be opened). */
export const isAssistantNote = (e: { type: string; title: string; body: string }) =>
  e.type === 'note' && (e.title.startsWith('Assistant: ') || /\/api\/logbook\/entries\/[0-9a-f-]{36}\/conversation/.test(e.body));
