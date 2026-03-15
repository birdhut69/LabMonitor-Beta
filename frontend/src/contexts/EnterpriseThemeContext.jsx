/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import { createTheme, ThemeProvider as MuiThemeProvider } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import axios from 'axios';

// Default theme configuration
const defaultTheme = {
  primaryColor: '#1976d2',
  secondaryColor: '#dc004e',
  backgroundColor: '#f5f5f5',
  surfaceColor: '#ffffff',
  textPrimary: '#212121',
  textSecondary: '#757575',
  successColor: '#4caf50',
  warningColor: '#ff9800',
  errorColor: '#f44336',
  infoColor: '#2196f3',
  borderRadius: 8,
  fontFamily: '"Roboto", "Helvetica", "Arial", sans-serif',
  logoUrl: null,
  faviconUrl: null,
  organizationName: 'LabMonitor',
  customCSS: '',
  darkMode: false
};

// Create context
const ThemeContext = createContext({
  theme: defaultTheme,
  muiTheme: null,
  updateTheme: () => {},
  resetTheme: () => {},
  setDarkMode: () => {},
  isLoading: true,
  organizationId: null
});

/**
 * Generate MUI theme from custom theme config
 */
const generateMuiTheme = (themeConfig) => {
  const isDark = themeConfig.darkMode;
  
  return createTheme({
    palette: {
      mode: isDark ? 'dark' : 'light',
      primary: {
        main: themeConfig.primaryColor || defaultTheme.primaryColor
      },
      secondary: {
        main: themeConfig.secondaryColor || defaultTheme.secondaryColor
      },
      background: {
        default: isDark ? '#121212' : (themeConfig.backgroundColor || defaultTheme.backgroundColor),
        paper: isDark ? '#1e1e1e' : (themeConfig.surfaceColor || defaultTheme.surfaceColor)
      },
      text: {
        primary: isDark ? '#ffffff' : (themeConfig.textPrimary || defaultTheme.textPrimary),
        secondary: isDark ? '#b0b0b0' : (themeConfig.textSecondary || defaultTheme.textSecondary)
      },
      success: {
        main: themeConfig.successColor || defaultTheme.successColor
      },
      warning: {
        main: themeConfig.warningColor || defaultTheme.warningColor
      },
      error: {
        main: themeConfig.errorColor || defaultTheme.errorColor
      },
      info: {
        main: themeConfig.infoColor || defaultTheme.infoColor
      }
    },
    shape: {
      borderRadius: themeConfig.borderRadius || defaultTheme.borderRadius
    },
    typography: {
      fontFamily: themeConfig.fontFamily || defaultTheme.fontFamily,
      h1: { fontWeight: 600 },
      h2: { fontWeight: 600 },
      h3: { fontWeight: 600 },
      h4: { fontWeight: 600 },
      h5: { fontWeight: 600 },
      h6: { fontWeight: 600 }
    },
    components: {
      MuiButton: {
        styleOverrides: {
          root: {
            textTransform: 'none',
            fontWeight: 500
          }
        }
      },
      MuiCard: {
        styleOverrides: {
          root: {
            borderRadius: themeConfig.borderRadius || defaultTheme.borderRadius
          }
        }
      },
      MuiPaper: {
        styleOverrides: {
          root: {
            borderRadius: themeConfig.borderRadius || defaultTheme.borderRadius
          }
        }
      },
      MuiAppBar: {
        styleOverrides: {
          root: {
            boxShadow: '0 1px 3px rgba(0,0,0,0.12)'
          }
        }
      },
      MuiDrawer: {
        styleOverrides: {
          paper: {
            borderRight: 'none'
          }
        }
      }
    }
  });
};

/**
 * Theme Provider Component
 */
