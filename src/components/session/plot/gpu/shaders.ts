/**
 * The stroke's coverage is clamp(halfWidth + 0.5 - distance, 0, 1), so pixels whose centre
 * lies within halfWidth - 0.5 of the segment are fully covered. The core band stays this
 * far inside the stroke edge (0.5 plus a margin for interpolation and rasterizer snapping),
 * so every pixel it rasterizes is one the stroke covers fully.
 */
export const CORE_INSET = 0.55;

// Two triangles form an antialiased segment with round caps. Hardware lineWidth
// is not used: many WebGL drivers only support one-pixel native lines. The core
// variant draws the fully covered band only, without caps.
function lineVertexShader(core: boolean): string {
  return `#version 300 es
precision highp float;
layout(location = 0) in vec4 aStart;
layout(location = 1) in vec4 aEnd;
uniform vec4 uMin;
uniform vec2 uScale;
uniform vec2 uSize;
uniform float uHalfWidth;
out vec2 vPosition;
flat out float vLength;

vec2 position(vec4 point) {
  return vec2((point.x - uMin.x) + (point.y - uMin.y),
              (point.z - uMin.z) + (point.w - uMin.w)) * uScale;
}

void main() {
  vec2 start = position(aStart);
  vec2 end = position(aEnd);
  vec2 delta = end - start;
  float magnitude = max(abs(delta.x), abs(delta.y));
  vec2 direction = magnitude > 0.0 ? normalize(delta / magnitude) : vec2(1.0, 0.0);
  float len = dot(delta, direction);
  float radius = ${core ? `uHalfWidth - ${CORE_INSET.toFixed(2)}` : 'uHalfWidth + 1.0'};
  int id = gl_VertexID;
  bool right = id == 1 || id == 4 || id == 5;
  float side = id == 0 || id == 1 || id == 4 ? -1.0 : 1.0;
  float along = ${core ? 'right ? len : 0.0' : 'right ? len + radius : -radius'};
  vPosition = vec2(along, side * radius);
  vLength = len;
  vec2 pixel = start + direction * along + vec2(-direction.y, direction.x) * side * radius;
  gl_Position = len > 0.0 ? vec4(pixel / uSize * 2.0 - 1.0, 0.0, 1.0) : vec4(2.0, 2.0, 0.0, 1.0);
}
`;
}

export const LINE_VERTEX_SHADER = lineVertexShader(false);
export const LINE_CORE_VERTEX_SHADER = lineVertexShader(true);

export const LINE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 vPosition;
flat in float vLength;
uniform vec4 uColor;
uniform float uHalfWidth;
out vec4 color;
void main() {
  float cap = max(max(-vPosition.x, vPosition.x - vLength), 0.0);
  float distanceToLine = length(vec2(cap, vPosition.y));
  float coverage = clamp(uHalfWidth + 0.5 - distanceToLine, 0.0, 1.0);
  float alpha = coverage * uColor.a;
  color = vec4(uColor.rgb * alpha, alpha);
}
`;

// No discard and no depth output, so the GPU can reject hidden fragments before shading.
export const LINE_CORE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform vec4 uColor;
out vec4 color;
void main() {
  color = vec4(uColor.rgb * uColor.a, uColor.a);
}
`;
