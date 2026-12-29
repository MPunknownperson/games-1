import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { CCDChain, FabrikChain } from '../src/world/ik';
import { LocomotionTracker } from '../src/world/locomotion';
import { resolveAnimationIntent } from '../src/world/animationIntent';
import { animateRig, bindRigAccessory, buildRig, disposeRig, type Rig } from '../src/world/rig';
import { SpringBone } from '../src/world/springBones';
import { initializeOzz } from '../src/world/ozz/runtime';
import { SandboxWorld, type Actor } from '../src/world/simulation';

const style = { coat: '#52604a', trim: '#b8a171', skin: '#c99470', pants: '#38342f', hair: '#30251f' };
const position = (object: THREE.Object3D) => object.getWorldPosition(new THREE.Vector3());
const dispose = (rig: Rig) => { disposeRig(rig); rig.mesh.geometry.dispose(); };

function chain() {
  const root = new THREE.Group();
  root.position.set(3, 0.4, -2); root.rotation.set(0.1, 0.8, 0.1); root.scale.setScalar(1.3);
  const bones = [new THREE.Bone(), new THREE.Bone(), new THREE.Bone()];
  root.add(bones[0]); bones[0].position.y = 1;
  bones[0].add(bones[1]); bones[1].position.y = -0.4;
  bones[1].add(bones[2]); bones[2].position.y = -0.35;
  root.updateMatrixWorld(true);
  return { root, bones, target: root.localToWorld(new THREE.Vector3(-0.25, 0.5, 0.2)), pole: root.localToWorld(new THREE.Vector3(-0.5, 0.6, 0.5)) };
}

test('FABRIK preserves arbitrary bone axes and offsets under a rotated, scaled parent', () => {
  const { root, bones, target, pole } = chain();
  const offsets = bones.map((bone) => bone.position.clone()), start = position(bones[0]);
  const solver = new FabrikChain(bones);
  assert.ok(solver.solve(target, 1, pole, 30) < 0.002);
  assert.ok(position(bones[0]).distanceTo(start) < 1e-8);
  bones.forEach((bone, i) => assert.ok(bone.position.equals(offsets[i]), `bone ${i} stretched`));
  assert.ok(Math.abs(position(bones[1]).distanceTo(position(bones[0])) - 0.4 * root.scale.y) < 1e-6);
});

test('CCD converges without assuming that a limb points along positive Z', () => {
  const { bones, target } = chain();
  const error = new CCDChain(bones).solve(target, 1, 80);
  assert.ok(error < 0.005, `CCD endpoint error: ${error}`);
  assert.ok(bones.some((bone) => bone.quaternion.angleTo(new THREE.Quaternion()) > 0.1));
});

test('unreachable and invalid IK targets do not stretch or corrupt a chain', () => {
  const { bones, root } = chain();
  const solver = new FabrikChain(bones, [{ maxSwing: 0.7 }, { maxSwing: 1.2 }]);
  solver.solve(root.localToWorld(new THREE.Vector3(0, 6, 0)));
  assert.ok(bones[0].quaternion.angleTo(new THREE.Quaternion()) <= 0.70001);
  assert.ok(bones[1].quaternion.angleTo(new THREE.Quaternion()) <= 1.20001);
  assert.equal(bones[1].position.y, -0.4);
  const before = bones.map((bone) => bone.quaternion.clone());
  assert.equal(solver.solve(new THREE.Vector3(NaN, 0, 0)), Infinity);
  bones.forEach((bone, i) => assert.ok(bone.quaternion.equals(before[i])));
});

test('IK blending applies a real intermediate correction instead of erasing the solution', () => {
  const full = chain(), half = chain();
  new FabrikChain(full.bones).solve(full.target, 1, full.pole);
  new FabrikChain(half.bones).solve(half.target, 0.5, half.pole);
  const angle = full.bones[0].quaternion.angleTo(new THREE.Quaternion());
  assert.ok(angle > 0.1);
  assert.ok(Math.abs(half.bones[0].quaternion.angleTo(new THREE.Quaternion()) - angle / 2) < 1e-6);
});

