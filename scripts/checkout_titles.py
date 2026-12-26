"""Disambiguate collisions only, using the retained checkout time in Vancouver."""
from collections import defaultdict
from datetime import datetime
import json
from pathlib import Path
import re
from zoneinfo import ZoneInfo


def distinguish(root):
    groups = defaultdict(list)
    for file in (root / 'owner-records').glob('growth10-checkout-*/index.html'):
        html = file.read_text()
        title = re.search(r'<title>(GROWTH10 checkout verification — [^<]+)</title>', html)
        if title:
            groups[title[1]].append(file)
    for title, files in groups.items():
        if len(files) < 2:
            continue
        for file in files:
            record = json.loads(file.with_name('record.json').read_bytes())
            if record['record_reference'] != file.parent.name:
                raise ValueError('Checkout title identity mismatch')
            stamp = datetime.fromisoformat(record['observed_at'].replace('Z', '+00:00'))
            if stamp.tzinfo is None:
                raise ValueError('Checkout time lacks offset')
            local = stamp.astimezone(ZoneInfo('America/Vancouver'))
            time = local.strftime('%H:%M:%S %Z')
            html = file.read_bytes()
            file.write_bytes(html.replace(f'<title>{title}</title>'.encode(),
                                          f'<title>{title} · {time}</title>'.encode(), 1))
