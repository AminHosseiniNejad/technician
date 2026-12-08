import { useUnresolved } from '../api/hooks';
import { useT } from '../i18n';
import { Empty, ErrorBox, Icon, Loading } from '../util/Status';
import { useCode } from './CodeContext';
import { LocationList } from './LocationList';

export function UnresolvedList() {
  const t = useT();
  const { versionId } = useCode();
  const list = useUnresolved(versionId);
  return (
    <div className="unresolved">
      <h3 className="side-heading">{t('code.unresolvedTitle')}</h3>
      <p className="notice notice-warn small">
        <Icon name="warn" /> {t('code.unresolvedExplain')}
      </p>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorBox error={list.error} />
      ) : list.data.length === 0 ? (
        <Empty>{t('code.unresolvedNone')}</Empty>
      ) : (
        <LocationList locations={list.data} />
      )}
    </div>
  );
}
