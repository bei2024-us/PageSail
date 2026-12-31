export type InsightAnchorRect = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right' | 'width' | 'height'>;
export type InsightViewport = { width: number; height: number };
export type InsightCardSize = { width: number; height: number };
export type InsightPopoverPosition = {
  top: number;
  left: number;
  maxHeight: number;
  placement: 'bottom' | 'top' | 'center';
  visible: boolean;
};

export type ComputeInsightPositionOptions = {
  gap?: number;
  edgePadding?: number;
  topSafeArea?: number;
  bottomSafeArea?: number;
  minSideSpace?: number;
};

export function computeInsightPopoverPosition(
  anchor: InsightAnchorRect,
  viewport: InsightViewport,
  card: InsightCardSize,
  options: ComputeInsightPositionOptions = {},
): InsightPopoverPosition {
  const {
    gap = 10,
    edgePadding = 16,
    topSafeArea = 64,
    bottomSafeArea = 16,
    minSideSpace = 160,
  } = options;

  const usableHeight = Math.max(120, Math.floor(viewport.height - topSafeArea - bottomSafeArea));

  if (
    (anchor.width === 0 && anchor.height === 0) ||
    anchor.bottom < topSafeArea - 8 ||
    anchor.top > viewport.height - 24
  ) {
    return {
      top: topSafeArea,
      left: edgePadding,
      maxHeight: usableHeight,
      placement: 'bottom',
      visible: false,
    };
  }

  const effectiveWidth = Math.min(card.width, Math.max(0, viewport.width - edgePadding * 2));
  const maxLeft = Math.max(edgePadding, viewport.width - effectiveWidth - edgePadding);
  const left = Math.min(Math.max(anchor.left, edgePadding), maxLeft);

  const spaceBelow = Math.max(0, viewport.height - bottomSafeArea - (anchor.bottom + gap));
  const spaceAbove = Math.max(0, anchor.top - gap - topSafeArea);
  const bestSideSpace = Math.max(spaceBelow, spaceAbove);

  if (bestSideSpace < minSideSpace) {
    const centeredHeight = Math.min(card.height, usableHeight);
    return {
      top: Math.round(topSafeArea + Math.max(0, (usableHeight - centeredHeight) / 2)),
      left: Math.round(Math.max(edgePadding, (viewport.width - effectiveWidth) / 2)),
      maxHeight: usableHeight,
      placement: 'center',
      visible: true,
    };
  }

  const placement: 'bottom' | 'top' =
    spaceBelow >= card.height || spaceBelow >= spaceAbove ? 'bottom' : 'top';
  const sideSpace = Math.floor(placement === 'bottom' ? spaceBelow : spaceAbove);
  const renderedHeight = Math.min(card.height, sideSpace);
  const top =
    placement === 'bottom'
      ? Math.max(topSafeArea, anchor.bottom + gap)
      : Math.max(topSafeArea, anchor.top - gap - renderedHeight);

  return {
    top: Math.round(top),
    left: Math.round(left),
    maxHeight: sideSpace,
    placement,
    visible: true,
  };
}
