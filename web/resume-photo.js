// The image operators paint the unit square in the current PDF user space.
const identity = [1, 0, 0, 1];
const compose = ([a, b, c, d], [e, f, g, h]) => [
  a * e + c * f,
  b * e + d * f,
  a * g + c * h,
  b * g + d * h,
];
function portraitSize([a, b, c, d], minSize, maxArea) {
  const width = Math.hypot(a, b);
  const height = Math.hypot(c, d);
  return (
    Math.min(width, height) >= minSize &&
    width * height < maxArea &&
    Math.max(width, height) <= 2 * Math.min(width, height)
  );
}

export function hasPortrait({ fnArray, argsArray }, ops, { userUnit, view }) {
  const [left, bottom, right, top] = view;
  const minSize = 48 / userUnit;
  // A raster background can cover the page without being a headshot.
  const maxArea = (right - left) * (top - bottom) * 0.7;
  let transform = identity;
  const stack = [];
  for (const [index, operation] of fnArray.entries()) {
    const args = argsArray[index];
    switch (operation) {
      case ops.save:
      case ops.paintFormXObjectBegin:
        stack.push(transform);
        if (operation === ops.paintFormXObjectBegin && args?.[0]) {
          transform = compose(transform, args[0]);
        }
        break;
      case ops.restore:
      case ops.paintFormXObjectEnd:
        transform = stack.pop() ?? identity;
        break;
      case ops.transform:
        transform = compose(transform, args);
        break;
      case ops.paintImageXObject:
      case ops.paintInlineImageXObject:
        if (portraitSize(transform, minSize, maxArea)) return true;
        break;
      case ops.paintImageXObjectRepeat:
        if (
          portraitSize(
            compose(transform, [args[1], 0, 0, args[2]]),
            minSize,
            maxArea,
          )
        )
          return true;
        break;
      case ops.paintInlineImageXObjectGroup:
        if (
          args[1].some(({ transform: image }) =>
            portraitSize(compose(transform, image), minSize, maxArea),
          )
        )
          return true;
        break;
    }
  }
  return false;
}
