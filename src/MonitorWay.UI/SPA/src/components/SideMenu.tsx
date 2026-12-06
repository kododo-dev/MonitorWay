import { useParams } from 'react-router-dom';
import { WayMenu, WayMenuItem } from '@kododo-dev/way-shell';
import { useI18n } from '../i18n/i18n';

/** MonitorWay's views in the shell's side menu, one per signal. */
const SideMenu = () => {
  const { t } = useI18n();
  const path = useParams()['*'] ?? '';
  const items = [['overview', t.overview], ['logs', t.logs], ['traces', t.traces], ['errors', t.errors], ['metrics', t.metrics]];
  return (
    <WayMenu>
      {items.map(([to, label]) => <WayMenuItem key={to} path={to} label={label} selected={path === to || path.startsWith(`${to}/`)} />)}
    </WayMenu>
  );
};

export default SideMenu;
