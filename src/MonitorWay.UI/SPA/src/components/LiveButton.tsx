import Button from '@mui/material/Button';
import Tooltip from '@mui/material/Tooltip';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { useI18n } from '../i18n/i18n';

const LiveButton = ({ live, disabled, onToggle }: { live: boolean; disabled?: boolean; onToggle: () => void }) => {
  const { t } = useI18n();
  return (
    <Tooltip title={live ? t.liveOn : t.liveOff} describeChild>
      <span>
        <Button variant="outlined" color="inherit" disabled={disabled} aria-pressed={live} startIcon={live ? <PauseIcon /> : <PlayArrowIcon />} onClick={onToggle} sx={{ whiteSpace: 'nowrap' }}>
          {live ? t.pause : t.resume}
        </Button>
      </span>
    </Tooltip>
  );
};

export default LiveButton;
