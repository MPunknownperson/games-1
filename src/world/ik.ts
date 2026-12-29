import { Bone, Quaternion, Vector3 } from 'three';

const EPSILON = 1e-8;
const identity = new Quaternion();
const rotation = new Quaternion(), parentRotation = new Quaternion(), localRotation = new Quaternion();

/** Convert a world-space correction to local space without changing rest offsets or bone lengths. */
export function rotateBoneWorld(bone: Bone, correction: Quaternion, weight = 1, maxAngle = Math.PI) {
  rotation.copy(correction).normalize();
  const angle = identity.angleTo(rotation);
  rotation.slerp(identity, 1 - Math.min(1, maxAngle / Math.max(angle, EPSILON)) * Math.max(0, Math.min(1, weight)));
  if (bone.parent) bone.parent.getWorldQuaternion(parentRotation); else parentRotation.identity();
  localRotation.copy(parentRotation).invert().multiply(rotation).multiply(parentRotation);
  bone.quaternion.premultiply(localRotation).normalize();
  bone.updateWorldMatrix(false, true);
}

export interface JointLimit { maxSwing: number; rest?: Quaternion }

class BoneChain {
  protected positions: Vector3[];
  protected originals: Quaternion[];
  protected lengths: number[];
  protected root = new Vector3();
  protected from = new Vector3();
  protected to = new Vector3();
  protected delta = new Quaternion();

  constructor(readonly bones: Bone[], readonly limits: JointLimit[] = []) {
    if (bones.length < 2) throw new Error('An IK chain requires at least two bones.');
    this.positions = bones.map(() => new Vector3());
    this.originals = bones.map(() => new Quaternion());
    this.lengths = bones.slice(1).map(() => 0);
  }

  protected capture() {
    this.bones[0].updateWorldMatrix(true, true);
    for (let i = 0; i < this.bones.length; i++) {
      this.bones[i].getWorldPosition(this.positions[i]);
      this.originals[i].copy(this.bones[i].quaternion);
      if (i) this.lengths[i - 1] = this.positions[i].distanceTo(this.positions[i - 1]);
    }
    this.root.copy(this.positions[0]);
  }

  protected constrain(index: number) {
    const limit = this.limits[index], bone = this.bones[index];
    if (!limit) return;
    const rest = limit.rest ?? identity;
    const angle = rest.angleTo(bone.quaternion);
    if (angle > limit.maxSwing) bone.quaternion.slerp(rest, 1 - limit.maxSwing / angle);
    bone.quaternion.normalize();
    bone.updateWorldMatrix(false, true);
  }

  protected blend(weight: number) {
    if (weight < 1) for (let i = 0; i < this.bones.length - 1; i++) {
      this.bones[i].quaternion.slerp(this.originals[i], 1 - Math.max(0, weight));
    }
    this.bones[0].updateWorldMatrix(false, true);
  }
}

/** FABRIK position passes followed by axis-independent quaternion reconstruction. */
export class FabrikChain extends BoneChain {
  private axis = new Vector3();
  private projected = new Vector3();
  private poleDirection = new Vector3();
  private cross = new Vector3();

  solve(target: Vector3, weight = 1, pole?: Vector3, iterations = 10) {
    if (![target.x, target.y, target.z].every(Number.isFinite) || weight <= 0) return Infinity;
    this.capture();
    const points = this.positions, last = points.length - 1;
    const length = this.lengths.reduce((sum, value) => sum + value, 0);
    if (length < EPSILON) return points[last].distanceTo(target);
    if (this.root.distanceTo(target) >= length - 1e-5) {
      this.to.subVectors(target, this.root).normalize();
      for (let i = 1; i <= last; i++) points[i].copy(points[i - 1]).addScaledVector(this.to, this.lengths[i - 1]);
    } else {
      // A pole breaks the straight-limb singularity and keeps elbows/knees on their anatomical side.
      if (pole && last === 2) points[1].lerp(pole, 0.08);
      for (let pass = 0; pass < iterations; pass++) {
        points[last].copy(target);
        for (let i = last - 1; i >= 0; i--) {
          this.to.subVectors(points[i], points[i + 1]).normalize();
          points[i].copy(points[i + 1]).addScaledVector(this.to, this.lengths[i]);
        }
        points[0].copy(this.root);
        for (let i = 1; i <= last; i++) {
          this.to.subVectors(points[i], points[i - 1]).normalize();
          points[i].copy(points[i - 1]).addScaledVector(this.to, this.lengths[i - 1]);
        }
        if (points[last].distanceToSquared(target) < 1e-8) break;
      }
      if (pole && last === 2) {
        this.axis.subVectors(points[2], points[0]).normalize();
        this.from.subVectors(points[1], points[0]);
        this.projected.copy(this.from).addScaledVector(this.axis, -this.from.dot(this.axis));
        this.poleDirection.subVectors(pole, points[0]);
        this.poleDirection.addScaledVector(this.axis, -this.poleDirection.dot(this.axis));
        if (this.projected.lengthSq() > EPSILON && this.poleDirection.lengthSq() > EPSILON) {
          this.projected.normalize(); this.poleDirection.normalize();
          const angle = Math.atan2(this.cross.crossVectors(this.projected, this.poleDirection).dot(this.axis), this.projected.dot(this.poleDirection));
          points[1].copy(this.from.applyAxisAngle(this.axis, angle)).add(points[0]);
        }
      }
    }
    for (let i = 0; i < last; i++) {
      const bone = this.bones[i];
      bone.getWorldPosition(this.from);
      this.bones[i + 1].getWorldPosition(this.to).sub(this.from).normalize();
      this.from.subVectors(points[i + 1], points[i]).normalize();
      if (this.from.lengthSq() < EPSILON || this.to.lengthSq() < EPSILON) continue;
      this.delta.setFromUnitVectors(this.to, this.from);
      rotateBoneWorld(bone, this.delta);
      this.constrain(i);
    }
    this.blend(weight);
    return this.bones[last].getWorldPosition(this.from).distanceTo(target);
  }
}

