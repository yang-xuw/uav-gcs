import { Mesh, MeshBasicMaterial, Shape, ShapeGeometry } from 'three';

export function rotorRotationArrow(material: MeshBasicMaterial, rotorRadius: number, rotorRimWidth: number): Mesh<ShapeGeometry> {
  const centerRadius = rotorRadius - rotorRimWidth / 2;
  const innerRadius = rotorRadius - rotorRimWidth;
  const start = .48, shoulder = Math.PI * 2 - .32;
  const headHalfWidth = rotorRimWidth * 1.8;
  const x = Math.cos(shoulder), y = Math.sin(shoulder);
  const shape = new Shape();
  shape.moveTo(Math.cos(start) * rotorRadius, Math.sin(start) * rotorRadius);
  shape.absarc(0, 0, rotorRadius, start, shoulder, false);
  // Both shoulders straddle the same centerline; the tip lands on that circle.
  shape.lineTo(x * (centerRadius + headHalfWidth), y * (centerRadius + headHalfWidth));
  shape.lineTo(centerRadius, 0);
  shape.lineTo(x * (centerRadius - headHalfWidth), y * (centerRadius - headHalfWidth));
  shape.lineTo(x * innerRadius, y * innerRadius);
  shape.absarc(0, 0, innerRadius, shoulder, start, true);
  shape.closePath();
  return new Mesh(new ShapeGeometry(shape, 64), material);
}

