"""Offline regressions for exact public status and immutable retained evidence."""
from pathlib import Path
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
import unittest
from owner_confirmation_projection import load_owner_confirmation, project_owner_confirmation
from public_status_policy import STATUS, FORBIDDEN, apply, projection, runtime, CURRENT_COPY_REFERENCE
from current_record_copy import current_record_copy

ROOT = Path(__file__).resolve().parents[1]

def protected(public):
    paths = [p for p in public.rglob('*') if p.is_file() and (p.relative_to(public).parts[0] in {'evidence','manus-storage'} or p.suffix == '.json')]
    return {str(p.relative_to(public)): hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}

def mask_current_customer_sentences(path, text):
    """Exclude only current display fields; machine identifiers and history stay strict."""
    if path.suffix == '.json':
        def current_strings(value, reference=None):
            if isinstance(value, list):
                for item in value:
                    yield from current_strings(item, reference)
            elif isinstance(value, dict):
                reference = value.get('record_reference') or value.get('recordReference') or value.get('id') or reference
                for key, item in value.items():
                    if reference == CURRENT_COPY_REFERENCE and key in {'content_text', 'summary', 'description', 'currentRecordSummary', 'seoDescription'} and isinstance(item, str):
                        yield item
                    elif isinstance(item, (dict, list)):
                        yield from current_strings(item, reference)
        for value in current_strings(json.loads(text)):
            for ascii_only in (True, False):
                text = text.replace(json.dumps(value, ensure_ascii=ascii_only), '""')
    elif path.suffix == '.xml':
        text = re.sub(r'<item>[\s\S]*?</item>', lambda match: '' if CURRENT_COPY_REFERENCE in match[0] else match[0], text)
    elif path.name == 'llms.txt':
        text = re.sub(r'## (?:Latest checkout status|Current accepted checkout observation)\n[\s\S]*?(?=\n## |$)', '', text)
    return text

class PolicyTests(unittest.TestCase):
    def test_owner_legacy_original_is_retained_but_not_rendered(self):
        owner=load_owner_confirmation(ROOT/'public','GROWTH10')
        self.assertEqual(owner['confirmation_date'],'2026-12-17')
        html='<head><script id="owner-confirmation-schema">{}</script></head><!-- OWNER_CONFIRMATION_START -->Owner Confirmed<!-- OWNER_CONFIRMATION_END -->'
        self.assertEqual(project_owner_confirmation(html,owner,'index.html'),'<head></head>')
    def test_cart_never_gets_status_or_new_label(self):
        for value in ['Owner Confirmed','Owner Verified','Verified at Cart','Manually Verified','Verified Daily','Verified working at checkout']:
            cart={'record_reference':'growth10-cart-fixture','observation_type':'cart','status':value,'observed_at':'2026-12-17','total_cad':'100.00'}
            p=projection(cart,{'checkout'})
            self.assertNotIn('status',p)
            self.assertEqual(p['total_cad'],'100.00')
            self.assertEqual(p['record_reference'],cart['record_reference'])
        self.assertEqual(projection({'record_reference':'checkout','status':'owner-reviewed'},{'checkout'})['status'],STATUS)
    def test_regeneration_and_build_never_edit_original_json_or_photos(self):
        with tempfile.TemporaryDirectory() as temporary:
            public=Path(temporary)/'public';shutil.copytree(ROOT/'public',public)
            before=protected(public)
            subprocess.run(['python3','-B',str(ROOT/'scripts/project-existing-current-record.py'),str(public)],cwd=ROOT,check=True,capture_output=True)
            self.assertEqual(protected(public),before)
            out=Path(temporary)/'pages'
            subprocess.run(['node',str(ROOT/'scripts/prepare-pages-tree.mjs'),str(public),str(out)],cwd=ROOT,check=True,capture_output=True)
            self.assertEqual(protected(public),before)
            self.assertFalse((out/'owner-confirmation.json').exists())
            for p in out.rglob('*'):
                if p.is_file() and p.suffix in {'.html','.json','.xml','.txt','.js'} and p.relative_to(out).parts[0] not in {'evidence','manus-storage'}:
                    s=p.read_text();self.assertFalse(FORBIDDEN.search(s),str(p))
                    inspected = mask_current_customer_sentences(p, s)
                    for m in re.finditer('verified at checkout',inspected,re.I):
                        customer_current = p.suffix == '.html' and (CURRENT_COPY_REFERENCE in s or 'current-projection-card' in s)
                        self.assertIn(m[0], {STATUS, 'Verified at checkout'} if customer_current else {STATUS}, str(p))
            current=json.loads((out/'api/current-record.json').read_text())
            source=json.loads((public/'api/current-record.json').read_text())
            status=json.loads((public/'checkout-status.json').read_text())
            self.assertEqual(current['status'],STATUS)
            self.assertEqual(current['record_reference'],status['record_reference'])
            if status.get('verification_date') and not status.get('observed_at'):
                self.assertEqual(current['verification_date'],status['verification_date'])
                self.assertNotIn('total_cad',current)
                commercial=json.loads((out/'api/commercial-record.json').read_text())
            else:
                commercial=current
            for key in ('record_reference','observed_at','total_cad','discount_cad','evidence_url'):
                self.assertEqual(commercial[key],source[key],key)
            detail=out/status['record_url'].strip('/')/'record.json'
            self.assertEqual(current_record_copy(json.loads(detail.read_text())),current)
    def test_runtime_never_reintroduces_variations(self):
        self.assertIn('observationType==="checkout"',runtime('function Ia(a){return "Owner Confirmed"}'))

if __name__=='__main__':unittest.main(verbosity=2)
