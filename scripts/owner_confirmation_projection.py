"""Separate public owner confirmation from retained machine checkout evidence.

This module never collects evidence or edits checkout JSON, history or artifacts.
It only prepends owner status inside the existing primary current-record module.
"""
from datetime import date
from html import escape
from html.parser import HTMLParser
from pathlib import Path
import argparse
import json
import re

FIELDS = {'code', 'status', 'source', 'confirmation_date', 'time_zone', 'basis'}
STATUS = 'Verified working at checkout'
PUBLIC_STATUS = 'Verified at checkout'
BASIS = 'Explicit owner confirmation; separate from retained machine checkout evidence.'
MARKER = re.compile(r'<!-- OWNER_CONFIRMATION_START -->[\s\S]*?<!-- OWNER_CONFIRMATION_END -->\n?')
SCHEMA = re.compile(r'<script\b[^>]*\bid="owner-confirmation-schema"[^>]*>[\s\S]*?</script>\n?')
VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'}


def load_owner_confirmation(public, code):
    path = Path(public) / 'owner-confirmation.json'
    if not path.exists():
        return None
    value = json.loads(path.read_text())
    if (not isinstance(value, dict) or set(value) != FIELDS or value['code'] != code
            or value['status'] != STATUS or value['source'] != 'owner_confirmation'
            or value['time_zone'] != 'America/Toronto' or value['basis'] != BASIS):
        raise ValueError('invalid_owner_confirmation_schema')
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value['confirmation_date']):
        raise ValueError('invalid_owner_confirmation_date')
    date.fromisoformat(value['confirmation_date'])
    return value


class Modules(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=False)
        self.source = source
        self.lines = [0] + [m.end() for m in re.finditer('\n', source)]
        self.stack = []
        self.modules = []
        self.feed(source)

    def position(self):
        line, column = self.getpos()
        return self.lines[line - 1] + column

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = set(attrs.get('class', '').split())
        primary = tag in {'section', 'div'} and (attrs.get('id') == 'current-record' or bool(classes & {
            'current-record-refresh', 'verification-record-summary', 'current-verification-banner'}))
        if tag not in VOID:
            self.stack.append((tag, self.position() + len(self.get_starttag_text()), primary))

    def handle_startendtag(self, tag, attrs):
        pass

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == tag:
                entry = self.stack[index]
                del self.stack[index:]
                if entry[2]:
                    self.modules.append((entry[1], self.position()))
                return


def project_owner_confirmation(html, confirmation, relative):
    # Owner statements are private diagnostics, never checkout verification.
    return SCHEMA.sub('', MARKER.sub('', html))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('public_directory', type=Path)
    args = parser.parse_args()
    public = args.public_directory.resolve()
    path = public / 'owner-confirmation.json'
    if not path.exists():
        return
    code = json.loads(path.read_text()).get('code')
    if code not in {'GROWTH10', 'VIP10'}:
        raise ValueError('invalid_owner_confirmation_code')
    confirmation = load_owner_confirmation(public, code)
    outputs = []
    for relative in ['index.html', code.lower() + '/index.html']:
        path = public / relative
        original = path.read_text()
        projected = project_owner_confirmation(original, confirmation, relative)
        if projected != original:
            outputs.append((path, projected))
    for path, projected in outputs:
        path.write_text(projected)
        print(path.relative_to(public))
    from public_status_policy import apply
    print(json.dumps(apply(public)))
    from project_checkout_status import project as project_checkout_status
    print(json.dumps(project_checkout_status(public)))
    # Content edits and evidence observations have independent date provenance.
    import runpy
    dates = runpy.run_path(str(Path(__file__).with_name('project-page-modification-dates.py')))
    dates['project'](public, code)


if __name__ == '__main__':
    main()
