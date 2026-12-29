import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { PerceptionSystem, type Awareness } from '../src/world/ai/perception';
import { CombatBrain } from '../src/world/ai/combatBrain';
import { CrowdSteering } from '../src/world/ai/steering';
import { SandboxWorld, type Actor } from '../src/world/simulation';
import { AnimationEventHub } from '../src/world/animationEvents';
import { attackEventsBetween, initializeChoreography, sampleLocomotion } from '../src/world/choreography';
import { animateRig, buildRig, disposeRig } from '../src/world/rig';
import { LocomotionTracker } from '../src/world/locomotion';
import projectState from '../src/world/choreography.json';

const actor = (id: string, extra: Partial<Actor> = {}): Actor => ({ id, name: id, kind: 'foe', foeKind: 'brute', faction: 'wild',
  x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, facing: 0, radius: 0.5, height: 1.8, alive: true, solid: false, hp: 100, maxHp: 100, variant: 0, ...extra });
const style = { coat: '#52604a', trim: '#b8a171', skin: '#c99470', pants: '#38342f', hair: '#30251f' };
const tick = (world: SandboxWorld, seconds: number) => { for (let i = 0; i < seconds * 20; i++) world.update(0.05); };
const pos = (object: THREE.Object3D) => object.getWorldPosition(new THREE.Vector3());

test('Yuka FOV rejects rear targets and close targets behind opaque geometry', () => {
  let clear = true;
  const perception = new PerceptionSystem(() => clear), observer = actor('observer');
  const target = actor('target', { kind: 'player', z: 3 });
  assert.ok(perception.canSee(observer, target, 12));
  target.z = -1; assert.equal(perception.canSee(observer, target, 12), false);
  target.z = 0.8; clear = false; assert.equal(perception.canSee(observer, target, 12), false);
  target.z = 30; clear = true; assert.equal(perception.canSee(observer, target, 12), false);
});

test('lost targets retain a frozen last-known point and then expire', () => {
  let clear = true;
  const perception = new PerceptionSystem(() => clear), observer = actor('observer'), target = actor('target', { z: 4 });
  assert.ok(perception.sense(observer, target, 1)?.visible);
  clear = false; target.x = 20; target.z = 15;
  const hidden = perception.sense(observer, target, 2)!;
  assert.equal(hidden.visible, false); assert.equal(hidden.lastKnown.x, 0); assert.equal(hidden.lastKnown.z, 4);
  assert.ok(hidden.confidence < 1);
  assert.equal(perception.sense(observer, target, 11), undefined);
  assert.equal(observer.awareness, undefined);
});

test('perception memory survives serialization without leaking a hidden live position', () => {
  const observer = actor('observer'), target = actor('target', { x: 1, z: 4 });
  new PerceptionSystem(() => true).sense(observer, target, 5);
  const restored = JSON.parse(JSON.stringify(observer)) as Actor;
  target.x = -8;
  const perception = new PerceptionSystem(() => false);
  const memory = perception.sense(restored, target, 6)!;
  assert.equal(memory.lastKnown.x, 1); assert.equal(memory.visible, false);
  assert.equal(perception.sense(restored, target, 15), undefined);
});

test('real world occlusion immediately stops live player tracking', () => {
  const world = new SandboxWorld(814), p = world.player;
  const foe = world.actors.find((a) => a.foeKind === 'brute')!;
  for (const a of world.actors) if (a.solid && Math.hypot(a.x - 65, a.z - 65) < 12) a.solid = false;
  p.x = 65; p.z = 69; foe.x = 65; foe.z = 63; foe.facing = 0;
  foe.intent = 'guard'; foe.guardPost = { x: 65, z: 63 }; foe.action = undefined; foe.lastKnown = undefined;
  world.update(0.05);
  assert.ok(foe.awareness?.visible);
  const sighting = { ...foe.awareness!.lastKnown };
  world.actors.push(actor('test-wall', { kind: 'barricade', x: 65, z: 66, radius: 1.5, height: 4, solid: true, faction: 'neutral' }));
  p.z = 72;
  world.update(0.05);
  assert.equal(foe.awareness?.visible, false);
  assert.deepEqual(foe.awareness?.lastKnown, sighting);
  assert.equal(foe.aiState?.mode, 'search');
  assert.equal(world.animationIntent(foe).aimTarget, undefined);
  assert.equal(world.animationIntent(foe).gazeTarget?.z, sighting.z);
});

