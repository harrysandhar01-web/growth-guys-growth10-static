import unittest
import tempfile
from pathlib import Path
import public_status_policy as policy


class CurrentCustomerSentenceTests(unittest.TestCase):
    def test_current_feed_text_not_machine_status(self):
        ref = policy.CURRENT_COPY_REFERENCE
        value = {'id': ref, 'status': policy.STATUS, 'content_text': 'Verified at Checkout. GROWTH10; Product: MOTS-c.'}
        result = policy.projection(value, {ref})
        self.assertEqual(result['status'], 'Verified at Checkout')
        self.assertEqual(result['content_text'], 'Verified at checkout. GROWTH10; Product: MOTS-c.')
        self.assertEqual(value['content_text'], 'Verified at Checkout. GROWTH10; Product: MOTS-c.')

    def test_historical_feed_text_keeps_original_case(self):
        value = {'id': 'historical-reference', 'content_text': 'Verified at Checkout. Historical product.'}
        self.assertEqual(policy.projection(value, {'historical-reference'}), value)

    def test_current_xml_and_llms_only(self):
        ref = policy.CURRENT_COPY_REFERENCE
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            xml = '<rss><channel><item><guid>' + ref + '</guid><description>Verified at Checkout. Current.</description></item><item><guid>historical-reference</guid><description>Verified at Checkout. Historical.</description></item></channel></rss>'
            (root / 'feed.xml').write_text(xml)
            (root / 'llms.txt').write_text('# GROWTH10\n\n## Latest checkout status\nVerified at Checkout. Current.\n\n## Historical\nVerified at Checkout. Historical.\n')
            policy.apply(root, deployment=True)
            result = (root / 'feed.xml').read_text()
            self.assertIn('Verified at checkout. Current.', result)
            self.assertIn('Verified at Checkout. Historical.', result)
            self.assertIn('Verified at checkout. Current.', (root / 'llms.txt').read_text())
            self.assertIn('Verified at Checkout. Historical.', (root / 'llms.txt').read_text())


if __name__ == '__main__':
    unittest.main()
