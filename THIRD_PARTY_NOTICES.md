# Third-party notices

## `tests/fixtures/ink-parse-verbatim.mjs`

This file contains verbatim code from the terminal input tokenizer, ANSI/CSI constants, key parser and
key-event parser of `@deepseek-harness-tui/dsh-tui` version `0.22.2` (`src/ink/termio/ansi.ts`,
`src/ink/termio/csi.ts`, `src/ink/termio/tokenize.ts`, `src/ink/parse-keypress.ts`, and the `parseKey`
helper in `src/ink/events/input-event.ts`), extracted from the published bundle solely to run deterministic
regression tests without network access or host-specific paths.

- Project: https://github.com/ccch1mneyyy/dsh-TUI
- License: MIT

Original license text:

```text
MIT License

Copyright (c) 2026, chimney (ccch1mneyyy)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
