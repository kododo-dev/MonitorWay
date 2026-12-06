import type { ReactNode } from 'react';
import { useEffect } from 'react';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import CloseIcon from '@mui/icons-material/Close';
import { useI18n } from '../i18n/i18n';

interface Props {
  onClose: () => void;
  /** Over the list instead of beside it, on narrow screens. */
  overlay: boolean;
  actions?: ReactNode;
  children: ReactNode;
}

// Escape in a field clears or leaves the field, not the panel.
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

const SidePanel = ({ onClose, overlay, actions, children }: Props) => {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !isTyping(e.target)) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <Box
      component="aside"
      aria-label={t.details}
      sx={{
        display: 'flex', flexDirection: 'column', bgcolor: 'background.paper',
        ...(overlay ? { position: 'absolute', inset: 0, zIndex: 2 } : { width: '42%', minWidth: 340, maxWidth: 720, flexShrink: 0, borderLeft: 1, borderColor: 'divider' }),
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', px: 2, minHeight: 48, borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}>
        <Typography component="h2" sx={{ flex: 1, fontSize: '1rem', fontWeight: 600 }}>{t.details}</Typography>
        {actions}
        <Tooltip title={t.close}>
          <IconButton aria-label={t.close} onClick={onClose}><CloseIcon fontSize="small" /></IconButton>
        </Tooltip>
      </Box>
      <Box sx={{ flex: 1, overflow: 'auto', p: 2 }}>{children}</Box>
    </Box>
  );
};

export default SidePanel;
