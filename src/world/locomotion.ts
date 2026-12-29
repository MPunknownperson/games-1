export interface MotionSample {
  x: number; y: number; z: number; facing: number; spaceId?: string;
}

export const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

export function strideLength(speed: number) {
  const running = Math.max(0, Math.min(1, (speed - 2.5) / 3));
  return (1.28 + running * 0.45) * Math.max(0.22, Math.min(1, speed / 2));
}

/** Measure resolved displacement, not navigation/input velocity, on the simulation clock. */
export class LocomotionTracker {
  phase = 0;
  speed = 0;
  heading = 0;
  delta = 0;
  reset = true;
  private last?: MotionSample;
  private time = 0;

  update(actor: MotionSample, time: number, scale = 1) {
    const elapsed = time - this.time;
    const distance = this.last ? Math.hypot(actor.x - this.last.x, actor.z - this.last.z) : 0;
    this.reset = !this.last || actor.spaceId !== this.last.spaceId || elapsed < 0 || elapsed > 0.75
      || distance > Math.max(0.8, elapsed * 15)
      || (!!this.last && Math.abs(actor.y - this.last.y) > 2.5);
    this.delta = this.reset ? 0 : Math.max(0, elapsed);
    if (this.reset) {
      this.phase = 0;
      this.speed = 0;
      this.heading = actor.facing;
    } else if (elapsed > 1e-6) {
      const measured = distance / elapsed;
      this.speed += (measured - this.speed) * (1 - Math.exp(-elapsed * 18));
      if (measured < 0.02 && this.speed < 0.08) this.speed = 0;
      if (distance > 1e-5) {
        this.heading = Math.atan2(actor.x - this.last!.x, actor.z - this.last!.z);
        const height = Math.max(0.2, scale);
        this.phase = (this.phase + distance * Math.PI * 2 / (strideLength(measured / height) * height)) % (Math.PI * 2);
      }
    }
    this.last = { x: actor.x, y: actor.y, z: actor.z, facing: actor.facing, spaceId: actor.spaceId };
    this.time = time;
    return this;
  }
}