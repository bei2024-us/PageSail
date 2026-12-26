import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';

test('split mode toggle stays hidden below lg after tailwind merge', () => {
  const source = readFileSync(new URL('./DualPaneReaderShell.tsx', import.meta.url), 'utf8');
  assert.match(
    source,
    /className=\{cn\(buttonClass\(layoutMode === 'split'\), 'hidden lg:inline-flex'\)\}/,
  );
  assert.doesNotMatch(
    source,
    /className=\{cn\('hidden lg:inline-flex', buttonClass\(layoutMode === 'split'\)\)\}/,
  );
});

// Node SSR has no stylesheet loader for LocalPdfViewer's side-effect import.
const cssHook = registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/pdfjs-dist/web/pdf_viewer.css')) {
      return { format: 'module', shortCircuit: true, source: '' };
    }
    return nextLoad(url, context);
  },
});
const { DualPane, DualPaneModeToggle, DualPaneReaderShell } = await import('./DualPaneReaderShell').finally(
  () => cssHook.deregister(),
);

for (const layoutMode of ['markdown', 'split', 'original_pdf'] as const) {
  const props = {
    docId: 'sample', fileName: 'sample.pdf', targetPage: 7,
    layoutMode, isDarkMode: false, onLayoutModeChange: () => {},
  };
  const viewport = (
    <DualPane.Viewport>
      <DualPane.Content><p>Reader content</p></DualPane.Content>
      <DualPane.PdfPane />
    </DualPane.Viewport>
  );

  test(`compound reader renders the selected panes in ${layoutMode}`, () => {
    const html = renderToStaticMarkup(
      <DualPane.Root {...props}><DualPane.ModeToggle />{viewport}</DualPane.Root>,
    );
    const toggle = renderToStaticMarkup(<DualPaneModeToggle {...props} />);
    assert.ok(html.startsWith(toggle));
    assert.match(toggle, /aria-pressed="true"/);
    assert.match(html, /class="dual-pane-container"/);
    assert.equal(html.includes('Reader content'), layoutMode !== 'original_pdf');
    assert.equal(html.includes('<aside'), layoutMode !== 'markdown');
    assert.equal(html.includes('dual-pane-grid'), layoutMode === 'split');
    if (layoutMode !== 'markdown') assert.match(html, /原页 PDF · sample.pdf（定位第 7 页）/);
    if (layoutMode === 'split') {
      assert.match(html, /class="dual-pane-grid gap-4 px-3"><div class="min-w-0"><p>Reader content<\/p><\/div><aside/);
    }
  });

  test(`legacy shell matches compound viewport in ${layoutMode}`, () => {
    assert.equal(
      renderToStaticMarkup(<DualPaneReaderShell {...props}><p>Reader content</p></DualPaneReaderShell>),
      renderToStaticMarkup(<DualPane.Root {...props}>{viewport}</DualPane.Root>),
    );
  });
}

test('compound toggle requires a root', () => {
  assert.throws(() => renderToStaticMarkup(<DualPane.ModeToggle />), /useDualPane must be used inside DualPane\.Root/);
});
