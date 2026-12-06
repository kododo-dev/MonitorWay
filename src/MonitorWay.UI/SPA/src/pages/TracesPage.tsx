import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Chip from '@mui/material/Chip';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ToggleButton from '@mui/material/ToggleButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import { alpha, useTheme } from '@mui/material/styles';
import { EmptyState, LoadingRows, StatusTag } from '@kododo-dev/way-shell';
import { fetchTraces, fetchTraceStats } from '../api/api';
import type { TraceQuery, TraceRow, TraceStats } from '../api/api.model';
import Header from '../components/Header';
import LiveButton from '../components/LiveButton';
import RowLink from '../components/RowLink';
import SearchInput from '../components/SearchInput';
import ServicePicker from '../components/ServicePicker';
import { useServices } from '../hooks/useServices';
import { cardSx, headSx } from '../utils/card';
import { useI18n } from '../i18n/i18n';
import { formatBytes, formatCount, formatRowTime } from '../utils/format';
import { hasToken, serviceOf, toggleToken, withService } from '../utils/search';
import { formatMs, mergeNewest, readNewest, serviceColor } from '../utils/traces';

const toggleSx = { px: 1.25, whiteSpace: 'nowrap', bgcolor: 'background.paper' };
const PAGE = 100;
const CATCH_UP_PAGES = 5;
const REFRESH_MS = 3_000;
const ERRORS_TOKEN = 'status:error';

