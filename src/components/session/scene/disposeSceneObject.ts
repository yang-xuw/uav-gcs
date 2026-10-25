import { BufferGeometry, SpriteMaterial, type Material, type Object3D } from 'three';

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
