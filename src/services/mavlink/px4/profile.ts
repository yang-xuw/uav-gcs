export function isPx4Autopilot(autopilot: string | null | undefined): boolean {
  return autopilot === 'MAV_AUTOPILOT_PX4' || autopilot === '12';
}
