/**
 * Organization Theme Model
 * White-label branding configuration for enterprise customers
 */

const mongoose = require('mongoose');

const organizationThemeSchema = new mongoose.Schema({
  // Organization reference
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    unique: true
  },
  
  // Branding
  branding: {
    // Company/Institution name
    name: {
      type: String,
      maxlength: 100
    },
    // Tagline
    tagline: {
      type: String,
      maxlength: 200
    },
    // Logo (stored as base64 or URL)
    logo: {
      url: String,
      base64: String,
      width: Number,
      height: Number
    },
    // Favicon
    favicon: {
      url: String,
      base64: String
    },
    // Login page background
    loginBackground: {
      url: String,
      base64: String,
      overlay: {
        type: String,
        default: 'rgba(0,0,0,0.5)'
      }
    }
  },
  
  // Color scheme
  colors: {
    // Primary color (buttons, links, highlights)
    primary: {
      type: String,
      default: '#1976D2',
      match: /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/
    },
    // Secondary color
    secondary: {
      type: String,
      default: '#DC004E',
      match: /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/
    },
    // Success color
    success: {
      type: String,
      default: '#4CAF50',
      match: /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/
    },
    // Warning color
    warning: {
      type: String,
      default: '#FF9800',
      match: /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/
    },
    // Error color
    error: {
      type: String,
      default: '#F44336',
      match: /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/
    },
    // Info color
    info: {
      type: String,
      default: '#2196F3',
      match: /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/
    },
    // Background colors
    background: {
      default: {
        type: String,
        default: '#FAFAFA'
      },
      paper: {
        type: String,
        default: '#FFFFFF'
      }
    },
    // Sidebar
    sidebar: {
      background: {
        type: String,
        default: '#1E293B'
      },
      text: {
        type: String,
        default: '#FFFFFF'
      },
      activeItem: {
        type: String,
        default: '#3B82F6'
      }
    },
    // Header/AppBar
    header: {
      background: {
        type: String,
        default: '#1976D2'
      },
      text: {
        type: String,
        default: '#FFFFFF'
      }
    }
  },
  
  // Typography
  typography: {
    fontFamily: {
      type: String,
      default: '"Roboto", "Helvetica", "Arial", sans-serif'
    },
    headingFontFamily: {
      type: String,
      default: '"Roboto", "Helvetica", "Arial", sans-serif'
    },
    fontSize: {
      type: Number,
      default: 14,
      min: 10,
      max: 20
    }
  },
  
  // Layout preferences
  layout: {
    // Sidebar style
    sidebarVariant: {
      type: String,
      enum: ['permanent', 'persistent', 'temporary'],
      default: 'permanent'
    },
    sidebarWidth: {
      type: Number,
      default: 240,
      min: 180,
      max: 320
    },
    // Dense mode for smaller screens
    denseMode: {
      type: Boolean,
      default: false
    },
    // Card border radius
    borderRadius: {
      type: Number,
      default: 8,
      min: 0,
      max: 24
    },
    // Show footer
    showFooter: {
      type: Boolean,
      default: true
    },
    footerText: {
      type: String,
      maxlength: 200
    }
  },
  
  // Dark mode settings
  darkMode: {
    enabled: {
      type: Boolean,
      default: true
    },
    // Override colors for dark mode
    colors: {
      background: {
        default: String,
        paper: String
      },
      sidebar: {
        background: String,
        text: String
      }
    }
  },
  
  // Custom CSS (for advanced customization)
  customCss: {
    type: String,
    maxlength: 50000
  },
  
  // Email templates branding
  emailBranding: {
    headerColor: {
      type: String,
      default: '#1976D2'
    },
    footerText: {
      type: String,
      default: 'Powered by LabMonitor'
    },
    showLogo: {
      type: Boolean,
      default: true
    }
  },
  
  // Metadata
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true
});

// Index
organizationThemeSchema.index({ organizationId: 1 });

// Pre-save hook
organizationThemeSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Generate CSS variables from theme
organizationThemeSchema.methods.toCssVariables = function() {
  return {
    '--color-primary': this.colors.primary,
    '--color-secondary': this.colors.secondary,
    '--color-success': this.colors.success,
    '--color-warning': this.colors.warning,
    '--color-error': this.colors.error,
    '--color-info': this.colors.info,
    '--color-bg-default': this.colors.background.default,
    '--color-bg-paper': this.colors.background.paper,
    '--color-sidebar-bg': this.colors.sidebar.background,
    '--color-sidebar-text': this.colors.sidebar.text,
    '--color-header-bg': this.colors.header.background,
    '--color-header-text': this.colors.header.text,
    '--font-family': this.typography.fontFamily,
    '--font-size-base': `${this.typography.fontSize}px`,
    '--border-radius': `${this.layout.borderRadius}px`,
    '--sidebar-width': `${this.layout.sidebarWidth}px`
  };
};

// Convert to MUI theme object
organizationThemeSchema.methods.toMuiTheme = function() {
  return {
    palette: {
      primary: { main: this.colors.primary },
      secondary: { main: this.colors.secondary },
      success: { main: this.colors.success },
      warning: { main: this.colors.warning },
      error: { main: this.colors.error },
      info: { main: this.colors.info },
      background: {
        default: this.colors.background.default,
        paper: this.colors.background.paper
      }
    },
    typography: {
      fontFamily: this.typography.fontFamily,
      fontSize: this.typography.fontSize
    },
    shape: {
      borderRadius: this.layout.borderRadius
    }
  };
};

// Static: Get or create theme for organization
organizationThemeSchema.statics.getOrCreate = async function(organizationId) {
  let theme = await this.findOne({ organizationId });
  
  if (!theme) {
    theme = new this({ organizationId });
    await theme.save();
  }
  
  return theme;
};

module.exports = mongoose.model('OrganizationTheme', organizationThemeSchema);
