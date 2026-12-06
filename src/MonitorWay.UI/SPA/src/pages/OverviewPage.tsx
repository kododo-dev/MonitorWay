import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import { chartColors, LoadingRows, pageSx, Section, useShell } from '@kododo-dev/way-shell';
import { fetchErrors, fetchServiceOverview } from '../api/api';
import type { ErrorRow, RouteStats, ServiceOverview } from '../api/api.model';
import Header from '../components/Header';
import Sparkline from '../components/Sparkline';
import RangeButtons from '../components/RangeButtons';
import RowLink from '../components/RowLink';
import ServicePicker from '../components/ServicePicker';
import TimeChart from '../components/TimeChart';
import { useChartRange } from '../hooks/useChartRange';
import { useServices } from '../hooks/useServices';
import { useI18n } from '../i18n/i18n';
import { shortType } from '../utils/errors';
import { firstLine, formatCount, formatDuration } from '../utils/format';
import { fieldToken } from '../utils/search';
import { formatMs } from '../utils/traces';
import { formatNumber } from '../utils/units';
import { firstDataIndex, formatDataStart } from '../utils/fromData';

const REFRESH_MS = 10_000;
// Each term may match a different span of the trace, so a request whose outgoing call got a 5xx is listed too.
const SERVER_ERRORS = 'kind:server http.response.status_code:5*';

