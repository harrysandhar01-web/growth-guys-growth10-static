"""Current presentation corrections only; original accepted records are never written."""
from pathlib import Path
import json

CORRECTION = json.loads(Path(__file__).with_name('current-record-copy-corrections.json').read_text())


def current_record_copy(record):
    correction = next((row for row in [CORRECTION, *CORRECTION.get('additional', [])]
                       if record.get('record_reference') == row['record_reference']), None)
    if correction is None:
        return record
    for key in ('observed_at', 'published_at', 'evidence_sha256'):
        if key == 'evidence_sha256' and key not in record:
            continue
        if record.get(key) != correction[key]:
            raise ValueError('current_copy_binding_mismatch:' + key)
    return dict(record, **correction['fields'])


def assert_current_copy_matches_accepted(current, accepted):
    if current != current_record_copy(accepted):
        raise ValueError('accepted_archive_current_copy_mismatch')