test('blocked movement does not advance the gait; pause and teleport are handled explicitly', () => {
  const tracker = new LocomotionTracker();
  const actor = { x: 0, y: 0, z: 0, facing: 0, spaceId: 'exterior', vx: 0, vz: 7 };
  tracker.update(actor, 0);
  for (let i = 1; i <= 20; i++) tracker.update(actor, i / 30);
  assert.equal(tracker.phase, 0); assert.equal(tracker.speed, 0);
  actor.z = 0.1; tracker.update(actor, 0.7);
  const phase = tracker.phase;
  assert.ok(phase > 0 && tracker.speed > 0);
  tracker.update(actor, 0.7); assert.equal(tracker.phase, phase); assert.equal(tracker.delta, 0);
  actor.z = 80; tracker.update(actor, 0.75);
  assert.ok(tracker.reset); assert.equal(tracker.phase, 0);
  actor.spaceId = 'interior:tavern'; tracker.update(actor, 0.8); assert.ok(tracker.reset);
});

test('distance-matched stride has the same phase at 30 and 60 render samples per second', () => {
  const run = (hz: number) => {
    const tracker = new LocomotionTracker();
    tracker.update({ x: 0, y: 0, z: 0, facing: 0 }, 0);
    for (let i = 1; i <= hz; i++) tracker.update({ x: 0, y: 0, z: i / hz * 3, facing: 0 }, i / hz);
    return tracker.phase;
  };
  assert.ok(Math.abs(run(30) - run(60)) < 1e-8);
});

function actor(id: string, kind: Actor['kind'], extra: Partial<Actor> = {}): Actor {
  return { id, kind, name: id, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, radius: 0.4, height: 1.8,
    solid: false, alive: true, hp: 100, maxHp: 100, faction: kind === 'foe' ? 'wild' : 'citadel', facing: 0, variant: 0, ...extra };
}

test('AI combat and spell goals drive the same live, height-aware animation targets', () => {
  const foe = actor('foe', 'foe', { z: 3, y: 0.5, height: 2.4 });
  const npc = actor('mage', 'villager', { utility: { kind: 'castBolt', targetId: foe.id, until: 10 }, lookAt: 'bystander' });
  const byId = (id: string) => id === foe.id ? foe : actor('bystander', 'player', { x: 2 });
  let intent = resolveAnimationIntent(npc, { now: 1, byId });
  assert.equal(intent.targetId, foe.id); assert.equal(intent.source, 'ranged');
  assert.equal(intent.aimTarget?.y, foe.y + foe.height * 0.76);
  foe.y += 1;
  intent = resolveAnimationIntent(npc, { now: 1.1, byId });
  assert.equal(intent.aimTarget?.y, foe.y + foe.height * 0.76);
  npc.utility = { kind: 'fight', targetId: foe.id, until: 10 };
  npc.action = 'windup'; npc.actionTargetId = foe.id;
  assert.equal(resolveAnimationIntent(npc, { now: 2, byId }).targetId, foe.id);
});

test('dead, expired, occluded, and cross-space targets release visual tracking', () => {
  const target = actor('target', 'player', { z: 4 });
  const npc = actor('npc', 'villager', { utility: { kind: 'fight', targetId: target.id, until: 4 } });
  const context = { now: 1, byId: () => target };
  assert.equal(resolveAnimationIntent(npc, context).targetId, target.id);
  assert.equal(resolveAnimationIntent(npc, { ...context, now: 5 }).targetId, undefined);
  assert.equal(resolveAnimationIntent(npc, { ...context, visible: () => false }).targetId, undefined);
  target.spaceId = 'interior:house'; assert.equal(resolveAnimationIntent(npc, context).targetId, undefined);
  target.spaceId = undefined; target.alive = false; assert.equal(resolveAnimationIntent(npc, context).targetId, undefined);
});

test('searching foes look at their last known location instead of tracking a hidden actor', () => {
  const foe = actor('foe', 'foe', { intent: 'search', targetId: 'player', lastKnown: { x: 2, z: 5 } });
  const intent = resolveAnimationIntent(foe, { now: 1, byId: () => actor('player', 'player', { x: 8, z: 9 }) });
  assert.equal(intent.gazeTarget?.x, 2); assert.equal(intent.gazeTarget?.z, 5); assert.equal(intent.aimTarget, undefined);
});

test('dialogue and fleeing do not accidentally become weapon-aim commands', () => {
  const player = actor('player', 'player', { z: 2 });
  const npc = actor('npc', 'villager', { utility: { kind: 'flee', targetId: player.id, until: 5 } });
  const context = { now: 1, byId: () => player, dialogueTargetId: player.id };
  const intent = resolveAnimationIntent(npc, context);
  assert.equal(intent.source, 'social'); assert.equal(intent.aimTarget, undefined);
  assert.equal(resolveAnimationIntent(npc, { ...context, dialogueTargetId: undefined }).aimWeight, 0);
});

