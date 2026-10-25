import { CanvasTexture, Color, DoubleSide, Mesh, PlaneGeometry, ShaderMaterial, Sprite, SpriteMaterial, SRGBColorSpace } from 'three';

export { disposeSceneObject } from '../scene/disposeSceneObject';

export function createMeterGrid(size: number, color: string): Mesh<PlaneGeometry, ShaderMaterial> {
  // A procedural grid keeps 1 m cells without allocating a line for every metre of a large trajectory.
  const grid = new Mesh(new PlaneGeometry(size, size), new ShaderMaterial({
    uniforms: { color: { value: new Color(color) } },
    side: DoubleSide, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    vertexShader: `
      varying vec2 meters;
      void main() {
        meters = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 color;
      varying vec2 meters;
      void main() {
        vec2 footprint = max(fwidth(meters), vec2(0.000001));
        vec2 distanceToLine = abs(fract(meters + 0.5) - 0.5);
        vec2 lines = 1.0 - smoothstep(vec2(0.0), footprint, distanceToLine);
        lines *= 1.0 - smoothstep(vec2(0.5), vec2(1.5), footprint);
        gl_FragColor = vec4(color, max(lines.x, lines.y));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  }));
  grid.renderOrder = -1;
  return grid;
}

export function axisLabel(label: string, color: string, size: number): Sprite {
  const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 40;
  const context = canvas.getContext('2d')!;
  context.font = '26px system-ui'; context.fillStyle = color; context.textAlign = 'center'; context.textBaseline = 'middle';
  context.fillText(label, 80, 20);
  const texture = new CanvasTexture(canvas); texture.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(new SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.scale.set(size, size / 4, 1);
  return sprite;
}
