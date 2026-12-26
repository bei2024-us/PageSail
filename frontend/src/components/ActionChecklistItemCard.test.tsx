import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActionChecklistItemCard } from './ActionChecklistItemCard';

test('action checklist card renders math in task, due note, and quote', () => {
  const html = renderToStaticMarkup(
    <ActionChecklistItemCard
      task="$W = W_0 + \\frac{\\alpha}{r}BA$"
      due_date="Friday"
      due_date_note="Attention(Q, K, V) = softmax(QK^T / sqrt(d_k)) V"
      format_requirement="PDF"
      submission_method="email"
      quote="$W = W_0 + \\frac{\\alpha}{r}BA$"
      source_page={2}
      statusMeta={{ label: '明确', className: 'status' }}
    />,
  );
  assert.ok((html.match(/class="katex"/g) || []).length >= 3);
  assert.match(html, /W_0/);
  assert.match(html, /Attention/);
});
