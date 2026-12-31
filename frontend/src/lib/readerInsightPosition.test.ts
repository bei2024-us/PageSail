import assert from 'node:assert/strict';
import test from 'node:test';
import { formatInsightExcerpt } from './documentTitle';
import { computeInsightPopoverPosition } from './readerInsightPosition';

const viewport = { width: 1440, height: 900 };
const card = { width: 380, height: 240 };

test('computeInsightPopoverPosition places popover below the trigger by default', () => {
  const pos = computeInsightPopoverPosition(
    { top: 200, bottom: 224, left: 320, right: 440, width: 120, height: 24 },
    viewport,
    card,
  );
  assert.equal(pos.top, 234);
  assert.equal(pos.left, 320);
  assert.equal(pos.placement, 'bottom');
  assert.equal(pos.visible, true);
  assert.ok(pos.maxHeight >= 240);
});

test('computeInsightPopoverPosition flips above the trigger when bottom space is insufficient', () => {
  const pos = computeInsightPopoverPosition(
    { top: 760, bottom: 784, left: 320, right: 440, width: 120, height: 24 },
    viewport,
    card,
  );
  assert.equal(pos.top, 510);
  assert.equal(pos.left, 320);
  assert.equal(pos.placement, 'top');
  assert.equal(pos.visible, true);
  assert.ok(pos.maxHeight >= 240);
});

test('computeInsightPopoverPosition never overlaps trigger on short viewports and falls back to center when cramped', () => {
  // 900x600 viewport, anchor centered vertically (288..312): both sides have >160px, so constrain maxHeight to stay clear of anchor
  const constrained = computeInsightPopoverPosition(
    { top: 288, bottom: 312, left: 320, right: 440, width: 120, height: 24 },
    { width: 900, height: 600 },
    { width: 380, height: 408 },
  );
  assert.equal(constrained.visible, true);
  assert.ok(constrained.placement === 'bottom' || constrained.placement === 'top');
  if (constrained.placement === 'bottom') {
    assert.ok(constrained.top >= 312 + 10);
    assert.ok(constrained.top + constrained.maxHeight <= 600 - 16);
  } else {
    assert.ok(constrained.top + constrained.maxHeight <= 288 - 10);
  }

  // Extremely short viewport (320px tall): neither side reaches minSideSpace=160 -> fallback to center
  const centered = computeInsightPopoverPosition(
    { top: 150, bottom: 174, left: 100, right: 200, width: 100, height: 24 },
    { width: 800, height: 320 },
    { width: 380, height: 240 },
  );
  assert.equal(centered.placement, 'center');
  assert.equal(centered.visible, true);
});

test('computeInsightPopoverPosition clamps horizontally inside viewport safe edges', () => {
  const leftPos = computeInsightPopoverPosition(
    { top: 200, bottom: 224, left: -12, right: 80, width: 92, height: 24 },
    viewport,
    card,
  );
  assert.equal(leftPos.left, 16);

  const rightPos = computeInsightPopoverPosition(
    { top: 200, bottom: 224, left: 1320, right: 1410, width: 90, height: 24 },
    viewport,
    card,
  );
  assert.equal(rightPos.left, 1440 - 380 - 16);
});

test('computeInsightPopoverPosition marks popover hidden when trigger scrolls out of readable viewport', () => {
  assert.equal(
    computeInsightPopoverPosition(
      { top: 10, bottom: 34, left: 320, right: 440, width: 120, height: 24 },
      viewport,
      card,
    ).visible,
    false,
  );
  assert.equal(
    computeInsightPopoverPosition(
      { top: 890, bottom: 914, left: 320, right: 440, width: 120, height: 24 },
      viewport,
      card,
    ).visible,
    false,
  );
  assert.equal(
    computeInsightPopoverPosition(
      { top: 200, bottom: 200, left: 320, right: 320, width: 0, height: 0 },
      viewport,
      card,
    ).visible,
    false,
  );
});

test('formatInsightExcerpt preserves math superscripts, comparisons, and strips ATX headings and wrapper tags', () => {
  assert.equal(
    formatInsightExcerpt('  ## Method Overview ##\n<span>Key insight</span> &amp; [Skill Library](https://example.com)', 420),
    'Method Overview Key insight & Skill Library',
  );
  assert.equal(formatInsightExcerpt('x<sup>2</sup> + y', 420), 'x<sup>2</sup> + y');
  assert.equal(formatInsightExcerpt('a<b and c>d', 420), 'a<b and c>d');
  assert.equal(formatInsightExcerpt('A<sup>1<sup>2</sup>3</sup> B', 420), 'A<sup>1<sup>2</sup>3</sup> B');
  assert.equal(formatInsightExcerpt('A<sup>1 B<sup>2</sup> C', 420), 'A<sup>1 B<sup>2</sup> C');
});

test('formatInsightExcerpt preserves formulas crossing truncation boundary and avoids splitting emoji surrogates', () => {
  const formula = 'Energy is $x^2 + y^2 = z^2$ and additional explanatory prose continues afterward.';
  const truncatedFormula = formatInsightExcerpt(formula, 18);
  assert.ok(truncatedFormula.includes('$x^2 + y^2 = z^2$'));

  const emoji = formatInsightExcerpt('foo😀bar', 4);
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emoji), false);
  assert.ok(emoji.startsWith('foo😀'));
});