const aware = (target: Actor, now = 1): Awareness => ({ targetId: target.id, visible: true, confidence: 1,
  lastSeenAt: now, expiresAt: now + 9, lastKnown: { x: target.x, y: target.y, z: target.z } });

test('hierarchical combat selects berserk, guard-counter, and backstep using real preconditions', () => {
  const target = actor('player', { kind: 'player', faction: 'citadel', z: 1.6 });
  const run = (a: Actor, distance: number) => {
    const brain = new CombatBrain();
    brain.update({ actor: a, target, awareness: aware(target), now: 1, distance, reach: 2, canEngage: true });
    return a.aiState!;
  };
  assert.equal(run(actor('boss1', { hp: 40, boss: true }), 1.6).plan, 'berserk');
  target.action = 'attack1';
  assert.equal(run(actor('boss2', { hp: 90, boss: true }), 1.6).plan, 'guard-counter');
  target.action = undefined;
  assert.equal(run(actor('boss3', { hp: 20, boss: true }), 1).plan, 'backstep');
});

test('a berserk composite executes an ordered three-hit combo rather than resetting each tick', () => {
  const brain = new CombatBrain(), boss = actor('boss', { hp: 40, boss: true }), target = actor('player', { z: 1.7 });
  const clips: string[] = [];
  let remaining = 0;
  for (let i = 0; i < 90; i++) {
    const now = 1 + i * 0.05;
    if (remaining > 0) { remaining -= 0.05; if (remaining <= 0) boss.action = undefined; }
    const command = brain.update({ actor: boss, target, awareness: aware(target, now), now, distance: 1.7, reach: 2, canEngage: true });
    if (command.attack) { clips.push(command.attack); boss.action = command.attack; remaining = 0.35; }
  }
  assert.deepEqual(clips.slice(0, 3), ['attack1', 'attack2', 'attack3']);
});

test('lost sight aborts a combat plan and searches memory without issuing attacks', () => {
  const brain = new CombatBrain(), boss = actor('boss', { hp: 40 }), target = actor('player', { z: 2 });
  const memory = aware(target);
  brain.update({ actor: boss, target, awareness: memory, now: 1, distance: 2, reach: 2.2, canEngage: true });
  memory.visible = false; target.z = 40;
  const command = brain.update({ actor: boss, target, awareness: memory, now: 2, distance: Infinity, reach: 2.2, canEngage: false });
  assert.equal(boss.aiState?.mode, 'search'); assert.equal(command.attack, undefined);
  assert.equal(command.point?.z, 2);
  brain.update({ actor: boss, now: 12, distance: Infinity, reach: 2.2, canEngage: false });
  assert.equal(boss.aiState?.mode, 'idle');
});

test('boss blocking reduces frontal damage but not an attack from behind', () => {
  const world = new SandboxWorld(8), boss = world.actors.find((a) => a.foeKind === 'brute')!, p = world.player;
  boss.hp = boss.maxHp = 100; boss.x = 60; boss.z = 60; boss.facing = 0; boss.blocking = true;
  p.x = 60; p.z = 62; world.hurt(boss, 20, p.id);
  assert.ok(boss.hp > 90 && boss.action !== 'hurt');
  const before = boss.hp; p.z = 58; world.hurt(boss, 20, p.id);
  assert.ok(before - boss.hp > 15 && boss.action === 'hurt');
});

test('Yuka pursuit, offset pursuit, and arrival are active runtime behaviors', () => {
  const target = actor('player', { kind: 'player', z: 6, vx: 1 });
  const a = actor('a', { x: -1, targetId: target.id }), b = actor('b', { x: 1, targetId: target.id });
  const crowd = new CrowdSteering(); crowd.begin([a, b, target]);
  const pursuit = crowd.guide(a, target, 3, 0.05, 'pursuit', target);
  const offset = crowd.guide(b, target, 3, 0.05, 'offset', target);
  assert.ok(pursuit.z > 0 && offset.z > 0);
  assert.equal(crowd.info.pursuing, 1); assert.equal(crowd.info.formations, 1);
  assert.notDeepEqual(crowd.slot(a, target), crowd.slot(b, target));
  crowd.guide(a, { x: -4, z: -2 }, 3, 0.05);
  assert.equal(crowd.modes.get(a.id), 'arrive');
});

