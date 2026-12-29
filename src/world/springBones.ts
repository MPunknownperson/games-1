import { Bone, Euler, Quaternion, Vector3 } from 'three';

export interface SpringSettings { stiffness?: number; damping?: number; maxAngle?: number; backstop?: boolean }

/** Bounded local-angle Hooke springs avoid world-tip reprojection twisting the skinned hierarchy. */
export class SpringBone {
  readonly rest: Quaternion;
  readonly tip = new Vector3();
  private pivot = new Vector3();
  private lastPivot = new Vector3();
  private velocity = new Vector3();
  private lastVelocity = new Vector3();
  private acceleration = new Vector3();
  private angles = new Vector3();
  private angularVelocity = new Vector3();
  private parent = new Quaternion();
  private previousParent = new Quaternion();
  private inverse = new Quaternion();
  private delta = new Quaternion();
  private offset = new Quaternion();
  private euler = new Euler();
  private restPitch: number;
  private initialized = false;
  private remainder = 0;
  constructor(readonly bone: Bone, readonly tail: Vector3, readonly settings: SpringSettings = {}) {
    this.rest = bone.quaternion.clone(); this.restPitch = this.euler.setFromQuaternion(this.rest).x;
  }
  restorePose() { this.bone.quaternion.copy(this.rest); }
  reset() { this.initialized = false; this.remainder = 0; this.angles.set(0, 0, 0); this.angularVelocity.set(0, 0, 0); }
  update(dt: number, reset = false) {
    this.bone.updateWorldMatrix(true, false); this.bone.getWorldPosition(this.pivot);
    if (this.bone.parent) this.bone.parent.getWorldQuaternion(this.parent); else this.parent.identity();
    if (reset || !this.initialized || dt > 0.3 || this.pivot.distanceToSquared(this.lastPivot) > 1) {
      this.reset(); this.initialized = true; this.lastPivot.copy(this.pivot); this.lastVelocity.set(0, 0, 0);
      this.previousParent.copy(this.parent); this.tip.copy(this.tail).applyMatrix4(this.bone.matrixWorld); return;
    }
    if (dt <= 0) return;
    this.inverse.copy(this.parent).invert();
    this.velocity.subVectors(this.pivot, this.lastPivot).multiplyScalar(1 / dt);
    this.acceleration.subVectors(this.velocity, this.lastVelocity).multiplyScalar(1 / dt).clampLength(0, 30).applyQuaternion(this.inverse);
    this.lastVelocity.copy(this.velocity); this.velocity.applyQuaternion(this.inverse);
    this.delta.copy(this.previousParent).invert().multiply(this.parent); this.euler.setFromQuaternion(this.delta);
    const limit = this.settings.maxAngle ?? 0.6;
    const clamp = (n: number) => Math.max(-limit, Math.min(limit, n));
    let x = clamp(this.acceleration.z * 0.014 + this.velocity.z * 0.035 - this.euler.x / dt * 0.018);
    const y = clamp(-this.euler.y / dt * 0.012) * 0.3;
    const z = clamp(-this.acceleration.x * 0.014 - this.velocity.x * 0.025 - this.euler.z / dt * 0.018);
    if (this.settings.backstop) x = Math.max(-this.restPitch, x);
    const step = 1 / 120, stiffness = this.settings.stiffness ?? 90;
    const damping = Math.max(this.settings.damping ?? 10, 1.4 * Math.sqrt(stiffness));
    this.remainder += Math.min(dt, 0.25);
    for (let i = 0; this.remainder + 1e-9 >= step && i < 30; i++, this.remainder -= step) {
      this.angularVelocity.x += ((x - this.angles.x) * stiffness - damping * this.angularVelocity.x) * step;
      this.angularVelocity.y += ((y - this.angles.y) * stiffness - damping * this.angularVelocity.y) * step;
      this.angularVelocity.z += ((z - this.angles.z) * stiffness - damping * this.angularVelocity.z) * step;
      this.angularVelocity.clampLength(0, 5);
      this.angles.addScaledVector(this.angularVelocity, step).clampLength(0, limit);
    }
    this.offset.setFromEuler(this.euler.set(this.angles.x, this.angles.y, this.angles.z));
    this.bone.quaternion.copy(this.rest).multiply(this.offset).normalize(); this.bone.updateWorldMatrix(false, true);
    this.tip.copy(this.tail).applyMatrix4(this.bone.matrixWorld);
    this.lastPivot.copy(this.pivot); this.previousParent.copy(this.parent);
  }
}