/** The health of the application at a glance: requests, server errors and durations, per route, and the latest errors. */
const OverviewPage = () => {
  const theme = useTheme();
  const { t, lang } = useI18n();
  const { navigate, wayId } = useShell();
  const compact = useMediaQuery(theme.breakpoints.down('md'));
  const [range, setRange, bounds] = useChartRange();
  const [params, setParams] = useSearchParams();
  const service = params.get('svc');
  const services = useServices();
  const setService = (svc: string | null) => setParams(prev => {
    const next = new URLSearchParams(prev);
    if (svc) next.set('svc', svc);
    else next.delete('svc');
    return next;
  }, { replace: true });
  const [loaded, setLoaded] = useState<{ overview: ServiceOverview; errors: ErrorRow[]; at: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      const { from, to } = bounds();
      Promise.all([
        fetchServiceOverview(from, to, service),
        fetchErrors({ text: service ? fieldToken('service', service) : undefined, from, to }, 'recent', 5).catch(() => ({ errors: [] })),
      ])
        .then(([overview, errors]) => {
          if (!active) return;
          setLoaded({ overview, errors: errors.errors, at: Date.now() });
          setFailure(null);
        })
        .catch(e => { if (active) setFailure(String(e)); });
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [bounds, service]);

  const loadedOverview = loaded?.overview;
  const { overview, skipped } = useMemo(() => {
    if (!loadedOverview) return { overview: undefined, skipped: 0 };
    const o = loadedOverview;
    const start = firstDataIndex(o.times.length, i => (o.requests[i] ?? 0) > 0 || o.p50[i] != null);
    if (start === 0) return { overview: o, skipped: 0 };
    const cut = <T,>(values: T[]) => values.slice(start);
    return {
      overview: { ...o, times: cut(o.times), requests: cut(o.requests), errors: cut(o.errors), p50: cut(o.p50), p95: cut(o.p95), p99: cut(o.p99) },
      skipped: start,
    };
  }, [loadedOverview]);
  const border = theme.palette.divider;
  const secondsMs = (v: number | null) => (v === null ? '-' : formatMs(v * 1000));
  const tracesIn = (from: number, to: number) => {
    const query = new URLSearchParams({ from: new Date(from * 1000).toISOString(), to: new Date(to * 1000).toISOString() });
    if (service) query.set('q', fieldToken('service', service));
    navigate(wayId, `traces?${query}`);
  };
  const tracesPath = (...tokens: (string | null)[]) => {
    const { from, to } = bounds();
    const query = new URLSearchParams({ q: tokens.filter(Boolean).join(' '), from, to: to ?? new Date().toISOString() });
    return `traces?${query}`;
  };
  const routeTraces = (route: RouteStats) =>
    navigate(wayId, tracesPath(route.service ? fieldToken('service', route.service) : null, fieldToken('http.route', route.route)));

  const requestSeries = useMemo(() => overview ? [
    { label: t.requests, values: overview.requests, color: chartColors(theme.palette.mode)[0] },
    { label: t.errorsSeries, values: overview.errors, color: theme.palette.error.main },
  ] : [], [overview, t, theme]);
  const latencySeries = useMemo(() => overview ? [
    { label: 'p50', values: overview.p50, color: chartColors(theme.palette.mode)[0] },
    { label: 'p95', values: overview.p95, color: chartColors(theme.palette.mode)[1] },
    { label: 'p99', values: overview.p99, color: chartColors(theme.palette.mode)[2] },
  ] : [], [overview, theme]);

  const label = { fontSize: '1rem', fontWeight: 600, mb: 1 } as const;
  const panel = { background: theme.palette.background.paper, border: `1px solid ${border}`, borderRadius: '10px', p: 2.5, minWidth: 0 } as const;
  const errorRate = overview && overview.totalRequests > 0 ? (overview.totalErrors / overview.totalRequests) * 100 : 0;
  // Per second of the part of the range with requests: an application started a minute ago has not been idle for an hour.
  const first = overview ? overview.requests.findIndex(r => (r ?? 0) > 0) : -1;
  const counts = (values: (number | null)[]) => values.map(v => v ?? 0);
  const slowest = overview ? Math.max(0, ...overview.routes.map(r => r.p95 ?? 0)) : 0;
  const activeSeconds = overview && first >= 0 ? (overview.times.length - first) * overview.resolutionSeconds : 1;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <Header title={t.overview}>
        <ServicePicker services={services} value={service} onChange={setService} />
        <RangeButtons value={range} onChange={setRange} />
      </Header>

      {failure && <Alert severity="error" sx={{ mx: { xs: 2, md: 3.5 }, mb: 1.5 }}>{t.loadError}</Alert>}
      {overview && !overview.exported && <Alert severity="info" sx={{ mx: { xs: 2, md: 3.5 }, mb: 1.5 }}>{t.metricsNotExported}</Alert>}
      {overview && overview.exported && !overview.available && <Alert severity="info" sx={{ mx: { xs: 2, md: 3.5 }, mb: 1.5 }}>{t.overviewUnavailable}</Alert>}

      <Box sx={{ ...pageSx, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {!loaded && !failure && <Section flush><LoadingRows /></Section>}
        {overview?.available && (
          <>
            <Box sx={{ display: 'grid', gridTemplateColumns: compact ? 'repeat(2, 1fr)' : 'repeat(5, 1fr)', gap: 1.5 }}>
              <Tile title={t.requests} value={formatCount(overview.totalRequests)}
                note={t.perSecond(formatNumber(overview.totalRequests / activeSeconds))}
                chart={<Sparkline values={counts(overview.requests)} width={160} height={28} color={chartColors(theme.palette.mode)[0]} stretch />} />
              <Tile title={t.serverErrors} value={`${formatNumber(Math.round(errorRate * 100) / 100)}%`}
                note={overview.totalErrors > 0 ? t.seeErrors(formatCount(overview.totalErrors)) : formatCount(overview.totalErrors)} danger={overview.totalErrors > 0}
                path={overview.totalErrors > 0 ? tracesPath(service ? fieldToken('service', service) : null, SERVER_ERRORS) : undefined}
                chart={<Sparkline values={counts(overview.errors)} width={160} height={28} stretch />} />
              <Tile title={`${t.duration} p50`} value={secondsMs(overview.totalP50)} />
              <Tile title={`${t.duration} p95`} value={secondsMs(overview.totalP95)} />
              <Tile title={`${t.duration} p99`} value={secondsMs(overview.totalP99)} />
            </Box>

            <Box sx={{ display: 'grid', gridTemplateColumns: compact ? '1fr' : '1fr 1fr', gap: 1.5 }}>
              <Box sx={panel} data-testid="requests-chart">
                <Typography component="h2" sx={label}>{t.requestsChart}</Typography>
                <TimeChart times={overview.times} series={requestSeries} format={v => formatNumber(v)} bars height={180} onSelect={tracesIn} />
              </Box>
              <Box sx={panel} data-testid="latency-chart">
                <Typography component="h2" sx={label}>{t.latencyChart}</Typography>
                <TimeChart times={overview.times} series={latencySeries} format={v => formatMs(v * 1000)} height={180} onSelect={tracesIn} />
              </Box>
            </Box>
            <Typography sx={{ fontSize: '0.8125rem', color: theme.palette.text.secondary, mt: -1 }}>
              {skipped > 0 && `${t.dataFrom(formatDataStart(overview.times[0], (overview.times.length + skipped) * overview.resolutionSeconds, lang),
                formatDuration(overview.times.length * overview.resolutionSeconds), formatDuration((overview.times.length + skipped) * overview.resolutionSeconds))} `}
              {t.dragHint}
            </Typography>

            <Box sx={panel}>
              <Typography component="h2" sx={label}>{t.routes}</Typography>
              {overview.routes.length === 0 && <Typography sx={{ fontSize: '0.875rem', color: theme.palette.text.secondary }}>{t.noRequests}</Typography>}
              <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8125rem' }}>
                {overview.routes.length > 0 && (
                  <thead>
                    <Box component="tr" sx={{ color: theme.palette.text.secondary, fontSize: '0.8125rem' }}>
                      <Box component="th" sx={{ textAlign: 'left', fontWeight: 400, pb: 0.5 }}>{t.routeColumns.route}</Box>
                      <Box component="th" sx={{ textAlign: 'right', fontWeight: 400 }}>{t.routeColumns.requests}</Box>
                      <Box component="th" sx={{ textAlign: 'right', fontWeight: 400 }}>{t.routeColumns.errors}</Box>
                      {!compact && <Box component="th" sx={{ textAlign: 'right', fontWeight: 400 }}>p50</Box>}
                      <Box component="th" sx={{ textAlign: 'right', fontWeight: 400 }}>p95</Box>
                      {!compact && <Box component="th" sx={{ textAlign: 'right', fontWeight: 400 }}>p99</Box>}
                    </Box>
                  </thead>
                )}
                <tbody>
                  {overview.routes.map(route => (
                    <Box component="tr" key={`${route.service} ${route.method} ${route.route}`} data-testid="route-row" title={t.routeTraces}
                      onClick={() => routeTraces(route)}
                      sx={{ cursor: 'pointer', borderTop: `1px solid ${border}`, '&:hover': { background: theme.palette.action.hover } }}>
                      <Box component="td" sx={{ py: 1, wordBreak: 'break-all' }}>
                        {services.length > 1 && !service && route.service && (
                          <Box component="span" sx={{ color: theme.palette.text.secondary, mr: 1 }}>{route.service}</Box>
                        )}
                        <Box component="span" sx={{ color: theme.palette.text.secondary, mr: 1 }}>{route.method}</Box><Link component="button" color="inherit" underline="hover" onClick={e => { e.stopPropagation(); routeTraces(route); }} sx={{ textAlign: 'left', fontSize: 'inherit', overflowWrap: 'anywhere' }}>{route.route}</Link>
                      </Box>
                      <Box component="td" sx={{ textAlign: 'right' }}>{formatCount(route.requests)}</Box>
                      <Box component="td" sx={{ textAlign: 'right', color: route.errors > 0 ? theme.palette.error.main : undefined }}>
                        {route.errors > 0 ? `${formatCount(route.errors)} (${formatNumber(Math.round((route.errors / Math.max(1, route.requests)) * 1000) / 10)}%)` : '0'}
                      </Box>
                      {!compact && <Box component="td" sx={{ textAlign: 'right' }}>{secondsMs(route.p50)}</Box>}
                      <Box component="td" sx={{ textAlign: 'right', pl: compact ? 0 : 3 }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, justifyContent: 'flex-end' }}>
                          {!compact && slowest > 0 && (
                            <Box sx={{ width: 120, flex: 'none', display: 'flex' }} aria-hidden>
                              <Box sx={{ height: 6, borderRadius: 3, minWidth: 3, width: `${((route.p95 ?? 0) / slowest) * 100}%`,
                                bgcolor: (route.p95 ?? 0) >= 1 ? chartColors(theme.palette.mode)[1] : chartColors(theme.palette.mode)[0] }} />
                            </Box>
                          )}
                          <Box component="span" sx={{ minWidth: 60 }}>{secondsMs(route.p95)}</Box>
                        </Box>
                      </Box>
                      {!compact && <Box component="td" sx={{ textAlign: 'right' }}>{secondsMs(route.p99)}</Box>}
                    </Box>
                  ))}
                </tbody>
              </Box>
            </Box>
          </>
        )}

        {loaded && loaded.errors.length > 0 && (
          <Box sx={panel}>
            <Typography component="h2" sx={label}>{t.recentErrors}</Typography>
            {loaded.errors.map(error => (
              <RowLink key={error.fingerprint} data-testid="overview-error" path={`errors/${error.fingerprint}`}
                sx={{ display: 'flex', gap: 1.5, alignItems: 'baseline', py: 1, borderTop: `1px solid ${border}` }}>
                <Box sx={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{shortType(error.type)}</Box>
                <Box sx={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: theme.palette.text.secondary }}>
                  {firstLine(error.message)}
                </Box>
                <Box sx={{ whiteSpace: 'nowrap' }}>{t.allTimeCount(formatCount(error.count))}</Box>
                <Box sx={{ whiteSpace: 'nowrap', color: theme.palette.text.secondary, fontSize: '0.8125rem' }}>
                  {t.ago(formatDuration(Math.max(0, (loaded.at - Date.parse(error.lastSeen)) / 1000)))}
                </Box>
              </RowLink>
            ))}
          </Box>
        )}
      </Box>
    </Box>
  );
};

