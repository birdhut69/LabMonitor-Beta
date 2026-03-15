import React from 'react';
import { IconButton, Tooltip } from '@mui/material';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';

/**
 * Small contextual help icon button for page headers.
 * Renders a (?) icon that shows a tooltip and can open the help guide.
 *
 * Usage:
 *   <ContextualHelp tooltip="Learn how to create and assign MCQ tests" onClick={() => setShowHelp(true)} />
 */
export default function ContextualHelp({ tooltip, onClick, size = 'small', sx = {} }) {
  return (
    <Tooltip title={tooltip || 'Help'} arrow placement="top">
      <IconButton size={size} onClick={onClick} sx={{ ml: 0.5, color: 'text.secondary', opacity: 0.6, '&:hover': { opacity: 1, color: 'primary.main' }, ...sx }}>
        <HelpOutlineIcon fontSize={size} />
      </IconButton>
    </Tooltip>
  );
}
