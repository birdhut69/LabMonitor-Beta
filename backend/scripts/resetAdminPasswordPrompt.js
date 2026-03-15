#!/usr/bin/env node
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const readline = require('readline');
require('dotenv').config();

function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, ans => { rl.close(); resolve(ans); }));
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;

    stdout.write(question);
    stdin.resume();
    stdin.setRawMode(true);
    let password = '';

    function onData(ch) {
      ch = ch + '';
      switch (ch) {
        case '\r':
        case '\n':
          stdout.write('\n');
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          resolve(password);
          break;
        case '\u0003': // Ctrl+C
          stdout.write('\n');
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.exit(1);
          break;
        case '\u0008': // backspace (may not work in all terminals)
        case '\u007f':
          if (password.length > 0) {
            password = password.slice(0, -1);
            stdout.clearLine();
            stdout.cursorTo(0);
            stdout.write(question + '*'.repeat(password.length));
          }
          break;
        default:
          password += ch;
          stdout.write('*');
          break;
      }
    }

    stdin.on('data', onData);
  });
}

async function run() {
  try {
    const usernameInput = (process.env.USERNAME) ? process.env.USERNAME : await prompt('Username (default it_admin): ');
    const username = (usernameInput && usernameInput.trim()) ? usernameInput.trim().toLowerCase() : 'it_admin';
    const password = process.env.PASSWORD || await promptHidden('New password: ');
    if (!password) {
      console.error('No password entered, aborting.');
      process.exit(1);
    }

    const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor';
    await mongoose.connect(mongoUri, { useNewUrlParser: true, useUnifiedTopology: true });

    const user = await User.findOne({ username });
    if (!user) {
      console.error(`User not found: ${username}`);
      process.exit(2);
    }

    const rounds = 12;
    user.passwordHash = await bcrypt.hash(password, rounds);
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;

    await user.save();
    console.log(`✅ Password updated for user: ${username}`);
  } catch (err) {
    console.error('❌ Failed to update password:', err && err.message ? err.message : err);
    process.exit(3);
  } finally {
    try { await mongoose.disconnect(); } catch (e) {}
  }
}

run();
