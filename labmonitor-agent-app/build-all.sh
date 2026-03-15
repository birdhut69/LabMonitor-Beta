#!/bin/bash
# LabMonitor Agent - Build All Platforms Script
# This script builds the Electron app for all supported platforms

echo "========================================"
echo "LabMonitor Agent - Build All Platforms"
echo "========================================"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
print_status() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Check if we're in the right directory
if [ ! -f "package.json" ]; then
    print_error "package.json not found. Please run this script from the labmonitor-agent-app directory."
    exit 1
fi

# Check if node_modules exists
if [ ! -d "node_modules" ]; then
    print_status "Installing dependencies..."
    npm install
    if [ $? -ne 0 ]; then
        print_error "Failed to install dependencies"
        exit 1
    fi
fi

# Clean previous builds
print_status "Cleaning previous builds..."
rm -rf dist/
npm run clean 2>/dev/null || true

# Create build directory
mkdir -p build

# Create placeholder icons if they don't exist
if [ ! -f "build/icon.png" ]; then
    print_warning "Creating placeholder icon (build/icon.png)"
    # Create a simple 512x512 PNG icon (this is a placeholder)
    convert -size 512x512 xc:transparent -fill "#667eea" -draw "circle 256,256 256,50" build/icon.png 2>/dev/null || {
        print_warning "ImageMagick not available, creating simple icon file"
        echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" | base64 -d > build/icon.png
    }
fi

# Copy icons for different platforms
if [ -f "build/icon.png" ]; then
    print_status "Preparing icons for different platforms..."
    # Convert PNG to ICO for Windows
    convert build/icon.png -resize 256x256 build/icon.ico 2>/dev/null || cp build/icon.png build/icon.ico
    # Convert PNG to ICNS for macOS
    convert build/icon.png -resize 512x512 build/icon.icns 2>/dev/null || cp build/icon.png build/icon.icns
fi

# Build for current platform
print_status "Detecting current platform..."
CURRENT_PLATFORM=$(uname -s)

case $CURRENT_PLATFORM in
    Linux*)
        print_status "Building for Linux..."
        npm run build:linux
        if [ $? -eq 0 ]; then
            print_success "Linux build completed"
        else
            print_error "Linux build failed"
        fi
        ;;
    Darwin*)
        print_status "Building for macOS..."
        npm run build:mac
        if [ $? -eq 0 ]; then
            print_success "macOS build completed"
        else
            print_error "macOS build failed"
        fi
        ;;
    CYGWIN*|MINGW*|MSYS*)
        print_status "Building for Windows..."
        npm run build:win
        if [ $? -eq 0 ]; then
            print_success "Windows build completed"
        else
            print_error "Windows build failed"
        fi
        ;;
    *)
        print_warning "Unknown platform: $CURRENT_PLATFORM"
        print_status "Attempting to build for current platform..."
        npm run build
        ;;
esac

# Build for all platforms if requested
if [ "$1" = "--all" ]; then
    print_status "Building for all platforms..."
    
    # Linux
    print_status "Building for Linux..."
    npm run build:linux
    if [ $? -eq 0 ]; then
        print_success "Linux build completed"
    else
        print_error "Linux build failed"
    fi
    
    # macOS
    print_status "Building for macOS..."
    npm run build:mac
    if [ $? -eq 0 ]; then
        print_success "macOS build completed"
    else
        print_error "macOS build failed"
    fi
    
    # Windows
    print_status "Building for Windows..."
    npm run build:win
    if [ $? -eq 0 ]; then
        print_success "Windows build completed"
    else
        print_error "Windows build failed"
    fi
fi

# Show build results
print_status "Build results:"
if [ -d "dist" ]; then
    echo "Built files:"
    find dist -type f -name "*.exe" -o -name "*.dmg" -o -name "*.AppImage" -o -name "*.deb" -o -name "*.rpm" | while read file; do
        size=$(du -h "$file" | cut -f1)
        echo "  $file ($size)"
    done
else
    print_warning "No dist directory found"
fi

print_success "Build process completed!"
echo ""
echo "Next steps:"
echo "1. Test the built application"
echo "2. Install as a service using the appropriate installer script:"
echo "   - Windows: install_windows_service.bat (run as Administrator)"
echo "   - macOS: ./install_macos_service.sh"
echo "   - Linux: sudo ./install_linux_service.sh"
echo "3. Distribute the built files to target devices"
