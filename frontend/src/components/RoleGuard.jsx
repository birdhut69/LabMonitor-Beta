import { useAuth } from '../contexts/AuthContext';
import { Box, Typography } from '@mui/material';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';

/**
 * RoleGuard — renders children only if the current user's role
 * meets the minimum required role level.
 *
 * Role hierarchy (defined in AuthContext):
 *   superadmin (4) > admin (3) > teacher (2) > assistant (1)
 *
 * Usage:
 *   <RoleGuard minRole="admin"><AdminPanel /></RoleGuard>
 */
export default function RoleGuard({ minRole, children, fallback }) {
  const { hasPermission, role } = useAuth();

  if (hasPermission(minRole)) {
    return children;
  }

  // Optional custom fallback, otherwise show a simple "access denied" box
  if (fallback) return fallback;

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 300,
        gap: 1,
        color: 'text.secondary',
      }}
    >
      <LockOutlinedIcon sx={{ fontSize: 48, opacity: 0.4 }} />
      <Typography variant="h6">Access Denied</Typography>
      <Typography variant="body2">
        This page requires <strong>{minRole}</strong> role or higher.
        {role && <> Your current role is <strong>{role}</strong>.</>}
      </Typography>
    </Box>
  );
}
