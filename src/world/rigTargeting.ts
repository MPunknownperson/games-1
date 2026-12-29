import { Bone, Group, Object3D, Quaternion, Vector3 } from 'three';
import { CCDChain, FabrikChain, rotateBoneWorld } from './ik';
import type { Point3 } from './animationIntent';

export interface WeaponSocket {
  tip: Object3D;
  axis: Vector3;
  length: number;
}
type TargetBones = Record<'spine' | 'chest' | 'neck' | 'head' | 'rUpperArm' | 'rForearm' | 'rHand', Bone>;
const FORWARD = new Vector3(0, 0, 1);
const HAND_AXIS = new Vector3(0, -1, 0);
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

export class RigTargeting {
  lookWeight = 0;
  aimWeight = 0;
  yaw = 0;
  pitch = 0;
  aimError = 0;
  readonly armFabrik: FabrikChain;
  readonly armCCD: CCDChain;
  private rootRotation = new Quaternion();
  private inverseRotation = new Quaternion();
  private rotation = new Quaternion();
  private correction = new Quaternion();
  private point = new Vector3();
  private direction = new Vector3();
  private forward = new Vector3();
  private shoulder = new Vector3();
  private handGoal = new Vector3();
  private pole = new Vector3();
  private scale = new Vector3();
  private aimPoint = new Vector3();
  private aimInitialized = false;
  private arm: Bone[];
  private saved: Quaternion[];

  constructor(private root: Group, private bones: TargetBones, private weapon?: WeaponSocket) {
    this.arm = [bones.rUpperArm, bones.rForearm, bones.rHand];
    const limits = [{ maxSwing: 2.85 }, { maxSwing: 2.65 }];
    this.armFabrik = new FabrikChain(this.arm, limits);
    this.armCCD = new CCDChain(this.arm, limits);
    this.saved = this.arm.map(() => new Quaternion());
  }

  reset() {
    this.lookWeight = this.aimWeight = this.yaw = this.pitch = this.aimError = 0;
    this.aimInitialized = false;
  }

  update(dt: number, gaze?: Point3, aim?: Point3, strength = 0) {
    if (dt <= 0) return;
    this.root.getWorldQuaternion(this.rootRotation);
    this.inverseRotation.copy(this.rootRotation).invert();
    const smoothing = 1 - Math.exp(-dt * 12);
    let yaw = this.yaw, pitch = this.pitch, visible = false;
    if (gaze && [gaze.x, gaze.y, gaze.z].every(Number.isFinite)) {
      this.bones.head.getWorldPosition(this.point);
      this.direction.set(gaze.x, gaze.y, gaze.z).sub(this.point).applyQuaternion(this.inverseRotation);
      const angle = Math.atan2(this.direction.x, this.direction.z);
      visible = this.direction.lengthSq() > 1e-6 && Math.abs(angle) < 2.3;
      yaw = clamp(angle, -1.35, 1.35);
      pitch = clamp(-Math.atan2(this.direction.y, Math.hypot(this.direction.x, this.direction.z)), -0.7, 0.65);
    }
    this.lookWeight += (Number(visible) - this.lookWeight) * smoothing;
    this.yaw += (yaw - this.yaw) * smoothing;
    this.pitch += (pitch - this.pitch) * smoothing;
    if (this.lookWeight > 0.001) {
      this.direction.set(Math.sin(this.yaw) * Math.cos(this.pitch), -Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch))
        .applyQuaternion(this.rootRotation);
      const chain: [Bone, number, number][] = [
        [this.bones.spine, 0.12, 0.22], [this.bones.chest, 0.22, 0.35],
        [this.bones.neck, 0.35, 0.42], [this.bones.head, 1, 0.9],
      ];
      for (const [bone, share, limit] of chain) {
        bone.getWorldQuaternion(this.rotation);
        this.forward.copy(FORWARD).applyQuaternion(this.rotation).normalize();
        this.correction.setFromUnitVectors(this.forward, this.direction);
        rotateBoneWorld(bone, this.correction, share * this.lookWeight, limit);
      }
    }

    let validAim = !!aim && [aim.x, aim.y, aim.z].every(Number.isFinite);
    if (validAim && aim) {
      this.bones.rUpperArm.getWorldPosition(this.shoulder);
      this.direction.set(aim.x, aim.y, aim.z).sub(this.shoulder).applyQuaternion(this.inverseRotation);
      validAim = this.direction.lengthSq() > 0.01 && Math.abs(Math.atan2(this.direction.x, this.direction.z)) < 1.9;
      if (!this.aimInitialized) this.aimPoint.set(aim.x, aim.y, aim.z);
      else this.aimPoint.lerp(this.point.set(aim.x, aim.y, aim.z), 1 - Math.exp(-dt * 24));
      this.aimInitialized = true;
    }
    this.aimWeight += ((validAim ? clamp(strength, 0, 1) : 0) - this.aimWeight) * (1 - Math.exp(-dt * 18));
    if (this.aimWeight < 0.001) { this.aimError = 0; this.aimInitialized = false; return; }
    this.aimArm();
  }

  private aimArm() {
    this.bones.rUpperArm.getWorldPosition(this.shoulder);
    this.root.getWorldScale(this.scale);
    const scale = Math.max(0.2, this.scale.y);
    this.direction.subVectors(this.aimPoint, this.shoulder);
    const distance = this.direction.length();
    this.direction.normalize();
    const reach = clamp(distance - (this.weapon?.length ?? 0.12) * scale, 0.16 * scale, 0.54 * scale);
    this.handGoal.copy(this.shoulder).addScaledVector(this.direction, reach);
    this.pole.set(-0.4, -0.3, -0.15).multiplyScalar(scale).applyQuaternion(this.rootRotation).add(this.shoulder);
    for (let i = 0; i < this.arm.length; i++) this.saved[i].copy(this.arm[i].quaternion);
    this.armFabrik.solve(this.handGoal, 1, this.pole);
    this.armCCD.solve(this.handGoal);
    for (let i = 0; i < this.arm.length; i++) this.arm[i].quaternion.slerp(this.saved[i], 1 - this.aimWeight);
    this.bones.rUpperArm.updateWorldMatrix(false, true);
    this.bones.rHand.getWorldPosition(this.point);
    this.direction.subVectors(this.aimPoint, this.point).normalize();
    this.bones.rHand.getWorldQuaternion(this.rotation);
    this.forward.copy(this.weapon?.axis ?? HAND_AXIS).applyQuaternion(this.rotation).normalize();
    this.correction.setFromUnitVectors(this.forward, this.direction);
    rotateBoneWorld(this.bones.rHand, this.correction, this.aimWeight, 2.6);
    this.bones.rHand.getWorldQuaternion(this.rotation);
    this.forward.copy(this.weapon?.axis ?? HAND_AXIS).applyQuaternion(this.rotation).normalize();
    this.aimError = this.forward.angleTo(this.direction);
  }
}