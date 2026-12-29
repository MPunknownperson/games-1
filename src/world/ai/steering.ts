import { AlignmentBehavior, ArriveBehavior, CohesionBehavior, GameEntity, ObstacleAvoidanceBehavior,
  OffsetPursuitBehavior, PursuitBehavior, SeparationBehavior, Vector3, Vehicle } from 'yuka';
import type { Actor, Point } from '../simulation';
import { sameSpace, spaceOf } from '../cells';

export type SteeringMode = 'arrive' | 'pursuit' | 'offset';
interface Entry {
  vehicle: Vehicle; arrive: ArriveBehavior; pursuit: PursuitBehavior; offset: OffsetPursuitBehavior;
  avoid: ObstacleAvoidanceBehavior; separate: SeparationBehavior; align: AlignmentBehavior; cohere: CohesionBehavior;
}

/** Yuka produces velocity suggestions; the world's collision/physics code alone moves actors. */
export class CrowdSteering {
  private entries = new Map<string, Entry>();
  private obstacles = new Map<string, GameEntity>();
  private actors: Actor[] = [];
  private groups = new Map<string, Actor[]>();
  private force = new Vector3();
  private desired = new Vector3();
  readonly modes = new Map<string, SteeringMode>();

  private entry(actor: Actor) {
    let entry = this.entries.get(actor.id);
    if (!entry) {
      const vehicle = new Vehicle(); vehicle.mass = 1; vehicle.maxForce = 14;
      const arrive = new ArriveBehavior(new Vector3(), 0.4, 0.05);
      const pursuit = new PursuitBehavior(), offset = new OffsetPursuitBehavior();
      const avoid = new ObstacleAvoidanceBehavior(), separate = new SeparationBehavior();
      const align = new AlignmentBehavior(), cohere = new CohesionBehavior();
      avoid.weight = 1.8; avoid.dBoxMinLength = 1.4; avoid.brakingWeight = 0.2;
      separate.weight = 1.8; align.weight = 0.12; cohere.weight = 0.035;
      vehicle.steering.add(avoid).add(separate).add(arrive).add(pursuit).add(offset).add(align).add(cohere);
      entry = { vehicle, arrive, pursuit, offset, avoid, separate, align, cohere };
      this.entries.set(actor.id, entry);
    }
    entry.vehicle.position.set(actor.x, 0, actor.z);
    entry.vehicle.velocity.set(actor.vx, 0, actor.vz);
    entry.vehicle.rotation.fromEuler(0, actor.facing, 0);
    entry.vehicle.boundingRadius = actor.radius + 0.12;
    return entry;
  }

  begin(actors: Actor[]) {
    this.actors = actors; this.groups.clear();
    const living = new Set<string>(), solids = new Set<string>();
    for (const actor of actors) {
      if (!actor.alive) continue;
      if (['player', 'villager', 'foe'].includes(actor.kind)) { living.add(actor.id); this.entry(actor); }
      else if (actor.solid && actor.height > 0.3 && !actor.carriedBy) {
        solids.add(actor.id);
        let obstacle = this.obstacles.get(actor.id);
        if (!obstacle) { obstacle = new GameEntity(); this.obstacles.set(actor.id, obstacle); }
        obstacle.position.set(actor.x, 0, actor.z); obstacle.boundingRadius = actor.radius + 0.12;
      }
    }
    for (const id of this.entries.keys()) if (!living.has(id)) { this.entries.delete(id); this.modes.delete(id); }
    for (const id of this.obstacles.keys()) if (!solids.has(id)) this.obstacles.delete(id);
  }

  private group(actor: Actor, target: Actor) {
    const key = `${spaceOf(actor)}:${actor.faction}:${target.id}`;
    let group = this.groups.get(key);
    if (!group) {
      group = this.actors.filter((a) => a.alive && a.hp > 0 && a.kind === 'foe' && sameSpace(a, actor)
        && a.faction === actor.faction && a.targetId === target.id && Math.hypot(a.x - target.x, a.z - target.z) < 35)
        .sort((a, b) => a.id.localeCompare(b.id));
      this.groups.set(key, group);
    }
    return group;
  }

