/**
 * State wizard suggestions from tag names and comments (English, Swedish, German):
 * run bits, mode tags and operator-action triggers (E-stop, doors, safety).
 */
import type { StateSuggestion } from '@technician/api-contract';

export interface SuggestTag {
  key: string;
  label: string;
  comment?: string;
}

/** "Line_RunAuto" -> "line run auto"; keeps å ä ö ü ß. */
function words(s: string | undefined): string {
  return (s ?? '')
    .replace(/([a-zåäöü])([A-ZÅÄÖÜ])/g, '$1 $2')
    .replace(/([A-Za-zÅÄÖÜåäöü])(\d)/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9åäöüß]+/g, ' ')
    .trim();
}

const RULES: { role: StateSuggestion['role']; re: RegExp; what: string }[] = [
  {
    role: 'operator',
    re: /\b(e ?stop|estop|emergency( stop)?|n[öo]d ?stopp?|not ?halt|nothalt|not ?aus|door|doors|d[öo]rr(ar)?|lucka|luckor|t[üu]r|tuer|safety|s[äa]kerhet|sicherheit|guard|skydd|light ?curtain|ljusridå|schutzt[üu]r)\b/,
    what: 'E-stop, door or safety',
  },
  {
    role: 'mode',
    re: /\b(auto|automatic|automatik|automatisk|manual|manuell|manuellt|hand|handbetrieb|mode|l[äa]ge|betriebsart|driftl[äa]ge|setup|einrichten|st[äa]ll)\b/,
    what: 'operating mode',
  },
  {
    role: 'run',
    re: /\b(run|running|drift|i drift|produktion|production|producing|in betrieb|l[äa]uft|k[öo]r|k[öo]rs)\b/,
    what: 'running / production',
  },
];

/** One suggestion per tag (first matching role: operator, mode, run), sorted by role then key. */
export function suggestStates(tags: SuggestTag[]): StateSuggestion[] {
  const out: StateSuggestion[] = [];
  for (const tag of tags) {
    const name = words(tag.label || tag.key);
    const comment = words(tag.comment);
    for (const r of RULES) {
      const inName = r.re.exec(name);
      const inComment = inName ? null : r.re.exec(comment);
      const m = inName ?? inComment;
      if (!m) continue;
      const s: StateSuggestion = {
        key: tag.key,
        label: tag.label,
        role: r.role,
        reason: `${inName ? 'Name' : 'Comment'} mentions "${m[0]}" (${r.what})`,
      };
      if (tag.comment) s.comment = tag.comment;
      out.push(s);
      break;
    }
  }
  const order = { run: 0, mode: 1, operator: 2 } as const;
  return out.sort((a, b) => order[a.role] - order[b.role] || a.key.localeCompare(b.key));
}
