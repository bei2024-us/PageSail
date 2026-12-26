export function shouldDeferReaderBlock(index: number, isActiveOrWormhole: boolean): boolean {
  return index >= 8 && !isActiveOrWormhole;
}
