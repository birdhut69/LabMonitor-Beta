with open('main.js', 'r') as f:
    lines = f.readlines()

# Find and fix the bad section around line 9750
new_lines = []
skip_next = False
for i, line in enumerate(lines):
    if '_exitedViaPIN = false; // Reset PIN exit flag when broadcast starts' in line and '// store for window close recovery' in line:
        # Skip the malformed line
        skip_next = True
        continue
    new_lines.append(line)

with open('main.js', 'w') as f:
    f.writelines(new_lines)
print("Cleaned")