test('player attacks and spell effects publish their authoritative target into animation intent', () => {
  const world = new SandboxWorld(91), p = world.player;
  const foe = world.actors.find((a) => a.kind === 'foe')!;
  p.x = 65; p.z = 70; p.facing = 0;
  foe.x = 65; foe.z = 72; foe.y = 0.25;
  world.attack();
  assert.equal(p.actionTargetId, foe.id);
  assert.equal(world.animationIntent(p).targetId, foe.id);
  p.action = undefined; p.focus = 100; p.spells = ['bolt'];
  assert.ok(world.castBolt(p, foe));
  assert.equal(p.shotTargetId, foe.id);
  assert.equal(p.shotY, foe.y + foe.height * 0.76);
});

test('an AI retarget during windup cannot make damage and skeletal aim disagree', () => {
  const world = new SandboxWorld(31), p = world.player, npc = world.npc('Mara')!;
  const foe = world.actors.find((a) => a.kind === 'foe' && a.foeKind === 'brute')!;
  foe.x = 65; foe.z = 65; foe.facing = 0; foe.targetId = p.id;
  p.x = 65; p.z = 66.4; npc.x = 66; npc.z = 65;
  for (const a of world.actors) if (![foe, p, npc].includes(a) && Math.hypot(a.x - 65, a.z - 65) < 5) a.solid = false;
  const combat = world as unknown as { startAction: (actor: Actor, kind: 'windup' | 'strike', duration: number) => void; foeStrike: (actor: Actor) => void };
  combat.startAction(foe, 'windup', 0.5);
  foe.targetId = npc.id;
  combat.startAction(foe, 'strike', 0.32);
  assert.equal(foe.actionTargetId, p.id);
  const hp = p.hp, npcHp = npc.hp;
  combat.foeStrike(foe);
  assert.ok(p.hp < hp); assert.equal(npc.hp, npcHp);
  assert.equal(world.animationIntent(foe).targetId, p.id);
});

test('look-at smoothly tracks yaw and elevation while preserving the locomotion layer', () => {
  const rig = buildRig(style), baseline = buildRig(style);
  try {
    const gaze = { x: 2, y: 2.7, z: 4 };
    for (let i = 0; i < 90; i++) {
      const c = { phase: i * 0.12, speed: 3, actionT: 0 };
      animateRig(rig, 'walk', i / 60, 1 / 60, { ...c, gazeTarget: gaze });
      animateRig(baseline, 'walk', i / 60, 1 / 60, c);
    }
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(rig.bones.head.getWorldQuaternion(new THREE.Quaternion()));
    const desired = new THREE.Vector3(gaze.x, gaze.y, gaze.z).sub(position(rig.bones.head)).normalize();
    assert.ok(forward.dot(desired) > 0.97, `head alignment: ${forward.dot(desired)}`);
    assert.ok(rig.bones.lThigh.quaternion.angleTo(baseline.bones.lThigh.quaternion) < 1e-6);
    assert.ok(rig.bones.spine.quaternion.angleTo(baseline.bones.spine.quaternion) > 0.02);
    const before = rig.bones.head.quaternion.clone();
    animateRig(rig, 'walk', 1.6, 1 / 60, { phase: 1, speed: 3, actionT: 0, gazeTarget: { x: -3, y: 1, z: 2 } });
    assert.ok(before.angleTo(rig.bones.head.quaternion) < 0.4, 'target switching snapped the neck');
    for (let i = 0; i < 90; i++) animateRig(rig, 'idle', 2, 1 / 60, { phase: 0, speed: 0, actionT: 0 });
    assert.ok(rig.targeting.lookWeight < 0.001);
  } finally { dispose(rig); dispose(baseline); }
});

test('extreme or rear gaze targets respect the neck and spine envelope', () => {
  const rig = buildRig(style);
  try {
    for (let i = 0; i < 90; i++) animateRig(rig, 'idle', i / 60, 1 / 60,
      { phase: 0, speed: 0, actionT: 0, gazeTarget: { x: 20, y: 100, z: 1 } });
    assert.ok(Math.abs(rig.targeting.yaw) <= 1.35001 && Math.abs(rig.targeting.pitch) <= 0.70001);
    for (let i = 0; i < 90; i++) animateRig(rig, 'idle', i / 60, 1 / 60,
      { phase: 0, speed: 0, actionT: 0, gazeTarget: { x: 0, y: 1, z: -20 } });
    assert.ok(rig.targeting.lookWeight < 0.001);
  } finally { dispose(rig); }
});

