import re
with open('main.js', 'r') as f:
    content = f.read()

# Fix the duplicate/malformed lines
bad = r"_exitedViaPIN = false; // Reset PIN exit flag when broadcast starts\n  _exitedViaPIN = false; // Reset PIN exit flag when broadcast starts // store for window close recovery"
good = r"_lastBroadcastParams = params; // store for window close recovery\n  _exitedViaPIN = false; // Reset PIN exit flag when broadcast starts"

content = content.replace(bad, good)

with open('main.js', 'w') as f:
    f.write(content)
print("Fixed")
