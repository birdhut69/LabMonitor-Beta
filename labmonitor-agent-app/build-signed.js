// Script to add certificate info to package.json
const fs = require('fs');
const path = require('path');

const packagePath = path.join(__dirname, 'package.json');
const pkg = require(packagePath);

// Add signing configuration
pkg.build = pkg.build || {};
pkg.build.win = pkg.build.win || {};

// For now, we'll configure for self-signing
// In production, you'd add your certificate here
pkg.build.win.signingHashAlgorithms = ['sha256'];
pkg.build.win.sign = null; // Disable signing for now

// Add more trusted metadata
pkg.build.win.publisherName = "LabMonitor";
pkg.build.win.verifyUpdateCodeSignature = false;

// Write back
fs.writeFileSync(packagePath, JSON.stringify(pkg, null, 2));

console.log('✅ Package.json updated for antivirus compatibility');
console.log('Note: For production, get a proper code signing certificate');
