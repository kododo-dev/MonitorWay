/**
 * The SVG path of values over time, scaled from their minimum to their maximum, negatives included. A missing value
 * breaks the line; a value with no neighbour is a dot (a zero-length segment drawn with a round cap).
 */
export function valueLinePath(values: (number | null)[], width: number, height: number, padding = 2): string {
  const known = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (!known.length) return '';
  const min = Math.min(...known);
  const max = Math.max(...known);
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  const y = (v: number) => max === min ? height / 2 : padding + (1 - (v - min) / (max - min)) * (height - 2 * padding);
  const parts: string[] = [];
  let open = false;
  values.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      open = false;
      return;
    }
    const point = `${(i * step).toFixed(1)} ${y(v).toFixed(1)}`;
    const next = values[i + 1];
    const alone = !open && (next === null || next === undefined || !Number.isFinite(next));
    parts.push(open ? `L${point}` : alone ? `M${point} l0 0` : `M${point}`);
    open = true;
  });
  return parts.join(' ');
}
