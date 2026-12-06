import type { ReactNode } from 'react';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import HelpOutlineIcon from '@mui/icons-material/HelpOutlineOutlined';
import SearchIcon from '@mui/icons-material/Search';
import { useI18n } from '../i18n/i18n';
import SearchHelp from './SearchHelp';

interface Props {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** Examples of the search syntax. */
  help: readonly (readonly string[])[];
  /** More buttons in the field. */
  children?: ReactNode;
}

const SearchInput = ({ value, onChange, placeholder, help, children }: Props) => {
  const { t } = useI18n();
  return (
    <TextField
      size="small"
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      sx={{ flex: '1 1 240px', minWidth: 0, maxWidth: 640, '& .MuiOutlinedInput-root': { bgcolor: 'background.paper', fontSize: '0.875rem' } }}
      slotProps={{
        htmlInput: { 'aria-label': placeholder },
        input: {
          startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment>,
          endAdornment: (
            <InputAdornment position="end" sx={{ gap: 0.5 }}>
              {children}
              <Tooltip title={<SearchHelp rows={help} />} placement="bottom-end" enterTouchDelay={0} leaveTouchDelay={8000}>
                <IconButton size="small" aria-label={t.searchHelpTitle}><HelpOutlineIcon fontSize="small" /></IconButton>
              </Tooltip>
            </InputAdornment>
          ),
        },
      }}
    />
  );
};

export default SearchInput;
