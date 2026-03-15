import re
with open('main.js.bak2', 'r') as f:
    content = f.read()
content = re.sub(r'sudo (?!-n )', 'sudo -n ', content)
with open('main.js.new', 'w') as f:
    f.write(content)
print('Done. sudo -n count:', content.count('sudo -n'))