export const EnterpriseThemeProvider = ({ children, organizationId = null }) => {
  const [theme, setTheme] = useState(defaultTheme);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  // Generate MUI theme whenever custom theme changes
  const muiTheme = useMemo(() => generateMuiTheme(theme), [theme]);

  // Fetch theme from API
  const fetchTheme = useCallback(async () => {
    if (!organizationId) {
      setIsLoading(false);
      return;
    }

    try {
      setIsLoading(true);
      const response = await axios.get(`/api/theme`, {
        headers: organizationId ? { 'X-Organization-ID': organizationId } : {}
      });
      
      if (response.data?.success && response.data?.data) {
        const fetchedTheme = {
          ...defaultTheme,
          ...response.data.data,
          darkMode: localStorage.getItem('darkMode') === 'true' || response.data.data.darkMode
        };
        setTheme(fetchedTheme);
        
        // Update favicon if provided
        if (fetchedTheme.faviconUrl) {
          updateFavicon(fetchedTheme.faviconUrl);
        }
        
        // Update document title
        if (fetchedTheme.organizationName) {
          document.title = `${fetchedTheme.organizationName} - Lab Monitor`;
        }
        
        // Inject custom CSS if provided
        if (fetchedTheme.customCSS) {
          injectCustomCSS(fetchedTheme.customCSS);
        }
      }
    } catch (err) {
      console.warn('Failed to fetch theme, using defaults:', err.message);
      setError(err.message || 'Failed to fetch theme');
    } finally {
      setIsLoading(false);
    }
  }, [organizationId]);

  // Fetch theme on mount and when organizationId changes
  useEffect(() => {
    fetchTheme();
  }, [fetchTheme]);

  // Update theme
  const updateTheme = useCallback(async (updates) => {
    const newTheme = { ...theme, ...updates };
    setTheme(newTheme);
    
    // Persist to API if organizationId is set
    if (organizationId) {
      try {
        await axios.post('/api/theme', updates, {
          headers: { 'X-Organization-ID': organizationId }
        });
      } catch (err) {
        console.error('Failed to persist theme:', err);
      }
    }
  }, [theme, organizationId]);

  // Reset to default theme
  const resetTheme = useCallback(async () => {
    setTheme(defaultTheme);
    
    if (organizationId) {
      try {
        await axios.post('/api/theme/reset', {}, {
          headers: { 'X-Organization-ID': organizationId }
        });
      } catch (err) {
        console.error('Failed to reset theme:', err);
      }
    }
    
    // Remove custom CSS
    const existingStyle = document.getElementById('enterprise-custom-css');
    if (existingStyle) {
      existingStyle.remove();
    }
  }, [organizationId]);

  // Toggle dark mode
  const setDarkMode = useCallback((enabled) => {
    localStorage.setItem('darkMode', enabled.toString());
    setTheme(prev => ({ ...prev, darkMode: enabled }));
  }, []);

  const contextValue = useMemo(() => ({
    theme,
    muiTheme,
    updateTheme,
    resetTheme,
    setDarkMode,
    isLoading,
    error,
    organizationId
  }), [theme, muiTheme, updateTheme, resetTheme, setDarkMode, isLoading, error, organizationId]);

  return (
    <ThemeContext.Provider value={contextValue}>
      <MuiThemeProvider theme={muiTheme}>
        <CssBaseline />
        {children}
      </MuiThemeProvider>
    </ThemeContext.Provider>
  );
};

/**
 * Hook to use theme context
 */
export const useEnterpriseTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useEnterpriseTheme must be used within EnterpriseThemeProvider');
  }
  return context;
};

/**
 * Helper: Update favicon dynamically
 */
const updateFavicon = (url) => {
  let link = document.querySelector("link[rel*='icon']");
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.href = url;
};

/**
 * Helper: Inject custom CSS
 */
const injectCustomCSS = (css) => {
  // Remove existing custom CSS
  const existing = document.getElementById('enterprise-custom-css');
  if (existing) {
    existing.remove();
  }
  
  // Add new custom CSS
  const style = document.createElement('style');
  style.id = 'enterprise-custom-css';
  style.textContent = css;
  document.head.appendChild(style);
};

/**
 * Logo Component - Uses theme logo or fallback
 */
export const EnterpriseLogo = ({ height = 40, className = '', style = {} }) => {
  const { theme } = useEnterpriseTheme();
  
  if (theme.logoUrl) {
    return (
      <img
        src={theme.logoUrl}
        alt={theme.organizationName || 'Logo'}
        height={height}
        className={className}
        style={{ objectFit: 'contain', ...style }}
      />
    );
  }
  
  // Fallback text logo
  return (
    <span 
      className={className}
      style={{ 
        fontWeight: 700, 
        fontSize: height * 0.5, 
        color: theme.primaryColor,
        ...style 
      }}
    >
      {theme.organizationName || 'LabMonitor'}
    </span>
  );
};

/**
 * Theme Customizer Component
 */
export const ThemeCustomizer = ({ open, onClose }) => {
  const { theme, updateTheme, resetTheme } = useEnterpriseTheme();
  const [localTheme, setLocalTheme] = useState(theme);

  useEffect(() => {
    setLocalTheme(theme);
  }, [theme]);

  const handleChange = (field, value) => {
    setLocalTheme(prev => ({ ...prev, [field]: value }));
  };

  const handleSave = () => {
    updateTheme(localTheme);
    onClose?.();
  };

  const handleReset = () => {
    resetTheme();
    onClose?.();
  };

  if (!open) return null;

  return (
    <div className="theme-customizer-overlay">
      <div className="theme-customizer-panel">
        <h3>Theme Customization</h3>
        
        <div className="color-field">
          <label>Primary Color</label>
          <input
            type="color"
            value={localTheme.primaryColor}
            onChange={(e) => handleChange('primaryColor', e.target.value)}
          />
        </div>
        
        <div className="color-field">
          <label>Secondary Color</label>
          <input
            type="color"
            value={localTheme.secondaryColor}
            onChange={(e) => handleChange('secondaryColor', e.target.value)}
          />
        </div>
        
        <div className="color-field">
          <label>Background Color</label>
          <input
            type="color"
            value={localTheme.backgroundColor}
            onChange={(e) => handleChange('backgroundColor', e.target.value)}
          />
        </div>
        
        <div className="text-field">
          <label>Organization Name</label>
          <input
            type="text"
            value={localTheme.organizationName}
            onChange={(e) => handleChange('organizationName', e.target.value)}
          />
        </div>
        
        <div className="number-field">
          <label>Border Radius</label>
          <input
            type="number"
            min="0"
            max="32"
            value={localTheme.borderRadius}
            onChange={(e) => handleChange('borderRadius', parseInt(e.target.value))}
          />
        </div>
        
        <div className="actions">
          <button onClick={handleReset}>Reset to Default</button>
          <button onClick={onClose}>Cancel</button>
          <button onClick={handleSave} className="primary">Save</button>
        </div>
      </div>
    </div>
  );
};

export default ThemeContext;
