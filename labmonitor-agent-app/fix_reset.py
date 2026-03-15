import re
with open('main.js', 'r') as f:
    content = f.read()

# Find and replace startup to reset PIN flag
old = r"(isBroadcasting = true;\n  _lastBroadcastParams = params;)"
new = r"\1\n  _exitedViaPIN = false; // Reset PIN exit flag when broadcast starts"

content = re.sub(old, new, content)

with open('main.js', 'w') as f:
    f.write(content)
print("Reset added to startBroadcast")
