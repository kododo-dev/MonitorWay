import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import { useTheme } from '@mui/material/styles';
import { chartColors, EmptyState, LoadingRows, SearchField } from '@kododo-dev/way-shell';
import { fetchMetrics, fetchMetricSeries, fetchMetricStats, fetchMetricTrends } from '../api/api';
import type { Instrument, MetricSeriesPage, MetricStats } from '../api/api.model';
import Header from '../components/Header';
import RangeButtons from '../components/RangeButtons';
import ServicePicker from '../components/ServicePicker';
import Sparkline from '../components/Sparkline';
import ValueLine from '../components/ValueLine';
import TimeChart from '../components/TimeChart';
import { useChartRange } from '../hooks/useChartRange';
import { useServices } from '../hooks/useServices';
import { cardSx } from '../utils/card';
import { useI18n } from '../i18n/i18n';
import { formatBytes, formatDuration } from '../utils/format';
import { formatValue, isRate, unitOf } from '../utils/units';
import { firstDataIndex, formatDataStart } from '../utils/fromData';

const REFRESH_MS = 10_000;

/** The instruments the application reports, and a chart of the chosen one: a statistic, grouped by an attribute. */
const MetricsPage = () => {
  const theme = useTheme();
  const { t } = useI18n();
  const compact = useMediaQuery(theme.breakpoints.down('md'));
  const [params, setParams] = useSearchParams();
  const [range, setRange, bounds] = useChartRange();
  const [instruments, setInstruments] = useState<Instrument[] | null>(null);
  const [stats, setStats] = useState<MetricStats | null>(null);
  const [trends, setTrends] = useState<Map<string, (number | null)[]>>(new Map());
  const [filter, setFilter] = useState('');
  const selectedKey = params.get('m');
  const service = params.get('svc');
  const services = useServices();
  const selected = instruments?.find(i => i.key === selectedKey) ?? null;

  const setParam = useCallback((values: Record<string, string | null>) => setParams(prev => {
    const next = new URLSearchParams(prev);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    return next;
  }, { replace: true }), [setParams]);

  // A short line of the last hour next to each metric, so what moves shows before it is opened.
  useEffect(() => {
    let active = true;
    const load = () => fetchMetricTrends(service)
      .then(list => { if (active) setTrends(new Map(list.map(x => [x.key, x.values]))); })
      .catch(() => {});
    load();
    const timer = window.setInterval(load, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [service]);

  useEffect(() => {
    let active = true;
    const load = () => {
      fetchMetrics().then(list => { if (active) setInstruments(list); }).catch(() => { if (active) setInstruments(prev => prev ?? []); });
      fetchMetricStats().then(s => { if (active) setStats(s); }).catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    const matching = (instruments ?? []).filter(i => words.every(w => `${i.meter} ${i.name} ${i.description ?? ''}`.toLowerCase().includes(w)));
    const meters = new Map<string, Instrument[]>();
    for (const instrument of matching) meters.set(instrument.meter, [...(meters.get(instrument.meter) ?? []), instrument]);
    return [...meters.entries()];
  }, [instruments, filter]);

  // On a wide screen the first metric is shown at once rather than an empty pane.
  const firstKey = shown[0]?.[1][0]?.key;
  useEffect(() => {
    if (!compact && !selectedKey && firstKey) setParam({ m: firstKey });
  }, [compact, selectedKey, firstKey, setParam]);

  const border = theme.palette.divider;
  const lineColor = chartColors(theme.palette.mode)[0];
  const list = (
    <Box sx={{ width: compact ? '100%' : 340, flexShrink: 0, borderRight: compact ? undefined : `1px solid ${border}`, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <Box sx={{ p: 1.5, borderBottom: `1px solid ${border}` }}>
        <SearchField value={filter} onChange={setFilter} label={t.metricsSearch} />
      </Box>
      <Box sx={{ flex: 1, overflow: 'auto' }}>
        {instruments === null && <LoadingRows />}
        {instruments?.length === 0 && <EmptyState title={t.noMetrics} />}
        {instruments !== null && instruments.length > 0 && shown.length === 0 && <EmptyState title={t.nothingFound} action={<Button variant="outlined" color="inherit" onClick={() => setFilter('')}>{t.clearFilters}</Button>} />}
        {shown.map(([meter, items]) => (
          <Box key={meter}>
            <Typography sx={{ px: 2, pt: 1.5, pb: 0.25, fontSize: '0.8125rem', color: theme.palette.text.secondary, wordBreak: 'break-all' }}>{meter}</Typography>
            {items.map(item => (
              <Box key={item.key} data-testid="metric-item" data-key={item.key} role="button" tabIndex={0}
                onClick={() => setParam({ m: item.key, stat: null, g: null })}
                onKeyDown={e => { if (e.key === 'Enter') setParam({ m: item.key, stat: null, g: null }); }}
                sx={{
                  px: 2, py: 0.75, cursor: 'pointer', fontSize: '0.875rem', display: 'flex', alignItems: 'center', gap: 1.5,
                  background: item.key === selectedKey ? theme.palette.action.selected : undefined,
                  '&:hover': { background: item.key === selectedKey ? theme.palette.action.selected : theme.palette.action.hover },
                }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Box sx={{ wordBreak: 'break-all', fontWeight: item.key === selectedKey ? 700 : 400 }}>{item.name}</Box>
                  <Box sx={{ fontSize: '0.8125rem', color: theme.palette.text.secondary }}>
                    {t.kinds[item.kind]}{item.unit ? ` · ${item.unit}` : ''} · {t.seriesCount(item.series)}
                  </Box>
                </Box>
                <Trend kind={item.kind} values={trends.get(item.key)} color={lineColor} />
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <Header title={t.metrics}>
        {stats && !compact && (
          <Typography sx={{ fontSize: '0.8125rem', color: theme.palette.text.secondary, whiteSpace: 'nowrap' }}>
            {t.instrumentCount(stats.instruments)} · {t.seriesCount(stats.series)} · {t.memory} {formatBytes(stats.bytes)} / {formatBytes(stats.maxTotalBytes)}
            {stats.droppedSeries > 0 && ` · ${t.droppedSeries(stats.droppedSeries)}`}
          </Typography>
        )}
        <ServicePicker services={services} value={service} onChange={svc => setParam({ svc })} />
        <RangeButtons value={range} onChange={setRange} />
      </Header>
      {stats && !stats.exported && <Alert severity="info" sx={{ mx: { xs: 2, md: 3.5 }, mb: 1.5 }}>{t.metricsNotExported}</Alert>}

      <Box component="section" sx={{ ...cardSx, flex: 1, display: 'flex', overflow: 'hidden' }}>
        {(!compact || !selected) && list}
        {selected && (
          <InstrumentChart
            key={selected.key}
            instrument={selected}
            stat={params.get('stat') ?? (selected.kind === 'Histogram' && !params.get('g') ? 'percentiles' : selected.stats[0])}
            groupBy={params.get('g')}
            service={service}
            bounds={bounds}
            onStat={stat => setParam({ stat })}
            onGroupBy={g => setParam({ g, stat: g && params.get('stat') === 'percentiles' ? null : params.get('stat') })}
            onSelect={(from, to) => setRange({ from: new Date(from * 1000).toISOString(), to: new Date(to * 1000).toISOString() })}
            onBack={compact ? () => setParam({ m: null }) : undefined}
          />
        )}
        {!selected && !compact && (
          <Box sx={{ flex: 1 }}><EmptyState title={t.chooseMetric} text={t.chooseMetricText} /></Box>
        )}
      </Box>
    </Box>
  );
};

/** Counts per period as bars; the values of gauges as a line between their minimum and maximum. */
const Trend = ({ kind, values, color }: { kind: string; values?: (number | null)[]; color: string }) => {
  if (!values) return null;
  if (kind === 'Counter' || kind === 'Histogram')
    return values.some(v => (v ?? 0) > 0) ? <Sparkline values={values.map(v => v ?? 0)} width={72} height={24} color={color} fractional /> : null;
  return values.some(v => v !== null) ? <ValueLine values={values} width={72} height={24} color={color} /> : null;
};

interface ChartProps {
  instrument: Instrument;
  stat: string;
  groupBy: string | null;
  /** Only the series of this service (their service.name attribute). */
  service: string | null;
  bounds: () => { from: string; to?: string };
  onStat: (stat: string) => void;
  onGroupBy: (key: string | null) => void;
  onSelect: (from: number, to: number) => void;
  onBack?: () => void;
}

const InstrumentChart = ({ instrument, stat, groupBy, service, bounds, onStat, onGroupBy, onSelect, onBack }: ChartProps) => {
  const theme = useTheme();
  const { t, lang } = useI18n();
  const [page, setPage] = useState<MetricSeriesPage | null>(null);
  const percentiles = stat === 'percentiles';

  useEffect(() => {
    let active = true;
    const load = () => {
      const { from, to } = bounds();
      fetchMetricSeries({
        key: instrument.key, from, to, stat, groupBy: groupBy ? [groupBy] : undefined,
        filter: service ? [{ key: 'service.name', value: service }] : undefined,
      })
        .then(p => { if (active) setPage(p); })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [instrument.key, stat, groupBy, service, bounds]);

  const unit = unitOf(stat, instrument.unit);
  const format = useCallback((v: number) => formatValue(v, unit, isRate(stat)), [unit, stat]);
  const skipped = useMemo(() => page ? firstDataIndex(page.times.length, i => page.series.some(x => x.values[i] != null)) : 0, [page]);
  const times = useMemo(() => page?.times.slice(skipped) ?? [], [page, skipped]);
  const series = useMemo(() => (page?.series ?? []).map((s, i) => ({
    label: s.label === 'all' ? t.allSeries : s.label,
    values: s.values.slice(skipped),
    // The colors are never used twice; what is past them is grey and told apart in the table.
    color: chartColors(theme.palette.mode)[i] ?? theme.palette.text.secondary,
  })), [page, theme, t, skipped]);
  const statOptions = instrument.kind === 'Histogram' ? ['percentiles', ...instrument.stats] : instrument.stats;
  const border = theme.palette.divider;

  return (
    <Box sx={{ flex: 1, minWidth: 0, overflow: 'auto', p: 2 }} data-testid="metric-chart">
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        {onBack && <IconButton onClick={onBack} aria-label={t.allMetrics}><ArrowBackIcon sx={{ fontSize: 18 }} /></IconButton>}
        <Typography sx={{ fontWeight: 600, fontSize: '0.95rem', wordBreak: 'break-all' }}>{instrument.name}</Typography>
      </Box>
      {instrument.description && <Typography sx={{ fontSize: '0.875rem', mt: 0.5 }}>{instrument.description}</Typography>}
      <Typography sx={{ fontSize: '0.8125rem', color: theme.palette.text.secondary, mt: 0.5 }}>
        {instrument.meter} · {t.kinds[instrument.kind]}{instrument.unit ? ` · ${instrument.unit}` : ''} · {t.seriesCount(instrument.series)}
        {instrument.droppedSeries > 0 && ` · ${t.droppedSeries(instrument.droppedSeries)}`}
        {page && page.resolutionSeconds > 0 && ` · ${t.resolution(formatDuration(page.resolutionSeconds))}`}
      </Typography>

      <Box sx={{ display: 'flex', gap: 1.5, mt: 2, flexWrap: 'wrap' }}>
        <TextField select size="small" label={t.stat} value={stat} onChange={e => onStat(e.target.value)} sx={{ minWidth: 170 }}
          data-testid="stat-select">
          {statOptions.map(s => <MenuItem key={s} value={s} disabled={s === 'percentiles' && !!groupBy}>{t.statNames[s] ?? s}</MenuItem>)}
        </TextField>
        <TextField select size="small" label={t.groupBy} value={groupBy ?? ''} onChange={e => onGroupBy(e.target.value || null)} sx={{ minWidth: 200 }}
          data-testid="group-select">
          <MenuItem value="">{t.noGrouping}</MenuItem>
          {instrument.attributes.map(a => <MenuItem key={a.key} value={a.key}>{a.key} ({a.values})</MenuItem>)}
        </TextField>
      </Box>

      {page?.error && <Alert severity="warning" sx={{ mt: 2, py: 0 }}>{page.error}</Alert>}

      <Box sx={{ mt: 2 }}>
        {page && <TimeChart times={times} series={series} format={format} height={260} bars={instrument.kind === 'Counter' && stat === 'sum'} onSelect={onSelect} />}
      </Box>

      {page && skipped > 0 && times.length > 0 && (
        <Typography sx={{ mt: 1, fontSize: '0.8125rem', color: theme.palette.text.secondary }}>
          {t.dataFrom(formatDataStart(times[0], page.times.length * page.resolutionSeconds, lang),
            formatDuration(times.length * page.resolutionSeconds), formatDuration(page.times.length * page.resolutionSeconds))}
        </Typography>
      )}
      {page && page.series.length > 0 && (
        <Box component="table" sx={{ mt: 2, width: '100%', borderCollapse: 'collapse', fontSize: '0.8125rem', '& th': { fontWeight: 400, color: 'text.secondary', textAlign: 'right', pb: 0.5, px: 1, whiteSpace: 'nowrap' } }}>
          <thead>
            <tr>
              <th />
              <Box component="th" sx={{ textAlign: 'left !important' }}>{t.seriesColumn}</Box>
              <th />
              <th>{t.lastValue}</th>
              <th>{t.minValue}</th>
              <th>{t.maxValue}</th>
              <th>{t.total}</th>
            </tr>
          </thead>
          <tbody>
            {page.series.map((s, i) => (
              <Box component="tr" key={`${s.label}-${i}`} data-testid="metric-group" sx={{ borderTop: `1px solid ${border}` }}>
                <Box component="td" sx={{ py: 0.5, width: 16 }}>
                  <Box sx={{ width: 10, height: 10, borderRadius: '2px', background: series[i]?.color }} />
                </Box>
                <Box component="td" sx={{ wordBreak: 'break-all' }}>{s.label}</Box>
                <Box component="td" sx={{ textAlign: 'right', color: theme.palette.text.secondary, whiteSpace: 'nowrap', px: 1 }}>
                  {!percentiles && t.seriesCount(s.series)}
                </Box>
                {(() => {
                  const known = s.values.filter((v): v is number => v !== null);
                  const cell = (v: number | undefined) => (
                    <Box component="td" sx={{ textAlign: 'right', whiteSpace: 'nowrap', px: 1 }}>{v === undefined ? '-' : format(v)}</Box>
                  );
                  return (
                    <>
                      {cell(known.at(-1))}
                      {cell(known.length ? Math.min(...known) : undefined)}
                      {cell(known.length ? Math.max(...known) : undefined)}
                    </>
                  );
                })()}
                <Tooltip title={t.total}>
                  <Box component="td" sx={{ textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>{format(s.total ?? NaN)}</Box>
                </Tooltip>
              </Box>
            ))}
          </tbody>
        </Box>
      )}
      {page && page.hiddenGroups > 0 && (
        <Typography sx={{ mt: 1, fontSize: '0.8125rem', color: theme.palette.text.secondary }}>{t.moreGroups(page.hiddenGroups)}</Typography>
      )}
    </Box>
  );
};

export default MetricsPage;
