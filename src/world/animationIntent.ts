import type { Actor } from './simulation';
import { sameSpace } from './cells';

export interface Point3 { x: number; y: number; z: number }
export interface AnimationIntent {
  targetId?: string;
  gazeTarget?: Point3;
  aimTarget?: Point3;
  aimWeight: number;
  source: 'none' | 'combat' | 'ranged' | 'social' | 'investigate';
}
export interface IntentContext {
  now: number;
  byId: (id: string) => Actor | undefined;
  playerTargetId?: string;
  dialogueTargetId?: string;
  visible?: (actor: Actor, target: Actor) => boolean;
}

export function actorTargetPoint(actor: Actor, eyes = false): Point3 {
  return { x: actor.x, y: actor.y + Math.max(0.1, actor.height) * (eyes ? 0.94 : 0.76), z: actor.z };
}

/** Read the planner's actual goal, never introduce a second visual-only enemy selection. */
export function resolveAnimationIntent(actor: Actor, context: IntentContext): AnimationIntent {
  const empty: AnimationIntent = { aimWeight: 0, source: 'none' };
  if (!actor.alive || actor.hp <= 0 || actor.activity === 'Sleeping' || actor.action === 'roll' || actor.capturedFor) return empty;
  const goal = actor.utility && actor.utility.until > context.now ? actor.utility : undefined;
  const tactic = actor.tactic && actor.tactic.until > context.now ? actor.tactic : undefined;
  const attack = !!actor.action && (actor.action.startsWith('attack') || actor.action === 'windup' || actor.action === 'strike');
  const recentShot = actor.shotAt !== undefined && context.now - actor.shotAt >= 0 && context.now - actor.shotAt < 0.4;
  const combatGoal = goal && ['fight', 'castBolt', 'heal', 'holdGround'].includes(goal.kind);
  const combatFoe = actor.kind === 'foe' && (actor.intent === 'chase' || actor.intent === 'raid');
  const candidates: [string | undefined, AnimationIntent['source']][] = [
    [context.dialogueTargetId, 'social'],
    [recentShot ? actor.shotTargetId : undefined, 'ranged'],
    [attack ? actor.actionTargetId ?? actor.targetId : undefined, 'combat'],
    [combatGoal ? goal.targetId : undefined, goal?.kind === 'castBolt' || goal?.kind === 'heal' ? 'ranged' : 'combat'],
    [combatFoe ? (tactic?.action === 'support' ? tactic.allyId : tactic?.targetId) ?? actor.targetId : undefined,
      tactic?.action === 'ranged' || tactic?.action === 'support' ? 'ranged' : 'combat'],
    [context.playerTargetId, 'combat'],
    [actor.talkingTo, 'social'],
    [actor.lookAt, 'social'],
    [goal?.targetId, 'investigate'],
  ];
  for (const [id, source] of candidates) {
    if (!id || id === actor.id) continue;
    const target = context.byId(id);
    if (!target?.alive || target.hp <= 0 || !sameSpace(actor, target)
      || ![target.x, target.y, target.z, target.height].every(Number.isFinite)
      || Math.hypot(target.x - actor.x, target.z - actor.z) > 24
      || context.visible?.(actor, target) === false) continue;
    const aiming = !actor.blocking && (source === 'ranged' || (source === 'combat' && attack));
    return {
      targetId: target.id, gazeTarget: actorTargetPoint(target, true), source,
      aimTarget: aiming ? actorTargetPoint(target) : undefined,
      aimWeight: aiming ? (actor.action === 'windup' ? 0.3 : source === 'ranged' ? 1 : 0.9) : 0,
    };
  }
  if (actor.intent === 'search' && actor.lastKnown) {
    return { ...empty, source: 'investigate', gazeTarget: { ...actor.lastKnown, y: actor.y + actor.height * 0.9 } };
  }
  return empty;
}