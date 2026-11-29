import io, json, sys
spec = json.load(sys.stdin)
path = spec['path']
text = io.open(path, encoding='utf-8', newline='').read().replace('\r\n', '\n')
for old, new in spec['edits']:
    if old not in text:
        sys.exit('PATTERN NOT FOUND in %s:\n%s' % (path, old[:300]))
    if text.count(old) != 1:
        sys.exit('PATTERN NOT UNIQUE (%dx) in %s:\n%s' % (text.count(old), path, old[:200]))
    text = text.replace(old, new, 1)
io.open(path, 'w', encoding='utf-8', newline='\n').write(text)
print('patched', path)