test('FABRIK plus CCD aims the actual weapon axis at changing target heights', () => {
  const rig = buildRig({ ...style, weapon: 'sword', height: 1.12 });
  rig.root.position.set(2, 0.2, -3); rig.root.rotation.y = 0.7;
  try {
    for (const height of [0.5, 1.8, 3]) {
      const aim = { x: 3, y: height, z: 0 };
      for (let i = 0; i < 100; i++) animateRig(rig, 'strike', i / 60, 1 / 60,
        { phase: i * 0.13, speed: 3, actionT: 0.2, gazeTarget: aim, aimTarget: aim, aimWeight: 1 });
      const direction = position(rig.weapon!.tip).sub(position(rig.bones.rHand)).normalize();
      const targetDirection = new THREE.Vector3(aim.x, aim.y, aim.z).sub(position(rig.bones.rHand)).normalize();
      assert.ok(direction.dot(targetDirection) > 0.99, `weapon missed height ${height}: ${direction.dot(targetDirection)}`);
      assert.ok(Math.abs(position(rig.bones.rForearm).distanceTo(position(rig.bones.rUpperArm)) - 0.3 * 1.12) < 1e-5);
      assert.equal(rig.bones.rHand.position.y, -0.27);
    }
  } finally { dispose(rig); }
});

test('foot contact works without WebAssembly and releases during airborne movement', () => {
  const rig = buildRig(style); rig.ozzFailed = true;
  try {
    for (let i = 0; i < 40; i++) animateRig(rig, 'idle', i / 60, 1 / 60,
      { phase: 0, speed: 0, actionT: 0, grounded: true, groundHeight: (x) => x > 0 ? 0.12 : 0 });
    assert.equal(rig.ozz, undefined);
    assert.ok(Math.abs(position(rig.bones.lFoot).y - 0.19) < 0.03);
    assert.ok(Math.abs(position(rig.bones.rFoot).y - 0.07) < 0.03);
    animateRig(rig, 'jump', 1, 0.02, { phase: 0, speed: 3, actionT: 0, grounded: false, groundHeight: () => 0 });
    assert.ok(rig.feet.every((foot) => !foot.anchor && foot.weight === 0));
  } finally { dispose(rig); }
});

test('sideways and backward locomotion remain directional without twisting the entire torso', () => {
  const rig = buildRig(style);
  try {
    for (let i = 0; i < 40; i++) animateRig(rig, 'walk', 1, 0.02, { phase: 0.7, speed: 2.5, actionT: 0, moveYaw: Math.PI / 2 });
    assert.ok(Math.abs(rig.bones.hips.rotation.y) < 0.2, 'strafing twisted the pelvis unnaturally');
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(rig.bones.chest.getWorldQuaternion(new THREE.Quaternion()));
    assert.ok(forward.z > 0.9, 'upper body followed the strafing legs');
    for (let i = 0; i < 40; i++) animateRig(rig, 'walk', 1, 0.02, { phase: 0.7, speed: 2.5, actionT: 0, moveYaw: Math.PI });
    assert.ok(Math.abs(rig.bones.hips.rotation.y) < 0.2);
    assert.ok(position(rig.bones.lFoot).z < -0.05, 'backpedalling did not place the leading foot behind the body');
  } finally { dispose(rig); }
});

test('spring bones lag acceleration, remain bounded, settle, and reset after teleportation', () => {
  const root = new THREE.Group(), bone = new THREE.Bone(); root.add(bone);
  bone.rotation.x = 0.12;
  const spring = new SpringBone(bone, new THREE.Vector3(0, -0.5, 0), { stiffness: 100, damping: 10, maxAngle: 0.7 });
  const update = (dt: number) => { spring.restorePose(); root.updateMatrixWorld(true); spring.update(dt); };
  update(1 / 60);
  let peak = 0;
  for (let i = 0; i < 24; i++) { root.position.z += 0.035; update(1 / 60); peak = Math.max(peak, bone.quaternion.angleTo(spring.rest)); }
  assert.ok(peak > 0.08, `no inertial follow-through: ${peak}`);
  assert.ok(peak <= 0.70001);
  for (let i = 0; i < 360; i++) update(1 / 60);
  assert.ok(bone.quaternion.angleTo(spring.rest) < 0.03, 'spring did not dissipate energy');
  root.position.set(50, 2, -20); update(1 / 60);
  assert.ok(bone.quaternion.angleTo(spring.rest) < 1e-8);
  assert.ok(spring.tip.distanceTo(bone.localToWorld(new THREE.Vector3(0, -0.5, 0))) < 1e-6);
});

