import type { AlarmCategory, MachineState } from '@technician/api-contract';
import { useT, type MessageKey } from '../i18n';
import { CATEGORIES } from './alarmUtil';

export const catName = (c: AlarmCategory) => `cat.${c}` as MessageKey;
export const catHelp = (c: AlarmCategory) => `cat.${c}.help` as MessageKey;
export const stateName = (s: MachineState) => `state.${s}` as MessageKey;

/** Category as text code + name (never colour alone); the explanation as tooltip. */
export function CategoryBadge({ category, withName = false }: { category: AlarmCategory; withName?: boolean }) {
  const t = useT();
  return (
    <span className={`badge cat cat-${category}`} title={`${category} ${t(catName(category))}: ${t(catHelp(category))}`}>
      {category}
      {withName ? ` ${t(catName(category))}` : <span className="visually-hidden"> {t(catName(category))}</span>}
    </span>
  );
}

/** Legend: every category with its one-line explanation. */
export function CategoryLegend() {
  const t = useT();
  return (
    <details className="cat-legend">
      <summary>{t('alarm.legend')}</summary>
      <dl>
        {CATEGORIES.map((c) => (
          <div key={c}>
            <dt>
              <CategoryBadge category={c} withName />
            </dt>
            <dd>{t(catHelp(c))}</dd>
          </div>
        ))}
      </dl>
      <p className="small muted">{t('alarm.legendNote')}</p>
    </details>
  );
}