test('crowd slots limit melee admission and distribute a large pursuing group', () => {
  const target = actor('player', { kind: 'player' });
  const pack = Array.from({ length: 36 }, (_, i) => actor(`foe-${String(i).padStart(2, '0')}`, { targetId: target.id,
    x: Math.sin(i * 2.399) * 9, z: Math.cos(i * 2.399) * 9 }));
  const crowd = new CrowdSteering(); crowd.begin([target, ...pack]);
  assert.equal(pack.filter((a) => crowd.canEngage(a, target)).length, 6);
  const slots = pack.map((a) => crowd.slot(a, target));
  assert.equal(new Set(slots.map((s) => `${s.x.toFixed(3)},${s.z.toFixed(3)}`)).size, 36);
  assert.ok(Math.hypot(slots[35].x, slots[35].z) > Math.hypot(slots[0].x, slots[0].z) + 5);
});

test('obstacle avoidance changes the path without taking ownership of simulation positions', () => {
  const a = actor('a', { vz: 2 }), wall = actor('rock', { kind: 'ore', z: 2, x: 0.2, radius: 0.7, solid: true });
  const crowd = new CrowdSteering(); crowd.begin([a, wall]);
  const velocity = crowd.guide(a, { x: 0, z: 8 }, 3, 0.1);
  assert.ok(Math.abs(velocity.x) > 0.001 || velocity.z < 2);
  assert.equal(a.x, 0); assert.equal(a.z, 0);
  assert.ok(Number.isFinite(velocity.x + velocity.z));
});

test('two dozen live monsters pursue in distributed rings rather than piling onto the player', () => {
  const world = new SandboxWorld(831), p = world.player;
  p.x = 60; p.z = 60; p.hp = p.maxHp = 1e6;
  for (const a of world.actors) {
    if (a.kind === 'foe') { a.x = -80; a.z = -80; a.intent = 'guard'; a.guardPost = { x: -80, z: -80 }; }
    if (a.solid && Math.hypot(a.x - 60, a.z - 60) < 18) a.solid = false;
  }
  const pack = Array.from({ length: 24 }, (_, i) => {
    const angle = i * Math.PI / 12;
    return actor(`crowd-${String(i).padStart(2, '0')}`, { foeKind: 'stalker', targetId: p.id, intent: 'chase',
      x: 60 + Math.sin(angle) * 10, z: 60 + Math.cos(angle) * 10, facing: angle + Math.PI });
  });
  world.actors.push(...pack);
  tick(world, 8);
  const distances = pack.map((a) => Math.hypot(a.x - p.x, a.z - p.z));
  const average = distances.reduce((sum, d) => sum + d, 0) / pack.length;
  assert.ok(average < 8, `the pack did not pursue: average distance ${average}`);
  assert.ok(distances.filter((d) => d < 2).length <= 8, 'too many monsters occupied the same melee ring');
  let overlaps = 0;
  for (let i = 0; i < pack.length; i++) for (let j = i + 1; j < pack.length; j++) {
    if (Math.hypot(pack[i].x - pack[j].x, pack[i].z - pack[j].z) < 0.7) overlaps++;
  }
  assert.ok(overlaps <= 2, `the pack still has ${overlaps} deeply overlapping pairs`);
  assert.ok(world.aiInfo.formations > 0 && world.aiInfo.pursuing > 0);
});

test('authored walking has distinct contact and swing phases with immediate toe release', async () => {
  await initializeChoreography();
  const rig = buildRig(style);
  try {
    for (let i = 0; i < 35; i++) animateRig(rig, 'walk', i / 60, 1 / 60,
      { phase: 0.18 * Math.PI * 2, speed: 2, actionT: 0, grounded: true, groundHeight: () => 0 });
    assert.ok(rig.feet[0].planted && rig.feet[0].weight > 0.8);
    assert.ok(Math.abs(pos(rig.bones.lFoot).y - 0.07) < 0.035);
    animateRig(rig, 'walk', 1, 1 / 60, { phase: 0.78 * Math.PI * 2, speed: 2, actionT: 0, grounded: true, groundHeight: () => 0 });
    assert.equal(rig.feet[0].weight, 0); assert.equal(rig.feet[0].anchor, undefined);
    assert.ok(pos(rig.bones.lFoot).y > 0.17, 'the swing foot remained glued to the floor');
    assert.ok(rig.bones.hips.position.y < 0.945, 'the pelvis left no room for natural knee flexion');
  } finally { disposeRig(rig); rig.mesh.geometry.dispose(); }
});