  canEngage(actor: Actor, target: Actor) { return this.group(actor, target).indexOf(actor) < 6; }

  slot(actor: Actor, target: Actor) {
    const group = this.group(actor, target), index = Math.max(0, group.indexOf(actor));
    const ring = Math.floor(index / 6), angle = index % 6 * Math.PI / 3 + ring * 0.35;
    const radius = target.radius + actor.radius + 0.9 + ring * 1.55;
    return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius, index, count: group.length };
  }

  guide(actor: Actor, target: Point, speed: number, dt: number, mode: SteeringMode = 'arrive', quarry?: Actor, route?: Point): Point {
    const e = this.entry(actor), v = e.vehicle;
    v.maxSpeed = Math.max(0.05, speed);
    e.separate.weight = actor.kind === 'foe' ? 1.8 : 0.55;
    v.neighbors.length = 0; e.avoid.obstacles.length = 0;
    for (const other of this.actors) {
      if (!other.alive || other.id === actor.id || !sameSpace(actor, other)) continue;
      const d = Math.hypot(other.x - actor.x, other.z - actor.z);
      if (['villager', 'foe', 'player'].includes(other.kind)) {
        if (other.id !== (quarry?.id ?? (target as Partial<Actor>).id) && other.faction === actor.faction
          && d < actor.radius + other.radius + (actor.kind === 'foe' ? 1.25 : 0.45) && v.neighbors.length < 24) {
          v.neighbors.push(this.entry(other).vehicle);
        }
      } else if (d < other.radius + 6 && e.avoid.obstacles.length < 24) {
        const obstacle = this.obstacles.get(other.id);
        const gx = target.x - actor.x, gz = target.z - actor.z, remaining = Math.hypot(gx, gz) || 1;
        const along = ((other.x - actor.x) * gx + (other.z - actor.z) * gz) / remaining;
        const lateral2 = Math.max(0, d * d - along * along), clearance = other.radius + actor.radius + 0.12;
        const entryDistance = along - Math.sqrt(Math.max(0, clearance * clearance - lateral2));
        if (obstacle && !(along > 0 && entryDistance > remaining - 0.1)) e.avoid.obstacles.push(obstacle);
      }
    }
    e.arrive.active = !!route || mode === 'arrive' || !quarry;
    e.pursuit.active = !e.arrive.active && mode === 'pursuit';
    e.offset.active = !e.arrive.active && mode === 'offset';
    e.align.active = e.cohere.active = !!quarry && v.neighbors.length > 0;
    if (route) {
      const length = Math.hypot(route.x, route.z) || 1;
      const ahead = Math.min(2.5, Math.hypot(target.x - actor.x, target.z - actor.z));
      e.arrive.target.set(actor.x + route.x / length * ahead, 0, actor.z + route.z / length * ahead);
    } else e.arrive.target.set(target.x, 0, target.z);
    if (quarry) {
      const leader = this.entry(quarry).vehicle;
      e.pursuit.evader = leader; e.pursuit.predictionFactor = 0.65;
      e.offset.leader = leader;
      const slot = this.slot(actor, quarry); e.offset.offset.set(slot.x, 0, slot.z);
    }
    v.steering.calculate(Math.max(0.001, dt), this.force);
    this.desired.copy(v.velocity).add(this.force.multiplyScalar(Math.min(0.25, Math.max(0, dt))));
    const length = this.desired.length(); if (length > speed) this.desired.multiplyScalar(speed / length);
    this.modes.set(actor.id, e.arrive.active ? 'arrive' : mode);
    return { x: this.desired.x, z: this.desired.z };
  }

  get info() { return { agents: this.entries.size, obstacles: this.obstacles.size,
    pursuing: [...this.modes.values()].filter((mode) => mode === 'pursuit').length,
    formations: [...this.modes.values()].filter((mode) => mode === 'offset').length }; }
}