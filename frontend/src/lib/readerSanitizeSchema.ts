import { defaultSchema } from 'rehype-sanitize';

const semanticClass = /^(?:math|math-display|math-inline|footnotes|data-footnote-backref|sr-only|contains-task-list|task-list-item|mineru-algorithm)$/;
const codeClass = /^(?:language-.+|math-display|math-inline)$/;

export const readerSanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: 'user-content-',
  protocols: {
    ...(defaultSchema.protocols || {}),
    href: ['http', 'https', 'mailto'],
    src: ['http', 'https'],
  },
  tagNames: Array.from(
    new Set([
      ...(defaultSchema.tagNames || []),
      'table',
      'thead',
      'tbody',
      'tfoot',
      'tr',
      'th',
      'td',
      'colgroup',
      'col',
      'img',
      'figure',
      'figcaption',
      'div',
      'span',
      'math',
      'semantics',
      'mrow',
      'mi',
      'mn',
      'mo',
      'msup',
      'msub',
      'msubsup',
      'mfrac',
      'msqrt',
      'mroot',
      'mtable',
      'mtr',
      'mtd',
      'annotation',
    ]),
  ),
  attributes: {
    ...(defaultSchema.attributes || {}),
    div: [
      ...((defaultSchema.attributes && defaultSchema.attributes.div) || []),
      ['className', semanticClass],
    ],
    span: [
      ...((defaultSchema.attributes && defaultSchema.attributes.span) || []),
      ['className', semanticClass],
    ],
    section: [
      ...((defaultSchema.attributes && defaultSchema.attributes.section) || []),
      ['className', semanticClass],
    ],
    ol: [
      ...((defaultSchema.attributes && defaultSchema.attributes.ol) || []),
      ['className', semanticClass],
    ],
    li: [
      ...((defaultSchema.attributes && defaultSchema.attributes.li) || []),
      ['className', semanticClass],
    ],
    a: [
      ...((defaultSchema.attributes && defaultSchema.attributes.a) || []),
      ['className', semanticClass],
    ],
    code: [
      ['className', codeClass],
    ],
    img: [
      ...((defaultSchema.attributes && defaultSchema.attributes.img) || []),
      ['src'],
      ['alt'],
      ['title'],
      ['width'],
      ['height'],
      ['loading'],
      ['decoding'],
    ],
    th: [
      ...((defaultSchema.attributes && defaultSchema.attributes.th) || []),
      ['colSpan'],
      ['rowSpan'],
      ['align'],
    ],
    td: [
      ...((defaultSchema.attributes && defaultSchema.attributes.td) || []),
      ['colSpan'],
      ['rowSpan'],
      ['align'],
    ],
    col: [
      ...((defaultSchema.attributes && defaultSchema.attributes.col) || []),
      ['span'],
      ['width'],
    ],
    math: [['xmlns']],
    annotation: [['encoding']],
  },
};