test('fixed-step springs produce comparable motion at 30 and 60 fps', () => {
  const run = (hz: number) => {
    const root = new THREE.Group(), bone = new THREE.Bone(); root.add(bone);
    const spring = new SpringBone(bone, new THREE.Vector3(0, -0.4, 0));
    spring.update(0);
    for (let i = 1; i <= hz; i++) {
      root.position.z = Math.sin(i / hz * Math.PI) * 0.2;
      spring.restorePose(); root.updateMatrixWorld(true); spring.update(1 / hz);
    }
    return bone.quaternion.clone();
  };
  assert.ok(run(30).angleTo(run(60)) < 0.06);
});

test('capes, hair, pendants and belt accessories are bound to secondary bones', () => {
  const rig = buildRig({ ...style, cape: true, weapon: 'sword' });
  try {
    const names = rig.springs.map((spring) => spring.bone.name);
    for (const name of ['cape', 'capeMiddle', 'capeTip', 'hair', 'hairTip', 'weaponPendant', 'beltCharm']) assert.ok(names.includes(name), name);
    const weights = rig.mesh.geometry.getAttribute('skinIndex');
    for (const spring of rig.springs) {
      const index = rig.skeleton.bones.indexOf(spring.bone);
      assert.ok(Array.from({ length: weights.count }, (_, i) => weights.getX(i)).includes(index), `${spring.bone.name} has no skin binding`);
    }
  } finally { dispose(rig); }
});

test('role accessories follow their anatomical attachment instead of the character root', () => {
  const rig = buildRig(style);
  const geometry = new THREE.BoxGeometry(0.2, 0.3, 0.1).translate(0, 1.6, 0.2);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  try {
    bindRigAccessory(rig, mesh, 'chest');
    assert.equal(mesh.parent, rig.bones.chest);
    const center = new THREE.Vector3(0, 1.6, 0.2);
    const before = mesh.localToWorld(center.clone());
    rig.bones.chest.rotation.x = 0.5; rig.root.updateMatrixWorld(true);
    assert.ok(mesh.localToWorld(center.clone()).distanceTo(before) > 0.1);
  } finally { geometry.dispose(); mesh.material.dispose(); dispose(rig); }
});

test('native blending, IK, springs, GPU matrices, and pause share one final pose', async () => {
  await initializeOzz();
  const rig = buildRig({ ...style, cape: true, weapon: 'sword', height: 0.92 });
  try {
    for (let i = 0; i < 40; i++) {
      rig.root.position.set(i * 0.012, 0, i * 0.025); rig.root.rotation.y = i * 0.008;
      animateRig(rig, 'attack1', i / 30, 1 / 30, { phase: i * 0.16, actionT: 0.25, speed: 3,
        grounded: true, groundHeight: () => 0, gazeTarget: { x: 2, y: 2.5, z: 4 }, aimTarget: { x: 2, y: 1.7, z: 4 }, aimWeight: 1 });
    }
    assert.ok(rig.ozzMatricesActive);
    rig.skeleton.update();
    const actual = new THREE.Matrix4(), expected = new THREE.Matrix4();
    for (let i = 0; i < rig.skeleton.bones.length; i++) {
      expected.multiplyMatrices(rig.skeleton.bones[i].matrixWorld, rig.skeleton.boneInverses[i]);
      actual.fromArray(rig.skeleton.boneMatrices!, i * 16);
      assert.ok(expected.elements.every((v, k) => Math.abs(v - actual.elements[k]) < 1e-5), `GPU mismatch at ${i}`);
      expected.multiplyMatrices(rig.root.matrixWorld.clone().invert(), rig.skeleton.bones[i].matrixWorld);
      actual.fromArray(rig.ozz!.matrices, i * 16);
      assert.ok(expected.elements.every((v, k) => Math.abs(v - actual.elements[k]) < 1e-5), `native diagnostic mismatch at ${i}`);
    }
    const before = rig.skeleton.bones.map((bone) => bone.quaternion.clone());
    animateRig(rig, 'idle', 99, 0, { phase: 0, speed: 0, actionT: 0 });
    rig.skeleton.bones.forEach((bone, i) => assert.ok(bone.quaternion.equals(before[i]), 'pause changed the pose'));
  } finally { dispose(rig); }
});