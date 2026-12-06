import type { ReactNode } from 'react';
import Box from '@mui/material/Box';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import { PageHeader } from '@kododo-dev/way-shell';

interface Props {
  title: string;
  subtitle?: string;
  children?: ReactNode;
}

/** The page's header; on a phone its tools go to a row of their own, so the title and the menu keep their place. */
const Header = ({ title, subtitle, children }: Props) => {
  const compact = useMediaQuery(useTheme().breakpoints.down('md'));
  if (!compact) return <PageHeader title={title} subtitle={subtitle}>{children}</PageHeader>;
  return (
    <>
      <PageHeader title={title} />
      {children && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, px: 2, pb: 1.5, flexShrink: 0 }}>{children}</Box>}
    </>
  );
};

export default Header;
