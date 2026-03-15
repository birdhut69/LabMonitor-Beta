/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { logError } from '../utils/errorHandling';
import tokenStore from '../services/tokenStore';
import { fetchWithAuth, refreshTokenOnce } from '../utils/fetchWithAuth';

/**
 * Authentication Context
 * Manages global authentication state and user information.
 * Role is ALWAYS derived from the JWT payload for integrity —
 * never trusted from localStorage alone.
 */

const AuthContext = createContext(null);

/**
 * Decode a JWT payload without verifying signature (client-side).
 * Returns null if the token is malformed.
 */
function decodeJwtPayload(token) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload;
  } catch {
    return null;
  }
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const navigate = useNavigate();
  
  // Auth state
  const [user, setUser] = useState(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [role, setRole] = useState('assistant');
  const [loading, setLoading] = useState(true);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [sessionToken, setSessionToken] = useState(null);

  // Refs to break dependency cycles and prevent concurrent refreshes
  const userRef = useRef(user);
  const isRefreshingRef = useRef(false);
  useEffect(() => { userRef.current = user; }, [user]);

  /**
   * Initialize auth state from localStorage.
   * Role is derived from the JWT token, NOT from localStorage.
   */
  useEffect(() => {
    const initAuth = () => {
      try {
        const storedUser = sessionStorage.getItem('user');
          const storedToken = tokenStore.getToken();
        
        if (storedUser && storedToken) {
          // Derive role from JWT payload for integrity
          const payload = decodeJwtPayload(storedToken);
          const jwtRole = payload?.role || 'assistant';

          setUser(JSON.parse(storedUser));
          setSessionToken(storedToken);
          setRole(jwtRole);
          setIsAuthenticated(true);

          // Sync localStorage role with JWT-derived role
          sessionStorage.setItem('role', jwtRole);
        }
      } catch (error) {
        logError(error, 'Initialize auth');
        // Clear corrupted data
        sessionStorage.removeItem('user');
          tokenStore.clearToken();
        sessionStorage.removeItem('role');
        // Remove any legacy refresh token stored in localStorage
        sessionStorage.removeItem('refreshToken');
      } finally {
        setLoading(false);
      }
    };

    initAuth();

    // Listen for cross-tab / App.jsx localStorage changes (replaces polling)
    const handleStorageChange = (e) => {
      try {
        if (e.key === 'role' || e.key === 'labmonitor_role') {
          // Re-derive from JWT to prevent tampering
          const token = tokenStore.getToken();
          const payload = decodeJwtPayload(token);
          if (payload?.role) setRole(payload.role);
        }
        if (e.key === 'user') {
          const currentToken = tokenStore.getToken();
          if (e.newValue && currentToken) {
            const parsed = JSON.parse(e.newValue);
            if (parsed?.username) {
              setUser(parsed);
              setIsAuthenticated(true);
            }
          }
        }
      } catch (err) { console.debug('AuthContext: ignored', err); }
    };

    window.addEventListener('storage', handleStorageChange);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  /**
   * Accept a pre-fetched token (e.g. from LoginPage which calls /api/login itself).
   * Stores token, derives role from JWT, and marks user as authenticated.
   */
  const loginWithToken = useCallback((token, username, userRole) => {
    const payload = decodeJwtPayload(token);
    const derivedRole = payload?.role || userRole || 'assistant';
    const userData = { id: payload?.id || null, username, role: derivedRole };

    tokenStore.setToken(token);
    setUser(userData);
    setSessionToken(token);
    setRole(derivedRole);
    setIsAuthenticated(true);

    // Persist for page-reload rehydration
    try { sessionStorage.setItem('user', JSON.stringify(userData)); } catch (_) { /* ignore */ }
    try { sessionStorage.setItem('role', derivedRole); } catch (_) { /* ignore */ }
    // Legacy keys for backward compat during migration
    try {
      sessionStorage.setItem('labmonitor_logged_in', 'true');
      sessionStorage.setItem('labmonitor_username', username);
      sessionStorage.setItem('labmonitor_role', derivedRole);
    } catch (_) { /* ignore */ }
  }, []);

  /**
   * Attempt to rehydrate an access token from the HttpOnly refresh cookie.
   * Returns true if a valid token was obtained, false otherwise.
   */
  const rehydrateFromRefresh = useCallback(async () => {
    // Prevent concurrent refresh requests (avoids infinite loop & token race)
    if (isRefreshingRef.current) return false;
    isRefreshingRef.current = true;
    try {
      const refreshed = await refreshTokenOnce();
      if (refreshed) {
        const token = tokenStore.getToken();
        if (token) {
          loginWithToken(token, userRef.current?.username || '', '');
          return true;
        }
      }
      // Refresh failed — clear auth state
      setIsAuthenticated(false);
      setUser(null);
      setSessionToken(null);
      tokenStore.clearToken();
      try { sessionStorage.removeItem('labmonitor_logged_in'); } catch (_) { /* ignore */ }
      return false;
    } catch {
      // Network error — keep current state
      return false;
    } finally {
      isRefreshingRef.current = false;
    }
  }, [loginWithToken]); // Note: `user` removed — read via userRef to avoid re-creating this callback

  /**
   * Login user
   */
  const login = async (username, password) => {
    try {
      const response = await fetch('/api/users/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Login failed');
      }

      const data = await response.json();

      // Check if MFA is required
      if (data.mfaRequired) {
        setMfaRequired(true);
        setSessionToken(data.tempToken);
        return { mfaRequired: true };
      }

      // Successful login
      const userData = {
        id: data.user?.id || data.userId,
        username: data.user?.username || data.username || username,
        email: data.user?.email,
        role: data.user?.role || data.role || 'assistant'
      };

      setUser(userData);
      setSessionToken(data.token);
      setRole(userData.role);
      setIsAuthenticated(true);

      // Persist to localStorage
      sessionStorage.setItem('user', JSON.stringify(userData));
        tokenStore.setToken(data.token);
      sessionStorage.setItem('role', userData.role);
      // Sync with App.jsx auth state keys
      try {
        sessionStorage.setItem('labmonitor_logged_in', 'true');
        sessionStorage.setItem('labmonitor_username', userData.username);
        sessionStorage.setItem('labmonitor_role', userData.role);
      } catch (e) { /* ignore sync errors */ }

      logError(null, 'User login', { username, silent: true });

      return { success: true, user: userData };
    } catch (error) {
      logError(error, 'Login');
      throw error;
    }
  };

  /**
   * Verify MFA code
   */
  const verifyMFA = async (code) => {
    try {
      const response = await fetch('/api/mfa/verify', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${sessionToken}`
        },
        body: JSON.stringify({ code })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'MFA verification failed');
      }

      const data = await response.json();
      
      const userData = {
        id: data.user?.id,
        username: data.user?.username,
        email: data.user?.email,
        role: data.user?.role || data.role || 'assistant'
      };

      setUser(userData);
      setSessionToken(data.token);
      setRole(userData.role);
      setIsAuthenticated(true);
      setMfaRequired(false);

      // Persist to localStorage
      sessionStorage.setItem('user', JSON.stringify(userData));
        tokenStore.setToken(data.token);
      sessionStorage.setItem('role', userData.role);
      // Sync with App.jsx auth state keys
      try {
        sessionStorage.setItem('labmonitor_logged_in', 'true');
        sessionStorage.setItem('labmonitor_username', userData.username);
        sessionStorage.setItem('labmonitor_role', userData.role);
      } catch (e) { /* ignore sync errors */ }

      return { success: true, user: userData };
    } catch (error) {
      logError(error, 'MFA verification');
      throw error;
    }
  };

  /**
   * Logout user
   */
  const logout = async () => {
    try {
      // Call logout endpoint
      if (sessionToken) {
        await fetchWithAuth('/api/auth/logout', {
          method: 'POST'
        });
      }
    } catch (error) {
      logError(error, 'Logout');
    } finally {
      // Clear state
      setUser(null);
      setSessionToken(null);
      setRole('assistant');
      setIsAuthenticated(false);
      setMfaRequired(false);

      // Clear localStorage
      sessionStorage.removeItem('user');
        tokenStore.clearToken();
      sessionStorage.removeItem('role');
        // Remove any legacy refresh token stored in localStorage
        sessionStorage.removeItem('refreshToken');
      // Clear App.jsx auth state keys
      try {
        sessionStorage.removeItem('labmonitor_logged_in');
        sessionStorage.removeItem('labmonitor_username');
        sessionStorage.removeItem('labmonitor_role');
      } catch (e) { console.debug('AuthContext: ignored', e); }

      // Clear thumbnail caches to free blob URLs
      try {
        const { default: thumbnailService } = await import('../services/thumbnailService');
        thumbnailService.clearAllCaches();
      } catch (_) { /* non-critical */ }

      // Navigate to login
      navigate('/login');
    }
  };

  /**
   * Update user profile
   */
  const updateProfile = (updates) => {
    const updatedUser = { ...user, ...updates };
    setUser(updatedUser);
    sessionStorage.setItem('user', JSON.stringify(updatedUser));
  };

  /**
   * Change role — DEPRECATED. Role changes must come from JWT re-verification.
   * This only updates the UI hint; all server-side checks use the JWT role.
   */
  const changeRole = (newRole) => {
    console.warn('changeRole() is deprecated — role should only change via JWT refresh');
    // Update UI state but do NOT persist to localStorage
    setRole(newRole);
  };

  /**
   * Check if user has permission
   */
  const hasPermission = (requiredRole) => {
    const roleHierarchy = { superadmin: 4, admin: 3, teacher: 2, assistant: 1 };
    const userLevel = roleHierarchy[role] || 0;
    const requiredLevel = roleHierarchy[requiredRole] || 0;
    return userLevel >= requiredLevel;
  };

  /**
   * Get auth header for API calls
   */
  const getAuthHeader = () => {
    return sessionToken ? { 'Authorization': `Bearer ${sessionToken}` } : {};
  };

  const value = {
    // State
    user,
    isAuthenticated,
    role,
    loading,
    mfaRequired,
    sessionToken,

    // Methods
    login,
    loginWithToken,
    rehydrateFromRefresh,
    logout,
    verifyMFA,
    updateProfile,
    changeRole,
    hasPermission,
    getAuthHeader
  };

  return (
    <AuthContext.Provider value={value}>
      {!loading && children}
    </AuthContext.Provider>
  );
};

// Intentionally not exporting the raw context as a default to keep
// this module focused on the provider and hooks (avoids fast-refresh
// warnings about non-component exports).
