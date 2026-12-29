import { GameEntity, MemorySystem, Vector3, Vision } from 'yuka';
import type { Actor, Point } from '../simulation';
import { sameSpace } from '../cells';

export interface Awareness {
  targetId: string;
  visible: boolean;
  confidence: number;
  lastSeenAt: number;
  expiresAt: number;
  lastKnown: { x: number; y: number; z: number };
}
type SightPoint = Point & { id?: string; y?: number; height?: number; spaceId?: string; sneaking?: boolean; skills?: { stealth?: number } };
interface Observer { entity: GameEntity; vision: Vision; memory: MemorySystem }

export class PerceptionSystem {
  readonly memorySpan = 9;
  private observers = new Map<string, Observer>();
  private targets = new Map<string, GameEntity>();
  private point = new Vector3();

  constructor(private clearLine: (observer: Actor, target: SightPoint) => boolean) {}

  private observer(actor: Actor) {
    let entry = this.observers.get(actor.id);
    if (!entry) {
      const entity = new GameEntity(), vision = new Vision(entity), memory = new MemorySystem(entity);
      memory.memorySpan = this.memorySpan;
      entry = { entity, vision, memory }; this.observers.set(actor.id, entry);
    }
    entry.entity.position.set(actor.x, actor.y + actor.height * 0.85, actor.z);
    const remembered = actor.awareness && actor.awareness.confidence > 0.2 ? actor.awareness.lastKnown : undefined;
    const angle = remembered ? Math.atan2(remembered.x - actor.x, remembered.z - actor.z) - actor.facing : 0;
    const headTurn = Math.max(-0.75, Math.min(0.75, Math.atan2(Math.sin(angle), Math.cos(angle))));
    entry.entity.rotation.fromEuler(0, actor.facing + headTurn, 0);
    entry.vision.fieldOfView = actor.kind === 'foe' ? Math.PI * 2 / 3 : Math.PI * 0.85;
    return entry;
  }

  private target(id: string) {
    let entity = this.targets.get(id);
    if (!entity) { entity = new GameEntity(); this.targets.set(id, entity); }
    return entity;
  }

  canSee(observer: Actor, target: SightPoint, range: number, hour = 12) {
    if (!sameSpace(observer, target) || !observer.alive || observer.hp <= 0) return false;
    const entry = this.observer(observer);
    const stealth = Math.max(0, Math.min(100, target.skills?.stealth ?? 0));
    entry.vision.range = range * (target.sneaking ? 0.62 : 1) * (1 - stealth * 0.0038) * (hour >= 21 || hour < 5.5 ? 0.82 : 1);
    this.point.set(target.x, (target.y ?? observer.y) + (target.height ?? observer.height) * 0.8, target.z);
    return entry.vision.visible(this.point) && this.clearLine(observer, target);
  }

  remember(observer: Actor, targetId: string, point: Point & { y?: number }, now: number) {
    const { memory } = this.observer(observer), entity = this.target(targetId);
    if (!memory.hasRecord(entity)) memory.createRecord(entity);
    const record = memory.getRecord(entity)!;
    record.lastSensedPosition.set(point.x, point.y ?? 0, point.z);
    record.timeLastSensed = now; record.visible = false;
    observer.awareness = { targetId, visible: false, confidence: 0.8, lastSeenAt: now,
      expiresAt: now + this.memorySpan, lastKnown: { x: point.x, y: point.y ?? 0, z: point.z } };
  }

  sense(observer: Actor, target: Actor, now: number, range = 17, hour = 12): Awareness | undefined {
    const { memory } = this.observer(observer), entity = this.target(target.id);
    const saved = observer.awareness;
    if (!memory.hasRecord(entity) && saved?.targetId === target.id && saved.expiresAt > now) {
      this.remember(observer, target.id, saved.lastKnown, saved.lastSeenAt);
    }
    const visible = target.alive && target.hp > 0 && this.canSee(observer, target, range, hour);
    if (visible && !memory.hasRecord(entity)) memory.createRecord(entity);
    if (!memory.hasRecord(entity)) { observer.awareness = undefined; return undefined; }
    const record = memory.getRecord(entity)!;
    if (visible) {
      if (!record.visible) record.timeBecameVisible = now;
      record.timeLastSensed = now;
      record.lastSensedPosition.set(target.x, target.y, target.z);
    }
    record.visible = visible;
    if (!target.alive || target.hp <= 0 || now - record.timeLastSensed >= this.memorySpan) {
      memory.deleteRecord(entity); observer.awareness = undefined; return undefined;
    }
    const awareness: Awareness = {
      targetId: target.id, visible, lastSeenAt: record.timeLastSensed,
      expiresAt: record.timeLastSensed + this.memorySpan,
      confidence: visible ? 1 : Math.max(0, 1 - (now - record.timeLastSensed) / this.memorySpan),
      lastKnown: { x: record.lastSensedPosition.x, y: record.lastSensedPosition.y, z: record.lastSensedPosition.z },
    };
    observer.awareness = awareness;
    return awareness;
  }

  prune(actors: Actor[]) {
    const alive = new Set(actors.filter((actor) => actor.alive).map((actor) => actor.id));
    for (const id of this.observers.keys()) if (!alive.has(id)) this.observers.delete(id);
    for (const [id, entity] of this.targets) if (!alive.has(id)) {
      for (const observer of this.observers.values()) if (observer.memory.hasRecord(entity)) observer.memory.deleteRecord(entity);
      this.targets.delete(id);
    }
  }
}