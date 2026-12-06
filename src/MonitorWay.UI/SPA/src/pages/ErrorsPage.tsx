import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import { EmptyState, LoadingRows } from '@kododo-dev/way-shell';
import { fetchErrors, fetchErrorStats } from '../api/api';
import type { ErrorRow, ErrorStats } from '../api/api.model';
import Header from '../components/Header';
import RowLink from '../components/RowLink';
import SearchInput from '../components/SearchInput';
import ServicePicker from '../components/ServicePicker';
import Sparkline from '../components/Sparkline';
import { useServices } from '../hooks/useServices';
import { cardSx, headSx } from '../utils/card';
import { useI18n } from '../i18n/i18n';
import { formatCount, formatDuration, firstLine } from '../utils/format';
import { shortType } from '../utils/errors';
import { serviceOf, withService } from '../utils/search';

const REFRESH_MS = 5_000;
type Sort = 'recent' | 'count';

/** The exceptions of the application grouped by type and place, the latest or the most frequent first. */
const ErrorsPage = () => {
  const theme = useTheme();
  const { t } = useI18n();
  const compact = useMediaQuery(theme.breakpoints.down('md'));

  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(() => params.get('q') ?? '');
  const [sort, setSort] = useState<Sort>(() => (params.get('sort') === 'count' ? 'count' : 'recent'));
  const [query, setQuery] = useState(() => text.trim());
  // The rows with the query and moment they were read for: ages are counted from that moment.
  const [loaded, setLoaded] = useState<{ key: string; rows: ErrorRow[]; error: string | null; at: number } | null>(null);
  const [stats, setStats] = useState<ErrorStats | null>(null);
  const services = useServices();
  const key = `${sort}:${query}`;

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [text]);

  useEffect(() => {
    const next = new URLSearchParams();
    if (query) next.set('q', query);
    if (sort === 'count') next.set('sort', 'count');
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [query, sort, params, setParams]);

  useEffect(() => {
    let active = true;
    const load = () => {
      fetchErrors({ text: query || undefined }, sort)
        .then(page => { if (active) setLoaded({ key, rows: page.errors, error: page.error ?? null, at: Date.now() }); })
        .catch(e => { if (active) setLoaded(prev => ({ key, rows: prev?.key === key ? prev.rows : [], error: String(e), at: Date.now() })); });
      fetchErrorStats().then(s => { if (active) setStats(s); }).catch(() => {});
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [query, sort, key]);

  const rows = loaded?.key === key ? loaded.rows : [];
  const now = loaded?.at ?? 0;
  const border = theme.palette.divider;
  const columns = compact ? '1fr 56px 80px' : 'minmax(0, 1fr) minmax(0, 220px) 72px 110px 100px';
  const emptyText = loaded?.key !== key ? t.loading : query ? t.noErrorMatches : t.noErrors;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <Header title={t.errors}>
        <SearchInput value={text} onChange={setText} placeholder={t.errorsSearchPlaceholder} help={t.errorsSearchHelp} />
      </Header>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: { xs: 2, md: 3.5 }, pb: 1.5, flexWrap: 'wrap' }}>
        <ServicePicker services={services} value={serviceOf(text)} onChange={s => setText(prev => withService(prev, s))} />
        <ToggleButtonGroup aria-label={t.sort} sx={{ bgcolor: 'background.paper' }} size="small" exclusive value={sort} onChange={(_, value: Sort | null) => value && setSort(value)}>
          <ToggleButton value="recent" sx={{ px: 1.25, whiteSpace: 'nowrap' }}>{t.sortRecent}</ToggleButton>
          <ToggleButton value="count" sx={{ px: 1.25, whiteSpace: 'nowrap' }}>{t.sortCount}</ToggleButton>
        </ToggleButtonGroup>
        <Box sx={{ flex: 1 }} />
        {stats && (
          <Typography sx={{ fontSize: '0.8125rem', color: theme.palette.text.secondary, whiteSpace: 'nowrap' }}>
            {t.groupsKept(formatCount(stats.groups))} · {t.occurrenceCount(stats.occurrences)}
          </Typography>
        )}
      </Box>

      {stats && !stats.exported && <Alert severity="info" sx={{ mx: { xs: 2, md: 3.5 }, mb: 1.5 }}>{t.errorsNotExported}</Alert>}
      {loaded?.key === key && loaded.error && <Alert severity="error" sx={{ mx: { xs: 2, md: 3.5 }, mb: 1.5 }}>{loaded.error}</Alert>}

      <Box component="section" sx={cardSx}>
        <Box sx={{ ...headSx, display: 'grid', gridTemplateColumns: columns, gap: 1.5, px: 2 }}>
          <span>{t.errorColumns.error}</span>
          {!compact && <span>{t.errorColumns.where}</span>}
          <Box component="span" sx={{ textAlign: 'right' }}>{t.errorColumns.count}</Box>
          {!compact && <span>{t.errorColumns.trend}</span>}
          <span>{t.errorColumns.last}</span>
        </Box>

        {rows.length === 0 && (
          loaded?.key !== key ? <LoadingRows /> : (
            <EmptyState title={emptyText} action={query ? <Button variant="outlined" color="inherit" onClick={() => setText('')}>{t.clearFilters}</Button> : undefined} />
          )
        )}

        {rows.map(row => (
          <RowLink
            key={row.fingerprint}
            path={`errors/${row.fingerprint}`}
            data-testid="error-row"
            data-fingerprint={row.fingerprint}
            sx={{
              display: 'grid', gridTemplateColumns: columns, gap: 1.5, alignItems: 'center', px: 2, py: 1.25,
              '&:not(:last-child)': { borderBottom: `1px solid ${border}` },
            }}
          >
            <Box sx={{ minWidth: 0 }}>
              <Tooltip title={row.type} placement="top-start">
                <Box component="span" sx={{ fontWeight: 600 }}>{shortType(row.type)}</Box>
              </Tooltip>
              <Box sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.8125rem', color: theme.palette.text.secondary }}>
                {firstLine(row.message)}
              </Box>
            </Box>
            {!compact && (
              <Box sx={{ minWidth: 0, fontSize: '0.8125rem' }}>
                <Box sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.endpoints[0] ?? ''}</Box>
                <Box sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: theme.palette.text.secondary }}>
                  {row.services.join(', ')}
                </Box>
              </Box>
            )}
            <Box sx={{ textAlign: 'right', fontWeight: 600 }}>{formatCount(row.count)}</Box>
            {!compact && <Sparkline values={row.trend} width={96} height={20} />}
            <Box sx={{ fontSize: '0.8125rem', color: theme.palette.text.secondary, whiteSpace: 'nowrap' }}>
              {t.ago(formatDuration(Math.max(0, (now - Date.parse(row.lastSeen)) / 1000)))}
            </Box>
          </RowLink>
        ))}
      </Box>
    </Box>
  );
};

export default ErrorsPage;