interface TileProps { title: string; value: string; note?: string; danger?: boolean; chart?: ReactNode; path?: string }

const Tile = ({ title, value, note, danger, chart, path }: TileProps) => {
  const theme = useTheme();
  const sx = { display: 'flex', flexDirection: 'column', gap: 0.25, bgcolor: 'background.paper', border: 1, borderColor: 'divider', borderRadius: '10px', px: 2.5, py: 2, minWidth: 0 } as const;
  const content = (
    <>
      <Typography sx={{ fontSize: '0.8125rem', fontWeight: 500, color: theme.palette.text.secondary }}>{title}</Typography>
      <Typography sx={{ fontSize: '1.625rem', fontWeight: 600, lineHeight: 1.3, color: danger ? theme.palette.error.main : undefined }}>{value}</Typography>
      {note && <Typography sx={{ fontSize: '0.8125rem', color: theme.palette.text.secondary }}>{note}</Typography>}
      {chart && <Box sx={{ mt: 'auto', pt: 1 }}>{chart}</Box>}
    </>
  );
  return path
    ? <RowLink data-testid="tile" path={path} sx={{ ...sx, textDecoration: 'none', color: 'inherit', '&:hover': { borderColor: theme.palette.text.secondary } }}>{content}</RowLink>
    : <Box data-testid="tile" sx={sx}>{content}</Box>;
};

export default OverviewPage;