/** The stored traces, newest first, following new ones live; a click opens the trace. */
const TracesPage = () => {
  const theme = useTheme();
  const { t } = useI18n();
  const compact = useMediaQuery(theme.breakpoints.down('md'));

  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(() => params.get('q') ?? '');
  // A time window, e.g. dragged on a chart of the overview.
  const [timeWindow, setTimeWindow] = useState(() => {
    const from = params.get('from');
    const to = params.get('to');
    return from && to ? { from, to } : null;
  });
  const query = useDebouncedQuery(text, timeWindow);
  const [live, setLive] = useState(true);
  const services = useServices();
  const [rows, setRows] = useState<TraceRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<TraceStats | null>(null);
  // Which query the rows are for: a refresh that returns after the query changed is dropped.
  const queryKey = JSON.stringify(query);
  const current = useRef(queryKey);
  useEffect(() => {
    current.current = queryKey;
  }, [queryKey]);
  const loading = loadedKey !== queryKey;

  useEffect(() => {
    const next = new URLSearchParams();
    if (query.text) next.set('q', query.text);
    if (query.from && query.to) {
      next.set('from', query.from);
      next.set('to', query.to);
    }
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
  }, [query, params, setParams]);

  useEffect(() => {
    let active = true;
    const load = () => fetchTraceStats().then(s => { if (active) setStats(s); }).catch(() => {});
    load();
    const timer = window.setInterval(load, 5_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const newestId = useRef(0);
  useEffect(() => {
    newestId.current = rows[0]?.id ?? 0;
  }, [rows]);

  // The rows already loaded further back stay, without the traces stored again since. When more were stored than a few
  // pages, the list starts again from the newest, and older ones load on demand.
  const refresh = useCallback((replace: boolean) => {
    const key = queryKey;
    return readNewest(before => fetchTraces(query, before, PAGE), replace ? -1 : newestId.current, replace ? 1 : CATCH_UP_PAGES)
      .then(({ fresh, gap, error }) => {
        if (current.current !== key) return;
        setError(error);
        if (replace || gap) {
          setRows(fresh);
          setHasMore(gap);
          return;
        }
        setRows(prev => mergeNewest(prev, fresh));
      })
      .catch(e => { if (current.current === key) setError(String(e)); })
      .finally(() => { if (current.current === key) setLoadedKey(key); });
  }, [query, queryKey]);

  useEffect(() => {
    refresh(true);
  }, [refresh]);

  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => refresh(false), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [live, refresh]);

  const loadOlder = () => {
    if (!rows.length) return;
    const key = queryKey;
    // Pages go by id, the order traces were completed in; the list shows them by start.
    fetchTraces(query, Math.min(...rows.map(r => r.id)), PAGE).then(page => {
      if (current.current !== key) return;
      setRows(prev => [...prev, ...page.traces]);
      setHasMore(page.hasMore);
    }).catch(e => setError(String(e)));
  };

  const slowToken = stats ? `duration:>=${Math.round(stats.slowThresholdMs)}ms` : null;
  const errorsOnly = hasToken(text, ERRORS_TOKEN);
  const slowOnly = slowToken !== null && hasToken(text, slowToken);
  const maxDuration = useMemo(() => Math.max(1, ...rows.map(r => r.durationMs)), [rows]);
  // A slow trace is completed after quicker ones that started later; newest start first reads naturally.
  const sorted = useMemo(() => [...rows].sort((a, b) => b.start.localeCompare(a.start)), [rows]);
  const border = theme.palette.divider;
  const stored = stats?.pools.reduce((sum, p) => sum + p.count, 0) ?? 0;

  const columns = compact ? '92px 1fr 72px' : '150px 1fr 160px 110px 90px';
  const emptyText = loading ? t.loading : query.text || query.from ? t.noTraceMatches : t.noTraces;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <Header title={t.traces}>
        <SearchInput value={text} onChange={setText} placeholder={t.tracesSearchPlaceholder} help={t.tracesSearchHelp} />
        <LiveButton live={live} onToggle={() => setLive(v => !v)} />
      </Header>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: { xs: 2, md: 3.5 }, pb: 1.5, flexWrap: 'wrap' }}>
        <ServicePicker services={services} value={serviceOf(text)} onChange={s => setText(prev => withService(prev, s))} />
        <ToggleButton value="errors" size="small" selected={errorsOnly} onChange={() => setText(prev => toggleToken(prev, ERRORS_TOKEN))} sx={toggleSx}>{t.withErrors}</ToggleButton>
        {slowToken && stats && (
          <ToggleButton value="slow" size="small" selected={slowOnly} onChange={() => setText(prev => toggleToken(prev, slowToken))} sx={toggleSx}>{t.slow(formatMs(stats.slowThresholdMs))}</ToggleButton>
        )}
        {timeWindow && (
          <Chip
            variant="outlined"
            label={t.selectedRange(formatRowTime(timeWindow.from).slice(0, 14), formatRowTime(timeWindow.to).slice(0, 14))}
            onDelete={() => setTimeWindow(null)}
          />
        )}
        <Box sx={{ flex: 1 }} />
        {stats && (
          <Tooltip title={stats.pools.map(p => `${t.tracePools[p.name] ?? p.name}: ${formatCount(p.count)}`).join(' · ')}>
            <Typography sx={{ fontSize: '0.8125rem', color: theme.palette.text.secondary, whiteSpace: 'nowrap' }}>
              {t.tracesShown(formatCount(rows.length))} / {formatCount(stored)} · {t.memory} {formatBytes(stats.totalBytes)} / {formatBytes(stats.maxTotalBytes)}
            </Typography>
          </Tooltip>
        )}
      </Box>

      {stats && !stats.exported && <Alert severity="info" sx={{ mx: { xs: 2, md: 3.5 }, mb: 1.5 }}>{t.tracesNotExported}</Alert>}
      {error && <Alert severity="error" sx={{ mx: { xs: 2, md: 3.5 }, mb: 1.5 }}>{error}</Alert>}

      <Box component="section" sx={cardSx}>
        <Box sx={{ ...headSx, display: 'grid', gridTemplateColumns: columns, gap: 1.5, px: 2 }}>
          <span>{t.traceColumns.start}</span>
          <span>{t.traceColumns.name}</span>
          {!compact && <span>{t.traceColumns.service}</span>}
          <span>{t.traceColumns.duration}</span>
          {!compact && <span>{t.traceColumns.spans}</span>}
        </Box>

        {rows.length === 0 && (
          loading ? <LoadingRows /> : (
            <EmptyState title={emptyText} action={query.text || query.from ? <Button variant="outlined" color="inherit" onClick={() => { setText(''); setTimeWindow(null); }}>{t.clearFilters}</Button> : undefined} />
          )
        )}

        {sorted.map(row => (
          <RowLink
            key={row.traceId}
            path={`traces/${row.traceId}`}
            data-testid="trace-row"
            data-trace-id={row.traceId}
            data-errors={row.errorCount}
            sx={{
              display: 'grid', gridTemplateColumns: columns, gap: 1.5, alignItems: 'center', px: 2, py: 1, minHeight: 44,
              '&:not(:last-child)': { borderBottom: `1px solid ${border}` },
            }}
          >
            <Box sx={{ color: theme.palette.text.secondary, whiteSpace: 'nowrap', fontSize: '0.8125rem', fontVariantNumeric: 'tabular-nums' }}>
              {compact ? formatRowTime(row.start).slice(6, 14) : formatRowTime(row.start)}
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
              {row.errorCount > 0 && (
                <Tooltip title={t.errorCount(row.errorCount)}>
                  <ErrorOutlineIcon sx={{ fontSize: 16, color: theme.palette.error.main, flexShrink: 0 }} />
                </Tooltip>
              )}
              <Box sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>{row.name}</Box>
              {row.statusCode && (
                <StatusTag level={row.statusCode.startsWith('5') ? 'error' : row.statusCode.startsWith('4') ? 'warning' : 'neutral'}>{row.statusCode}</StatusTag>
              )}
            </Box>
            {!compact && (
              <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', minWidth: 0, overflow: 'hidden' }}>
                {row.services.map(service => (
                  <Box key={service} sx={{ display: 'flex', alignItems: 'center', gap: 0.5, whiteSpace: 'nowrap', fontSize: '0.8125rem' }}>
                    <Box sx={{ width: 8, height: 8, borderRadius: '50%', background: serviceColor(service, theme.palette.mode) }} />
                    {service}
                  </Box>
                ))}
              </Box>
            )}
            <Box sx={{ position: 'relative', height: 18, display: 'flex', alignItems: 'center' }}>
              <Box sx={{
                position: 'absolute', left: 0, top: 3, bottom: 3, borderRadius: 0.5,
                width: `${Math.max(2, (row.durationMs / maxDuration) * 100)}%`,
                background: alpha(row.errorCount > 0 ? theme.palette.error.main : theme.palette.primary.main, 0.18),
              }} />
              <Box sx={{ position: 'relative', pl: 0.5, fontSize: '0.8125rem', whiteSpace: 'nowrap' }}>{formatMs(row.durationMs)}</Box>
            </Box>
            {!compact && (
              <Box sx={{ fontSize: '0.8125rem', color: theme.palette.text.secondary, whiteSpace: 'nowrap' }}>
                {row.spanCount}
              </Box>
            )}
          </RowLink>
        ))}

        {hasMore && rows.length > 0 && (
          <Box sx={{ p: 1.5, textAlign: 'center' }}>
            <Button onClick={loadOlder}>{t.loadOlder}</Button>
          </Box>
        )}
      </Box>
    </Box>
  );
};

/** The query of the search text, once it has not changed for a moment, within the time window. */
function useDebouncedQuery(text: string, range: { from: string; to: string } | null): TraceQuery {
  const [debounced, setDebounced] = useState(() => text.trim() || undefined);
  useEffect(() => {
    const timer = globalThis.setTimeout(() => setDebounced(text.trim() || undefined), 300);
    return () => globalThis.clearTimeout(timer);
  }, [text]);
  return useMemo(() => ({ text: debounced, from: range?.from, to: range?.to }), [debounced, range]);
}

export default TracesPage;
