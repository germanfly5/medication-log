# Contributing to Medication Log

1. Fork the repository, clone your fork and create a branch for your change.
2. Keep the change focused. Use fictional data for tests and screenshots. Update both language versions if you change the UI or README.
3. Build and test, then open a pull request against `main`. Describe what changed and how you tested it.

## Build and test

You need Python 3.9+ and Node.js 20+ (with npm).

```sh
npm ci --ignore-scripts
python3 scripts/build.py --source
node --test tests/model.test.mjs
```

The installer and source ZIPs are in `dist/`. For browser tests, use a Python virtual environment, then run:

```sh
python3 -m pip install playwright
python3 -m playwright install chromium
python3 -m unittest discover -s tests -p 'test_plugin.py'
```

On Linux the PDF tests also need `pdftotext` (Ubuntu: `poppler-utils`). If you test the installer in Super Productivity, use a separate profile with sync disabled.

Report ordinary bugs through [Issues](https://github.com/germanfly5/medication-log/issues); follow the [security policy](SECURITY.md) for vulnerabilities.
