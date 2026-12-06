import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import ToggleButton from '@mui/material/ToggleButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import NotesIcon from '@mui/icons-material/Notes';
import { useTheme } from '@mui/material/styles';
import { codeSx, LoadingRows, StatusTag, useShell } from '@kododo-dev/way-shell';
import { fetchEntries, fetchTrace } from '../api/api';
import type { EntryRow, TraceDetail } from '../api/api.model';
import Header from '../components/Header';
import SidePanel from '../components/SidePanel';
import SpanDetails from '../components/SpanDetails';
import Waterfall from '../components/Waterfall';
import { cardSx } from '../utils/card';
import { useI18n } from '../i18n/i18n';
import { firstLine, formatFullTime, formatRowTime } from '../utils/format';
import { LEVEL_SHORT, levelColor } from '../utils/levels';
import { fieldToken } from '../utils/search';
import { formatMs, serviceColor } from '../utils/traces';

const REFRESH_MS = 2_000;

/** One trace: its spans as a waterfall, the selected span in detail, and the logs written in the trace. */
const TracePage = () => {
  const theme = useTheme();
  const isDark = theme.palette.mode === 'dark';
  const { t } = useI18n();
  const { navigate, wayId } = useShell();
  const compact = useMediaQuery(theme.breakpoints.down('md'));
  const traceId = (useParams().traceId ?? '').toLowerCase();

  // Kept with the trace it was loaded for; while another trace loads, `trace` is undefined.
  const [loaded, setLoaded] = useState<{ id: string; trace: TraceDetail | null; logs: EntryRow[] } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [spanLogsOnly, setSpanLogsOnly] = useState(false);
  const trace = loaded?.id === traceId ? loaded.trace : undefined;
  const logs = useMemo(() => (loaded?.id === traceId ? loaded.logs : []), [loaded, traceId]);
  const complete = trace?.isComplete ?? false;

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const load = () => Promise.all([
      fetchTrace(traceId).catch(() => null),
      fetchEntries('memory', { text: fieldToken('trace', traceId) }, {}, 1000).then(p => p.entries, () => []),
    ]).then(([t, l]) => {
      if (!active) return;
      setLoaded({ id: traceId, trace: t, logs: l });
      // A trace still being received is read again until it is complete.
      if (t && !t.isComplete) timer = window.setTimeout(load, REFRESH_MS);
    });
    load();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [traceId]);

  const root = useMemo(() => trace?.spans.find(s => !s.parentSpanId || !trace.spans.some(p => p.spanId === s.parentSpanId)) ?? trace?.spans[0], [trace]);
  const selectedSpan = trace?.spans.find(s => s.spanId === selected) ?? null;
  const logCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of logs) {
      if (entry.spanId) counts.set(entry.spanId, (counts.get(entry.spanId) ?? 0) + 1);
    }
    return counts;
  }, [logs]);
  const shownLogs = spanLogsOnly && selected ? logs.filter(l => l.spanId === selected) : logs;
  const services = useMemo(() => [...new Set(trace?.spans.map(s => s.service).filter((s): s is string => !!s))], [trace]);
  const errors = trace?.spans.filter(s => s.status === 'Error').length ?? 0;
  const closeDetails = useCallback(() => setSelected(null), []);
  const border = theme.palette.divider;
  const showLogs = () => navigate(wayId, `logs?q=${encodeURIComponent(fieldToken('trace', traceId))}`);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <Header title={root?.name ?? t.traces} subtitle={compact ? undefined : traceId}>
        <Tooltip title={t.copyTraceId}>
          <IconButton aria-label={t.copyTraceId} onClick={() => navigator.clipboard?.writeText(traceId).catch(() => {})}>
            <ContentCopyIcon fontSize="small" />
          </IconButton>
        </Tooltip>
          <Button variant="outlined" color="inherit" startIcon={<NotesIcon fontSize="small" />} onClick={showLogs} sx={{ whiteSpace: 'nowrap' }}>
            {t.showInLogs}
          </Button>
          <Button variant="outlined" color="inherit" startIcon={<ArrowBackIcon fontSize="small" />} onClick={() => navigate(wayId, 'traces')} sx={{ whiteSpace: 'nowrap' }}>
            {t.backToTraces}
          </Button>
      </Header>

      {trace === null && <Alert severity="warning" sx={{ mx: { xs: 2, md: 3.5 }, mb: 1.5 }}>{t.traceGone}</Alert>}

      {trace && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, px: { xs: 2, md: 3.5 }, pb: 1.5, flexWrap: 'wrap', fontSize: '0.8125rem' }}>
          <span>{formatFullTime(trace.start)}</span>
          <Box component="span" sx={{ fontWeight: 600 }} data-testid="trace-duration">{formatMs(trace.durationMs)}</Box>
          <span>{t.spanCount(trace.spans.length)}</span>
          {errors > 0 && <StatusTag level="error">{t.errorCount(errors)}</StatusTag>}
          {services.map(service => (
            <Box key={service} component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
              <Box component="span" sx={{ width: 8, height: 8, borderRadius: '50%', background: serviceColor(service, theme.palette.mode) }} />
              {service}
            </Box>
          ))}
          {!complete && <StatusTag>{t.traceInProgress}</StatusTag>}
          {trace.droppedSpans > 0 && <StatusTag level="warning">{t.droppedSpans(trace.droppedSpans)}</StatusTag>}
        </Box>
      )}

      {trace === undefined && <Box component="section" sx={cardSx}><LoadingRows /></Box>}

      {trace && <Box component="section" sx={{ ...cardSx, flex: 1, display: 'flex', overflow: 'hidden', position: 'relative' }}>
        <Box sx={{ flex: 1, overflow: 'auto', minWidth: 0 }}>
          {trace && (
            <Waterfall
              trace={trace}
              selectedSpanId={selected}
              onSelect={id => setSelected(prev => (prev === id ? null : id))}
              logCounts={logCounts}
              compact={compact}
            />
          )}

          {trace && (
            <Box sx={{ mt: 2, borderTop: `1px solid ${border}` }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 0.75 }}>
                <Typography sx={{ fontSize: '1rem', fontWeight: 600 }}>
                  {spanLogsOnly && selected ? t.spanLogs : t.traceLogs} ({shownLogs.length})
                </Typography>
                {selected && (
                  <ToggleButton value="span" size="small" selected={spanLogsOnly} onChange={() => setSpanLogsOnly(v => !v)} sx={{ py: 0.5, px: 1.25 }}>
                    {selectedSpan?.name ?? selected}
                  </ToggleButton>
                )}
              </Box>
              {shownLogs.length === 0 && (
                <Typography sx={{ px: 2, pb: 2, fontSize: '0.875rem', color: theme.palette.text.secondary }}>
                  {spanLogsOnly && selected ? t.noSpanLogs : t.noTraceLogs}
                </Typography>
              )}
              {shownLogs.map(entry => (
                <Box
                  key={entry.id}
                  data-testid="trace-log-row"
                  onClick={() => entry.spanId && setSelected(entry.spanId)}
                  sx={{
                    display: 'flex', gap: 1.5, px: 2, py: 0.5, ...codeSx, cursor: entry.spanId ? 'pointer' : 'default',
                    background: entry.spanId && entry.spanId === selected ? theme.palette.action.selected : undefined,
                    '&:hover': { background: theme.palette.action.hover },
                  }}
                >
                  <Box sx={{ color: theme.palette.text.secondary, whiteSpace: 'nowrap' }}>{formatRowTime(entry.timestamp).slice(6)}</Box>
                  <Box sx={{ color: levelColor(entry.level, isDark), fontWeight: 600, width: 28, flexShrink: 0 }}>{LEVEL_SHORT[entry.level]}</Box>
                  <Box sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{firstLine(entry.message)}</Box>
                </Box>
              ))}
            </Box>
          )}
        </Box>

        {selectedSpan && (
          <SidePanel onClose={closeDetails} overlay={compact}>
            <SpanDetails span={selectedSpan} />
          </SidePanel>
        )}
      </Box>}
    </Box>
  );
};

export default TracePage;
