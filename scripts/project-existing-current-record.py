"""Project the accepted current record; never collect or approve evidence.

Existing protected publishers invoke this entrypoint without arguments.
An optional public-directory argument is supported for isolated fixture tests.
"""
from pathlib import Path
import runpy

if __name__ == '__main__':
    runpy.run_path(str(Path(__file__).with_name('project-current-checkout-copy.py')), run_name='__main__')
    # Checkout projection can replace the owner status module and reset sitemap
    # lastmod to an observation date. Reapply their independent committed sources.
    import sys
    public = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / 'public'
    sys.argv = [str(Path(__file__).with_name('owner_confirmation_projection.py')), str(public)]
    runpy.run_path(sys.argv[0], run_name='__main__')