test('continuous walking keeps knees, bone lengths, and accessory matrices stable', () => {
  const rig = buildRig({ ...style, cape: true, weapon: 'sword' });
  const tracker = new LocomotionTracker(), sample = { x: 0, y: 0, z: 0, facing: 0 };
  let last = rig.bones.lShin.quaternion.clone(), largestStep = 0;
  tracker.update(sample, 0);
  try {
    for (let i = 1; i <= 240; i++) {
      sample.z += 2 / 60; tracker.update(sample, i / 60);
      rig.root.position.z = sample.z;
      animateRig(rig, 'walk', i / 60, 1 / 60, { phase: tracker.phase, speed: tracker.speed, actionT: 0, grounded: true, groundHeight: () => 0 });
      if (i > 15) largestStep = Math.max(largestStep, last.angleTo(rig.bones.lShin.quaternion));
      last.copy(rig.bones.lShin.quaternion);
      assert.ok(Math.abs(pos(rig.bones.lShin).distanceTo(pos(rig.bones.lThigh)) - 0.42) < 1e-5);
      assert.ok(Math.abs(pos(rig.bones.lFoot).distanceTo(pos(rig.bones.lShin)) - 0.43) < 1e-5);
      assert.ok(rig.skeleton.bones.every((bone) => bone.matrixWorld.elements.every(Number.isFinite)));
      assert.ok(rig.springs.every((spring) => spring.bone.quaternion.angleTo(spring.rest) <= (spring.settings.maxAngle ?? 0.6) + 0.001));
    }
    assert.ok(largestStep < 0.45, `knee snapped ${largestStep} radians in one frame`);
  } finally { disposeRig(rig); rig.mesh.geometry.dispose(); }
});

test('Theatre contains editable gait curves and authored event keyframes', async () => {
  await initializeChoreography();
  assert.ok(projectState.sheetsById.Locomotion.sequence.tracksByObject.Gait.trackData.leftLift.keyframes.length > 4);
  assert.ok(sampleLocomotion(0.78 * Math.PI * 2).leftLift > 0.1);
  const events = attackEventsBetween('attack1', -0.001, 0.48);
  assert.deepEqual(events.map((event) => event.name), ['swing', 'impact', 'recovery']);
  assert.equal(events.find((event) => event.name === 'impact')?.time, 0.2);
});

test('keyframe event traversal survives long frames and never replays a boundary', () => {
  const first = attackEventsBetween('attack1', -0.001, 0.2);
  const second = attackEventsBetween('attack1', 0.2, 0.5);
  assert.equal([...first, ...second].filter((event) => event.name === 'impact').length, 1);
  assert.equal(attackEventsBetween('attack1', 0.3, 0.1).length, 0);
});

test('custom animation events are bound and unbound without evaluating marker strings', () => {
  const bus = new AnimationEventHub(); let count = 0;
  const unsubscribe = bus.on('summon-minions', () => count++);
  const event = { actorId: 'boss', actionId: 1, clip: 'attack3', name: 'summon-minions', keyframeId: 'cue', time: 0.2 };
  bus.emit(event); unsubscribe(); bus.emit(event);
  assert.equal(count, 1); assert.equal(bus.recent.length, 2);
});

test('gameplay damage is dispatched once by the authored impact marker', () => {
  const world = new SandboxWorld(242), p = world.player, foe = world.actors.find((a) => a.foeKind === 'brute')!;
  p.x = 65; p.z = 63; p.facing = 0; foe.x = 65; foe.z = 64.5;
  foe.hp = foe.maxHp = 1000; foe.action = 'windup'; foe.actionDur = 20; foe.actionT = 0;
  for (const a of world.actors) if (a.solid && Math.hypot(a.x - 65, a.z - 64) < 5) a.solid = false;
  let hits = 0; world.animationEvents.on('impact', (event) => { if (event.actorId === p.id) hits++; });
  world.attack(); tick(world, 0.15); assert.equal(hits, 0);
  const hp = foe.hp; tick(world, 0.1); assert.equal(hits, 1); assert.ok(foe.hp < hp);
  tick(world, 0.5); assert.equal(hits, 1);
});