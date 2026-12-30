"""Customer-facing status policy. Accepted source records and evidence are immutable.

Only the deployment copy receives JSON/feed projections. Source mode updates
rendered HTML only. Owner confirmation is never checkout evidence.
"""
from pathlib import Path
import argparse
import json
import re

STATUS = 'Verified at Checkout'
MARKER = re.compile(r'<!-- OWNER_CONFIRMATION_START -->[\s\S]*?<!-- OWNER_CONFIRMATION_END -->\n?')
SCHEMA = re.compile(r'<script\b[^>]*\bid=[\"\']owner-confirmation-schema[\"\'][^>]*>[\s\S]*?</script>\n?', re.I)
FORBIDDEN = re.compile(r'\b(?:Owner[- ](?:Confirmed|Verified)|Manually Verified|Latest Retained (?:Machine )?Checkout Record|Internal Confirmation|Verified Daily(?: at Checkout)?|Verified working at checkout|Verified at Cart)\b', re.I)
CHECKOUT_LABEL = re.compile(r'\b(?:Last )?Verified at checkouts?(?: records?| evidence| verification)?\b', re.I)
IDENTITY = re.compile(r'(?:url|path|reference|slug|canonical|id|sha256|hash)$', re.I)
STATUS_KEYS = {'status', 'source_status', 'verificationLabel', 'verification_label', 'outcome', 'recordType'}
PRIVATE = {'ownerConfirmed', 'ownerConfirmedAt', 'confirmation_date', 'owner_publication_request', 'private_capture_receipt', 'private_capture_receipt_sha256'}

CURRENT_COPY_REFERENCE = json.loads(Path(__file__).with_name('current-record-copy-corrections.json').read_text())['record_reference']


def checkout_records(public):
    approved = set()
    for path in (public / 'owner-records').glob('*/record.json'):
        data = json.loads(path.read_text())
        if data.get('status') == STATUS and data.get('timestamp_precision') == 'date' and data.get('verification_date'):
            approved.add(data['record_reference'])
            continue
        scope = data.get('observation_type')
        evidence = data.get('evidence_url', '')
        is_checkout = scope == 'checkout' or (scope is None and 'checkout record' in data.get('scope', '').lower())
        if (is_checkout and not data.get('estimated_total') and data.get('record_reference')
                and evidence.startswith('/evidence/') and (public / evidence.lstrip('/')).is_file()):
            approved.add(data['record_reference'])
    return approved


def text(value, supported=True):
    # Remove owner and cart claims instead of inventing another verification label.
    value = FORBIDDEN.sub('', value)
    value = CHECKOUT_LABEL.sub(STATUS if supported else '', value)
    value = re.sub(r'Verified\s+Verified at Checkout', STATUS, value, flags=re.I)
    return value


def runtime(value):
    value = value.replace('Verified Daily at Checkout', STATUS).replace('Verified Daily (Canada)', STATUS + ' (Canada)')
    value = text(value)
    value = re.sub(r'function Ia\(a\)\{[^}]*\}',
                   'function Ia(a){return Br().currentRecord?.observationType==="checkout"?"Verified at Checkout":""}', value)
    for old in ['Verification Pending', 'Verification record pending', 'Loading verification record…', 'Site maintenance — daily verification status not publicly updated.', 'Site maintenance']:
        value = value.replace(old, '')
    value = value.replace('function g10PageMetadata(a,n,i,r){if(window.__CHECKOUT_STATUS__&&r?.pageMetadata)return r.pageMetadata;', 'function g10PageMetadata(a,n,i,r){')
    value = value.replace('function g10PageMetadata(a,n,i,r){', 'function g10PageMetadata(a,n,i,r){if(window.__CHECKOUT_STATUS__&&r?.pageMetadata)return r.pageMetadata;')
    return value


def html(value, supported=True):
    value = MARKER.sub('', value)
    value = SCHEMA.sub('', value)
    value = value.replace('Verified Daily at Checkout', STATUS).replace('Verified Daily (Canada)', STATUS + ' (Canada)')
    # Operational daily outcomes are not customer verification statuses.
    value = re.sub(r'<section\b[^>]*id=[\"\']daily-status[\"\'][^>]*>[\s\S]*?</section>', '', value)
    value = text(value, supported)
    value = value.replace('Site maintenance — daily verification status not publicly updated.', '').replace('Site maintenance', '')
    if CURRENT_COPY_REFERENCE in value or 'current-projection-card' in value:
        value = value.replace('Verified at Checkout.', 'Verified at checkout.')
    return value


