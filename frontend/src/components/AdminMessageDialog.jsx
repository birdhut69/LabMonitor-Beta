import React from 'react';
import { Dialog, DialogTitle, DialogContent, DialogActions, Button, Typography, Slide } from '@mui/material';

function Transition(props) {
  return <Slide direction="down" {...props} />;
}

export default function AdminMessageDialog({ open, message, onClose }) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      TransitionComponent={Transition}
      hideBackdrop
      PaperProps={{
        sx: {
          position: 'fixed',
          m: 0,
          p: 0,
          right: 32,
          bottom: 32,
          minWidth: 360,
          maxWidth: 420,
          borderRadius: 3,
          background: 'linear-gradient(135deg,#1e2a47,#283e5b)',
          boxShadow: '0 8px 32px #000a',
          color: '#fff',
        },
        elevation: 24,
      }}
      sx={{
        '& .MuiDialog-container': {
          justifyContent: 'flex-end',
          alignItems: 'flex-end',
        },
      }}
    >
      <DialogTitle sx={{ fontWeight: 700, fontSize: 20, color: '#fff', pb: 0 }}>
        Admin Message
      </DialogTitle>
      <DialogContent sx={{ pt: 1, pb: 0 }}>
        <Typography variant="body1" sx={{ fontSize: 16, color: '#eaf2ff', mb: 2, wordBreak: 'break-word' }}>{message || "No message"}</Typography>
      </DialogContent>
      <DialogActions sx={{ pb: 2, pr: 2, justifyContent: 'flex-end' }}>
        <Button
          onClick={() => navigator.clipboard.writeText(message)}
          variant="contained"
          sx={{ bgcolor: '#fff', color: '#07204a', fontWeight: 700, borderRadius: 2, mr: 1, '&:hover': { bgcolor: '#eaf2ff' } }}
        >
          Copy
        </Button>
        <Button
          onClick={onClose}
          variant="contained"
          sx={{ bgcolor: '#2b475f', color: '#fff', fontWeight: 700, borderRadius: 2, '&:hover': { bgcolor: '#1e2a47' } }}
        >
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
