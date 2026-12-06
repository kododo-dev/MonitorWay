import Box from '@mui/material/Box';
import { valueLinePath } from '../utils/valueLine';

interface Props {
  /** Oldest first; `null` where there is no data. */
  values: (number | null)[];
  width: number;
  height: number;
  color: string;
}

/** Values over time as a small line, for gauges: it shows the shape, not the distance from zero. */
const ValueLine = ({ values, width, height, color }: Props) => (
  <Box component="svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} sx={{ display: 'block', flexShrink: 0, overflow: 'visible' }} aria-hidden>
    <path d={valueLinePath(values, width, height)} fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
  </Box>
);

export default ValueLine;
