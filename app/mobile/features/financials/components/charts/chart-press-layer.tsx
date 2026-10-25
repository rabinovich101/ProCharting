import { Pressable, type GestureResponderEvent } from 'react-native';

/**
 * The tap's point in the layer. A native press carries `locationX/Y` in the touched view; on the
 * web react-native-web hands `onPress` the DOM click, whose `offsetX/Y` are in the layer (it has
 * no children to be the click's target).
 */
const readPressPoint = (event: GestureResponderEvent): { x: number; y: number } | null => {
  const { locationX, locationY } = event.nativeEvent;
  if (Number.isFinite(locationX) && Number.isFinite(locationY)) return { x: locationX, y: locationY };
  const click = event.nativeEvent as unknown as { offsetX?: unknown; offsetY?: unknown };
  return typeof click.offsetX === 'number' && typeof click.offsetY === 'number'
    ? { x: click.offsetX, y: click.offsetY }
    : null;
};

/**
 * A transparent tap target over a chart's plot (DESIGN.md Selection and tooltips): `onPress`
 * gets the tap's x and y in px from the layer's top-left. Taps only, no drag, so the page keeps
 * its scroll; hidden from assistive technology, since the chart's accessible name carries every
 * figure.
 */
export function ChartPressLayer({
  left,
  top,
  width,
  height,
  onPress,
}: {
  left: number;
  top: number;
  width: number;
  height: number;
  onPress: (x: number, y: number) => void;
}): React.JSX.Element {
  return (
    <Pressable
      testID="chart-press-layer"
      accessible={false}
      importantForAccessibility="no"
      onPress={(event) => {
        const point = readPressPoint(event);
        if (point !== null) onPress(point.x, point.y);
      }}
      style={{ position: 'absolute', left, top, width, height }}
    />
  );
}
