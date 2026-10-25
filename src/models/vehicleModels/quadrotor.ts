import type { DefaultVehicleModel } from '../vehicleModel';

export const quadrotor: DefaultVehicleModel = {
  id: 'quadrotor',
  name: 'Quadrotor(default)',
  referenceSizeMeters: .2,
  geometry: {
    servoCount: 0,
    motors: [[1, -1], [-1, 1], [1, 1], [-1, -1]].map(([x, y], index) => ({
      index, position: [x, y, 0], direction: [0, 0, 1], km: index < 2 ? .03 : -.03, joints: [],
    })),
  },
  bodyLines: [
    { color: 'body', points: [[.25, 0, 0], [0, -.18, 0], [-.25, 0, 0], [0, .18, 0], [.25, 0, 0]] },
    { color: 'accent', points: [[.2, -.12, 0], [.55, 0, 0], [.2, .12, 0]] },
  ],
};
