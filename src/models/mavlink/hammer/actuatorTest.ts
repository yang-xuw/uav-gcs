export interface ActuatorTestTarget {
  sessionId: string;
  generation: number;
  peerId?: string;
  systemId: number;
  componentId: number;
}

export interface ActuatorTestValues {
  motorValue: number[];
  servoAngle: number[];
  motorMask: number;
  servoMask: number;
}
