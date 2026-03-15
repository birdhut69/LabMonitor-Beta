#!/usr/bin/env python3
"""Convert PS1 and BAT files to proper Windows encoding (BOM + CRLF)."""
import os

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PS1 = os.path.join(BASE, 'deploy', 'setup-labmonitor-offline.ps1')
BAT = os.path.join(BASE, 'INSTALL-SERVER.bat')
BOM = b'\xef\xbb\xbf'

def convert_file(path, add_bom=False):
    with open(path, 'rb') as f:
        data = f.read()
    # Strip any existing BOM
    if data.startswith(BOM):
        data = data[3:]
    # Normalize line endings: CRLF -> LF -> CRLF
    data = data.replace(b'\r\n', b'\n').replace(b'\r', b'\n').replace(b'\n', b'\r\n')
    with open(path, 'wb') as f:
        if add_bom:
            f.write(BOM)
        f.write(data)
    return data

def verify(path, expect_bom):
    with open(path, 'rb') as f:
        d = f.read()
    has_bom = d[:3] == BOM
    content = d[3:] if has_bom else d
    crlf = content.count(b'\r\n')
    bare_lf = content.count(b'\n') - crlf
    lines = crlf + (1 if not content.endswith(b'\r\n') else 0)
    non_ascii = sum(1 for b in content if b > 127)
    name = os.path.basename(path)
    print(f"{name}: size={len(d)}, BOM={'YES' if has_bom else 'NO'} (expect={expect_bom}), CRLF={crlf}, bare_LF={bare_lf}, non_ASCII={non_ascii}")
    if has_bom != expect_bom:
        print(f"  ERROR: BOM mismatch!")
    if bare_lf > 0:
        print(f"  ERROR: {bare_lf} bare LF found!")
    if non_ascii > 0:
        print(f"  ERROR: {non_ascii} non-ASCII bytes in content!")
    if has_bom == expect_bom and bare_lf == 0 and non_ascii == 0:
        print(f"  PASS")

print("Converting files...")
convert_file(PS1, add_bom=True)
convert_file(BAT, add_bom=False)
print()
print("Verification:")
verify(PS1, expect_bom=True)
verify(BAT, expect_bom=False)
print()
print("Done!")