def projection(data, approved, supported=False):
    if isinstance(data, list):
        return [projection(item, approved, supported) for item in data]
    if not isinstance(data, dict):
        return text(data, supported) if isinstance(data, str) else data
    reference = data.get('record_reference') or data.get('recordReference') or data.get('id')
    if reference:
        supported = reference in approved
    if data.get('observation_type') == 'cart' or data.get('observationType') == 'cart':
        supported = False
    result = {}
    for key, value in data.items():
        if key in PRIVATE:
            continue
        if key in STATUS_KEYS:
            # Technical API/React Query states are stable machine identifiers.
            if value in {'success', 'idle', 'pending', 'error', 'accepted'}:
                result[key] = value
            elif supported:
                result[key] = STATUS
            continue
        if isinstance(value, str):
            result[key] = value if IDENTITY.search(key) else text(value, supported)
            if reference == CURRENT_COPY_REFERENCE and key in {'content_text', 'summary', 'description', 'currentRecordSummary', 'seoDescription'}:
                result[key] = result[key].replace('Verified at Checkout.', 'Verified at checkout.')
            if not supported:
                result[key] = re.sub(r'\bverified checkout record\b', 'record', result[key], flags=re.I)
        else:
            result[key] = projection(value, approved, supported)
    return result


def apply(public, deployment=False, source_records=None):
    public = Path(public)
    approved = checkout_records(Path(source_records) if source_records else public)
    changed = []
    for path in sorted(public.rglob('*')):
        if not path.is_file():
            continue
        relative = path.relative_to(public)
        # All original evidence, including text excerpts, stays byte-identical.
        if relative.parts[0] in {'evidence', 'manus-storage'}:
            continue
        suffix = path.suffix
        if suffix not in {'.html', '.json', '.xml', '.txt', '.js'}:
            continue
        if not deployment and (suffix != '.html' or relative.parts[0] == 'api'):
            continue
        original = path.read_text()
        parts = relative.parts
        supported = not (parts[0] in {'owner-records', 'observations'} and len(parts) > 2 and parts[1] not in approved)
        if parts[0] == 'verification-archive' and len(parts) > 2:
            supported = False
        if not deployment:
            supported = not (len(parts)>2 and parts[1].startswith('growth10-cart-'))
        if suffix == '.html' and original.lstrip().startswith('{'):
            if not deployment:
                continue
            updated = json.dumps(projection(json.loads(original), approved), indent=2) + '\n'
        elif suffix == '.json':
            if path.name == 'owner-confirmation.json':
                path.unlink()
                changed.append(str(relative))
                continue
            if path.name == 'deployment-manifest.json':
                continue
            updated = json.dumps(projection(json.loads(original), approved), indent=2) + '\n'
        elif suffix == '.js':
            updated = runtime(original)
        elif suffix == '.html':
            updated = html(original, supported)
            # Archive-only hydration must not manufacture checkout statuses.
            def state(match):
                raw = match[2].rstrip(';\n ')
                data = json.loads(raw)
                before = json.dumps(data, sort_keys=True)
                for query in data.get('json', {}).get('queries', []):
                    current = query.get('state', {}).get('data')
                    if current is not None:
                        query['state']['data'] = projection(current, approved)
                if json.dumps(data, sort_keys=True) == before:
                    return match[0]
                return match[1] + json.dumps(data, separators=(',', ':')).replace('<', '\\u003c') + ';' + match[3]
            updated = re.sub(r'(<script[^>]*>window\.__RQ_STATE__\s*=\s*)(.*?)(</script>)', state, updated, flags=re.S) if deployment else updated
        else:
            updated = text(original)
            if suffix == '.xml':
                updated = re.sub(r'<item>[\s\S]*?</item>', lambda match: match[0].replace('Verified at Checkout.', 'Verified at checkout.') if CURRENT_COPY_REFERENCE in match[0] else match[0], updated)
            elif path.name == 'llms.txt':
                updated = re.sub(r'(## (?:Latest checkout status|Current accepted checkout observation)\n)([\s\S]*?)(?=\n## |$)', lambda match: match[1] + match[2].replace('Verified at Checkout.', 'Verified at checkout.'), updated)
        if updated != original:
            path.write_text(updated)
            changed.append(str(relative))
    return {'approved_status': STATUS, 'checkout_record_count': len(approved), 'files_changed': changed}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('public_directory', type=Path)
    parser.add_argument('--deployment', action='store_true')
    parser.add_argument('--source-records', type=Path)
    args = parser.parse_args()
    print(json.dumps(apply(args.public_directory, args.deployment, args.source_records)))
