import contextlib
import io
import shutil
import uuid
import unittest
from pathlib import Path
from unittest.mock import patch
import gen_reason_docs as generator

class ReasonDocsTest(unittest.TestCase):
    def test_catalogue_and_staleness(self):
        parent = Path(__file__).resolve().parent
        root = parent / ('.reason-docs-test-' + uuid.uuid4().hex)
        root.mkdir()
        try:
            (root / 'spec/policy').mkdir(parents=True)
            (root / 'docs').mkdir()
            (root / 'spec/policy/reasons.json').write_text(
                '[{"code":"sample","meaning":"A | B","fix":"Review."}]', encoding='utf-8')
            with patch.object(generator, 'ROOT', root):
                generator.main([])
                generator.main(['--check'])
                page = root / 'docs/reason-codes.md'
                self.assertIn(r'A \| B', page.read_text(encoding='utf-8'))
                page.write_text('stale', encoding='utf-8')
                with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
                    generator.main(['--check'])
                self.assertEqual(error.exception.code, 1)
                page.unlink()
                with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                    generator.main(['--check'])
        finally:
            assert root.resolve().parent == parent
            shutil.rmtree(root)

    def test_duplicate_codes_rejected(self):
        record = {'code': 'sample', 'meaning': 'Meaning', 'fix': 'Review.'}
        with self.assertRaises(ValueError):
            generator.render([record, record])

if __name__ == '__main__':
    unittest.main()
