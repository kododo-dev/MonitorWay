import type { MouseEvent, ReactNode } from 'react';
import Link from '@mui/material/Link';
import type { SystemStyleObject } from '@mui/system';
import type { Theme } from '@mui/material/styles';
import { useShell } from '@kododo-dev/way-shell';

interface Props {
  /** Within the Way. */
  path: string;
  sx?: SystemStyleObject<Theme>;
  children: ReactNode;
  [data: `data-${string}`]: string | number;
}

/** A row that opens a page, also in a new tab. */
const RowLink = ({ path, sx, children, ...data }: Props) => {
  const { navigate, href, wayId } = useShell();
  return (
    <Link
      {...data}
      href={href(wayId, path) ?? undefined}
      underline="none"
      color="inherit"
      onClick={(e: MouseEvent) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(wayId, path);
      }}
      sx={{
        fontSize: '0.875rem', '&:hover': { bgcolor: 'action.hover' }, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: '-2px' },
        ...sx as object,
      }}
    >
      {children}
    </Link>
  );
};

export default RowLink;