/** Bounded CCD refinement is useful after FABRIK and joint-limit projection. */
export class CCDChain extends BoneChain {
  private pivot = new Vector3();

  solve(target: Vector3, weight = 1, iterations = 6) {
    if (![target.x, target.y, target.z].every(Number.isFinite) || weight <= 0) return Infinity;
    this.capture();
    const end = this.bones[this.bones.length - 1];
    for (let pass = 0; pass < iterations; pass++) {
      if (end.getWorldPosition(this.from).distanceToSquared(target) < 1e-8) break;
      for (let i = this.bones.length - 2; i >= 0; i--) {
        const bone = this.bones[i];
        bone.getWorldPosition(this.pivot);
        end.getWorldPosition(this.from).sub(this.pivot);
        this.to.subVectors(target, this.pivot);
        if (this.from.lengthSq() < EPSILON || this.to.lengthSq() < EPSILON) continue;
        this.delta.setFromUnitVectors(this.from.normalize(), this.to.normalize());
        rotateBoneWorld(bone, this.delta, 1, 0.4);
        this.constrain(i);
      }
    }
    this.blend(weight);
    return end.getWorldPosition(this.from).distanceTo(target);
  }
}

/** Analytic leg solve with fixed lengths and a stable knee plane. */
export class TwoBoneIK extends BoneChain {
  private axis = new Vector3();
  private bend = new Vector3();
  private knee = new Vector3();
  private end = new Vector3();
  solve(target: Vector3, weight = 1, pole?: Vector3) {
    if (this.bones.length !== 3 || weight <= 0 || ![target.x, target.y, target.z].every(Number.isFinite)) return Infinity;
    this.capture();
    const [upper, lower] = this.lengths;
    this.axis.subVectors(target, this.root);
    const raw = this.axis.length();
    if (raw < 1e-6 || upper < 1e-6 || lower < 1e-6) return raw;
    this.axis.multiplyScalar(1 / raw);
    const distance = Math.max(Math.abs(upper - lower) + 0.005, Math.min((upper + lower) * 0.995, raw));
    const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
    const across = Math.sqrt(Math.max(0, upper * upper - along * along));
    this.bend.copy(pole ?? this.positions[1]).sub(this.root);
    this.bend.addScaledVector(this.axis, -this.bend.dot(this.axis));
    if (this.bend.lengthSq() < 1e-8) this.bend.set(0, 0, 1).addScaledVector(this.axis, -this.axis.z);
    if (this.bend.lengthSq() < 1e-8) this.bend.set(1, 0, 0);
    this.bend.normalize();
    this.knee.copy(this.root).addScaledVector(this.axis, along).addScaledVector(this.bend, across);
    this.end.copy(this.root).addScaledVector(this.axis, distance);
    for (let i = 0; i < 2; i++) {
      const bone = this.bones[i]; bone.getWorldPosition(this.from);
      this.bones[i + 1].getWorldPosition(this.to).sub(this.from).normalize();
      this.from.subVectors(i === 0 ? this.knee : this.end, i === 0 ? this.root : this.knee).normalize();
      this.delta.setFromUnitVectors(this.to, this.from); rotateBoneWorld(bone, this.delta);
    }
    this.blend(weight);
    return this.bones[2].getWorldPosition(this.from).distanceTo(target);
  }
}