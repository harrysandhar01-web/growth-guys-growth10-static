"""Isolated status projection tests. No merchant or repository writes."""
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from project_checkout_status import project, STATUS


class RepublishedStatus(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.image = self.root / 'fixture.bin'
        self.image.write_bytes(b'fixture only')
        self.prior = dict(code='GROWTH10', observation_type='checkout', run_type='automated',
                          observed_at='2027-01-01T12:05:55.451Z', verification_date='2027-01-01',
                          record_reference='old', record_url='/old/', evidence_url='/fixture.bin',
                          evidence_sha256=hashlib.sha256(self.image.read_bytes()).hexdigest(),
                          published_at='2027-01-01T13:34:57.060Z', status=STATUS)
        self.latest = dict(self.prior, record_reference='new', record_url='/new/',
                           published_at='2027-01-02T04:15:18.704Z', payment_method='Interac e-Transfer',
                           currency_fee_discount_cad='2.70', status='Verified at checkout')
        self.aliases = ['checkout-status.json', 'api/checkout-status.json']
        for name in self.aliases + ['old/record.json']:
            self.write(name, self.prior)

    def write(self, name, value):
        path = self.root / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(value))

    def prepare(self):
        self.write('api/current-record.json', self.latest)
        self.write('new/record.json', self.latest)

    def check(self, expected):
        for name in self.aliases:
            self.assertEqual(json.loads((self.root / name).read_text()), expected)

    def test_both_aliases_follow_verified_republication_without_changing_history(self):
        self.prepare()
        for deployment in [False, True]:
            project(self.root, deployment)
            self.check(dict(self.latest, status=STATUS))
        for name, expected in [('old/record.json', self.prior), ('new/record.json', self.latest)]:
            self.assertEqual((self.root / name).read_text(), json.dumps(expected))

    def test_reject_unrelated_or_older_copy(self):
        for change in [dict(published_at='2027-01-01T13:34:57.059Z'),
                       dict(published_at=self.prior['published_at']), dict(run_type='manual'),
                       dict(verification_date='2026-12-31'), dict(code='VIP10'),
                       dict(evidence_sha256='0'*64)]:
            original = self.latest
            self.latest = dict(original, **change)
            self.prepare()
            project(self.root)
            self.check(self.prior)
            self.latest = original

    def test_event_bound_status_cannot_be_rekeyed_or_repriced(self):
        for name in self.aliases:
            self.write(name, dict(self.prior, evidence_event_key='event', total_cad='44.30'))
        from project_checkout_status import supersedes_status
        original = dict(self.prior, evidence_event_key='event', total_cad='44.30')
        later = dict(original, published_at=self.latest['published_at'])
        self.assertTrue(supersedes_status(later, original))
        for key in ('evidence_event_key', 'record_reference', 'shipping_cad', 'total_cad',
                    'payment_method', 'payment_method_changed', 'evidence_url'):
            self.assertFalse(supersedes_status(dict(later, **{key:'changed'}), original), key)

    def test_archive_and_original_bytes_are_required(self):
        self.prepare()
        self.write('new/record.json', dict(self.latest, payment_method='changed'))
        with self.assertRaisesRegex(ValueError, 'archive_mismatch'):
            project(self.root)
        self.check(self.prior)
        self.prepare()
        self.image.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'evidence_hash_mismatch'):
            project(self.root)
        self.check(self.prior)


if __name__ == '__main__':
    unittest.main()
