import re
with open('main.js', 'r') as f:
    content = f.read()

# Find the polling code and add PIN check
old = r"if \(!currentBroadcastSession \|\| currentBroadcastSession !== b\.sessionId\) \{"
new = "if ((!currentBroadcastSession || currentBroadcastSession !== b.sessionId) && !_exitedViaPIN) {"

content = re.sub(old, new, content)

with open('main.js', 'w') as f:
    f.write(content)
print("Polling check updated")
