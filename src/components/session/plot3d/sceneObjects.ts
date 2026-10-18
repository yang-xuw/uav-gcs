import { BoxGeometry, CanvasTexture, Color, ConeGeometry, CylinderGeometry, DoubleSide, Group, Mesh, MeshLambertMaterial, PlaneGeometry, ShaderMaterial, Sprite, SpriteMaterial, SRGBColorSpace,
  type BufferGeometry, type Material, type Object3D } from 'three';

export const AIRFRAME_SIDE_METERS = 0.2;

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

/** Local axes: X forward, Y right, Z down. A coloured nose makes yaw readable. */
export function createAirframe(bodyColor: string, noseColor: string): Group {
  const group = new Group();
  const body = new MeshLambertMaterial({ color: bodyColor });
  const nose = new MeshLambertMaterial({ color: noseColor });
  group.add(new Mesh(new BoxGeometry(1.1, 0.55, 0.18), body));
  for (const x of [-0.7, 0.7]) for (const y of [-0.7, 0.7]) {
    const arm = new Mesh(new BoxGeometry(1, 0.09, 0.07), x > 0 ? nose : body);
    arm.rotation.z = Math.atan2(y, x); arm.position.set(x / 2, y / 2, 0); group.add(arm);
    const rotor = new Mesh(new CylinderGeometry(0.3, 0.3, 0.035, 20), x > 0 ? nose : body);
    rotor.rotation.x = Math.PI / 2; rotor.position.set(x, y, -0.07); group.add(rotor);
  }
  const pointer = new Mesh(new ConeGeometry(0.16, 0.45, 3), nose);
  pointer.rotation.z = -Math.PI / 2; pointer.position.set(0.75, 0, -0.15); group.add(pointer);
  const scale = AIRFRAME_SIDE_METERS / 2;
  group.traverse(object => {
    if (object instanceof Mesh) {
      object.geometry.scale(scale, scale, scale);
      object.position.multiplyScalar(scale);
    }
  });
  return group;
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

export function disposeSceneObject(root: Object3D): void {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  root.traverse(object => {
    const drawable = object as Object3D & { geometry?: BufferGeometry; material?: Material | Material[] };
    if (drawable.geometry) geometries.add(drawable.geometry);
    if (drawable.material) (Array.isArray(drawable.material) ? drawable.material : [drawable.material]).forEach(material => materials.add(material));
  });
  geometries.forEach(geometry => geometry.dispose());
  materials.forEach(material => { if (material instanceof SpriteMaterial) material.map?.dispose(); material.dispose(); });
}
