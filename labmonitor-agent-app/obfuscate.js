const JavaScriptObfuscator = require('javascript-obfuscator');
const fs = require('fs');
const path = require('path');

// Configuration for obfuscation
const obfuscatorOptions = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.75,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.4,
  debugProtection: true,
  debugProtectionInterval: 2000,
  disableConsoleOutput: true,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: true,
  renameGlobals: false,
  selfDefending: true,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 10,
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayEncoding: ['rc4'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 2,
  stringArrayWrappersChainedCalls: true,
  stringArrayWrappersParametersMaxCount: 4,
  stringArrayWrappersType: 'function',
  stringArrayThreshold: 0.75,
  transformObjectKeys: true,
  unicodeEscapeSequence: false
};

// Files to obfuscate
const filesToObfuscate = [
  'main.js',
  'preload.js',
  'security.js'
];

console.log('🔒 Starting code obfuscation for production build...\n');

// Create obfuscated directory
const obfDir = path.join(__dirname, 'obfuscated');
if (!fs.existsSync(obfDir)) {
  fs.mkdirSync(obfDir, { recursive: true });
}

filesToObfuscate.forEach(file => {
  const filePath = path.join(__dirname, file);
  
  if (!fs.existsSync(filePath)) {
    console.warn(`⚠️  Skipping ${file} (not found)`);
    return;
  }
  
  console.log(`🔐 Obfuscating ${file}...`);
  
  const sourceCode = fs.readFileSync(filePath, 'utf8');
  const obfuscationResult = JavaScriptObfuscator.obfuscate(sourceCode, obfuscatorOptions);
  
  const outputPath = path.join(obfDir, file);
  fs.writeFileSync(outputPath, obfuscationResult.getObfuscatedCode());
  
  console.log(`   ✅ ${file} obfuscated → obfuscated/${file}`);
});

console.log('\n✅ Code obfuscation complete!');
console.log('📦 Obfuscated files are in: obfuscated/');
console.log('\n⚠️  IMPORTANT: Copy obfuscated files to root before building:');
console.log('   cp obfuscated/* .');
